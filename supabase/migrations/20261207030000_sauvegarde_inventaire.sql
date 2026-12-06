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
--   · sauvegarde_page_v1(schéma, table, décalage, lignes, octets) : une
--     page de lignes en JSON, triée par clé primaire (ordre stable d'une
--     page à l'autre), bornée en lignes ET en octets (une table aux
--     lignes lourdes, comme scheduled_emails, ne fait plus de réponse
--     géante).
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

CREATE OR REPLACE FUNCTION public.sauvegarde_page_v1(
  p_schema text,
  p_table text,
  p_decalage bigint DEFAULT 0,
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
  v_ordre text;
  v_lignes jsonb[] := '{}';
  v_ligne jsonb;
  v_taille integer;
  v_octets bigint := 0;
  v_n integer := 0;
  v_fin boolean := true;
  v_decalage bigint := greatest(coalesce(p_decalage, 0), 0);
  v_max integer := least(greatest(coalesce(p_max_lignes, 1000), 1), 5000);
BEGIN
  SELECT i.cle INTO v_cle
    FROM public.sauvegarde_inventaire_v1() i
   WHERE i.schema_nom = p_schema AND i.table_nom = p_table;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Table hors inventaire de sauvegarde : %.%', p_schema, p_table
      USING ERRCODE = '42P01';
  END IF;

  /* Clé primaire : ordre total et stable. Sans clé, l'ordre physique
     (ctid) : stable tant que la table ne bouge pas pendant la lecture. */
  SELECT string_agg(format('t.%I', k), ', ' ORDER BY o) INTO v_ordre
    FROM unnest(v_cle) WITH ORDINALITY AS u(k, o);
  v_ordre := coalesce(v_ordre, 't.ctid');

  FOR v_ligne IN EXECUTE format(
    'SELECT to_jsonb(t) FROM %I.%I t ORDER BY %s OFFSET $1', p_schema, p_table, v_ordre
  ) USING v_decalage
  LOOP
    v_taille := octet_length(v_ligne::text);
    IF v_n >= v_max OR (v_n > 0 AND v_octets + v_taille > p_max_octets) THEN
      v_fin := false;
      EXIT;
    END IF;
    v_lignes := v_lignes || v_ligne;
    v_octets := v_octets + v_taille;
    v_n := v_n + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'lignes', to_jsonb(v_lignes),
    'suivant', v_decalage + v_n,
    'fin', v_fin
  );
END;
$$;

REVOKE ALL ON FUNCTION public.sauvegarde_inventaire_v1() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.sauvegarde_page_v1(text, text, bigint, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sauvegarde_inventaire_v1() TO service_role;
GRANT EXECUTE ON FUNCTION public.sauvegarde_page_v1(text, text, bigint, integer, integer) TO service_role;

COMMENT ON FUNCTION public.sauvegarde_inventaire_v1() IS
  'Sauvegarde quotidienne : tables applicatives de tous les schémas (hors Supabase et extensions). Rôle de service seulement.';
COMMENT ON FUNCTION public.sauvegarde_page_v1(text, text, bigint, integer, integer) IS
  'Sauvegarde quotidienne : une page de lignes JSON triée par clé primaire, bornée en lignes et en octets. Rôle de service seulement.';
