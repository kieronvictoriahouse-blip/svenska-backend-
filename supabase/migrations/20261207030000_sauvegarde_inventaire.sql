-- ═══════════════════════════════════════════════════════════════
-- SAUVEGARDE QUOTIDIENNE : inventaire SQL et lecture paginée
--
-- La sauvegarde listait les tables par l'OpenAPI de PostgREST. Constat
-- en prod le 07/12/2026 : seules les tables publiques exposées y
-- figuraient, si bien que les schémas growth (29 tables),
-- conversion_experiments (3) et ops (1) n'étaient jamais sauvegardés.
--
-- Deux fonctions, réservées au rôle de service :
--   · sauvegarde_inventaire_v1() : toutes les tables applicatives, tous
--     schémas, d'après le catalogue (hors schémas gérés par Supabase et
--     hors tables d'extensions), avec leur clé primaire ;
--   · sauvegarde_page_v1(schéma, table, après, lignes, octets) : une
--     page de lignes en JSON, triée par clé primaire et reprise après la
--     dernière clé lue (pagination par clé, pas par décalage), bornée en
--     lignes ET en octets (une table aux lignes lourdes, comme
--     scheduled_emails, ne fait plus de réponse géante).
--
-- SECURITY INVOKER : elles ne donnent rien de plus que ce que le rôle
-- de service lit déjà. La lecture refuse toute table hors inventaire
-- (auth.users et ses mots de passe chiffrés, storage, vues…).
-- Lecture seule ; aucune donnée modifiée.
-- ═══════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.sauvegarde_inventaire_v1()
RETURNS TABLE (
  schema_nom text,
  table_nom text,
  cle text[],
  lisible boolean,
  octets bigint,
  lignes_estimees bigint
)
LANGUAGE sql
STABLE
SET search_path = pg_catalog
AS $$
  SELECT n.nspname::text,
         c.relname::text,
         (SELECT array_agg(a.attname::text ORDER BY k.ord)
            FROM pg_index i
            CROSS JOIN LATERAL unnest(i.indkey::int2[]) WITH ORDINALITY AS k(attnum, ord)
            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
           WHERE i.indrelid = c.oid AND i.indisprimary),
         has_table_privilege(c.oid, 'SELECT'),
         pg_total_relation_size(c.oid),
         greatest(c.reltuples, 0)::bigint
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
   WHERE c.relkind IN ('r', 'p')
     AND NOT c.relispartition
     AND n.nspname NOT LIKE 'pg\_%'
     AND n.nspname NOT IN (
       'information_schema', 'auth', 'storage', 'realtime', '_realtime',
       'supabase_functions', 'supabase_migrations', 'vault', 'graphql',
       'graphql_public', 'pgsodium', 'pgsodium_masks', 'extensions', 'net',
       'cron', '_analytics', '_supavisor', 'pgbouncer', 'pgtle', 'tiger',
       'tiger_data', 'topology'
     )
     AND NOT EXISTS (
       SELECT 1 FROM pg_depend d
        WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e'
     )
   ORDER BY 1, 2;
$$;

/* Pagination PAR CLÉ (contre-audit Conversion du 07/12/2026) : chaque
   page reprend après la dernière clé lue, et non à un décalage. Avec un
   décalage, une ligne insérée pendant la lecture (clés UUID aléatoires
   de live_carts ou orders) décalait les pages : une ligne existante
   pouvait manquer ou être lue deux fois, et le coût croissait comme le
   carré de la taille de la table. Ici, une ligne ajoutée en cours de
   lecture est lue ou non (elle sera dans la sauvegarde suivante), mais
   aucune ligne existante n'est perdue ni doublée.
   p_apres : la clé de la dernière ligne lue (« suivant » de la page
   précédente), NULL pour commencer. Les valeurs sont converties dans le
   type de leur colonne par jsonb_populate_record : la comparaison est
   celle de la clé primaire elle-même (uuid, entier, date, composite).
   Sans clé primaire : ordre physique (ctid), reprise après le dernier
   ctid ; une ligne MODIFIÉE pendant la lecture peut alors changer de
   place (limite connue, tables sans clé seulement). */
DROP FUNCTION IF EXISTS public.sauvegarde_page_v1(text, text, bigint, integer, integer);

CREATE OR REPLACE FUNCTION public.sauvegarde_page_v1(
  p_schema text,
  p_table text,
  p_apres jsonb DEFAULT NULL,
  p_max_lignes integer DEFAULT 1000,
  p_max_octets integer DEFAULT 4000000
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SET search_path = pg_catalog
AS $$
DECLARE
  v_cle text[];
  v_cols text;
  v_cols_r text;
  v_cle_json text;
  v_sql text;
  v_lignes jsonb[] := '{}';
  v_ligne jsonb;
  v_cle_ligne jsonb;
  v_derniere jsonb := p_apres;
  v_taille integer;
  v_octets bigint := 0;
  v_n integer := 0;
  v_fin boolean := true;
  v_max integer := least(greatest(coalesce(p_max_lignes, 1000), 1), 5000);
BEGIN
  SELECT i.cle INTO v_cle
    FROM public.sauvegarde_inventaire_v1() i
   WHERE i.schema_nom = p_schema AND i.table_nom = p_table;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table hors inventaire de sauvegarde : %.%', p_schema, p_table
      USING ERRCODE = '42P01';
  END IF;
  IF p_apres IS NOT NULL AND jsonb_typeof(p_apres) <> 'object' THEN
    RAISE EXCEPTION 'Reprise invalide : objet JSON attendu' USING ERRCODE = '22023';
  END IF;

  IF v_cle IS NOT NULL THEN
    SELECT string_agg(format('t.%I', k), ', ' ORDER BY o),
           string_agg(format('r.%I', k), ', ' ORDER BY o),
           string_agg(format('%L, t.%I', k, k), ', ' ORDER BY o)
      INTO v_cols, v_cols_r, v_cle_json
      FROM unnest(v_cle) WITH ORDINALITY AS u(k, o);
    v_sql := format(
      'SELECT to_jsonb(t), jsonb_build_object(%s) FROM %I.%I t
        WHERE $1 IS NULL OR (%s) > (SELECT %s FROM jsonb_populate_record(NULL::%I.%I, $1) r)
        ORDER BY %s LIMIT $2',
      v_cle_json, p_schema, p_table, v_cols, v_cols_r, p_schema, p_table, v_cols);
  ELSE
    v_sql := format(
      'SELECT to_jsonb(t), jsonb_build_object(''ctid'', t.ctid::text) FROM %I.%I t
        WHERE $1 IS NULL OR t.ctid > ($1->>''ctid'')::tid
        ORDER BY t.ctid LIMIT $2',
      p_schema, p_table);
  END IF;

  -- Une ligne de plus que la borne : sa présence dit s'il reste à lire.
  FOR v_ligne, v_cle_ligne IN EXECUTE v_sql USING p_apres, v_max + 1
  LOOP
    v_taille := octet_length(v_ligne::text);
    IF v_n >= v_max OR (v_n > 0 AND v_octets + v_taille > p_max_octets) THEN
      v_fin := false;
      EXIT;
    END IF;
    v_lignes := v_lignes || v_ligne;
    v_derniere := v_cle_ligne;
    v_octets := v_octets + v_taille;
    v_n := v_n + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'lignes', to_jsonb(v_lignes),
    'suivant', v_derniere,
    'fin', v_fin
  );
END;
$$;

REVOKE ALL ON FUNCTION public.sauvegarde_inventaire_v1() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sauvegarde_page_v1(text, text, jsonb, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sauvegarde_inventaire_v1() TO service_role;
GRANT EXECUTE ON FUNCTION public.sauvegarde_page_v1(text, text, jsonb, integer, integer) TO service_role;

COMMENT ON FUNCTION public.sauvegarde_inventaire_v1() IS
  'Sauvegarde quotidienne : tables applicatives de tous les schémas (hors Supabase et extensions). Rôle de service seulement.';
COMMENT ON FUNCTION public.sauvegarde_page_v1(text, text, jsonb, integer, integer) IS
  'Sauvegarde quotidienne : une page de lignes JSON reprise après la dernière clé lue (p_apres), bornée en lignes et en octets. Rôle de service seulement.';
