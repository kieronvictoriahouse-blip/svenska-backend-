-- ═══════════════════════════════════════════════════════════════
-- Santé de l'infrastructure (mission du titulaire du 7/12, § 7)
--
-- Une lecture, aucune écriture : growth.sante_infra_v1() relève chaque
-- jour, pour la tâche orc.sante_infra de l'orchestrateur :
--   · les objets des schémas public, growth et supply exposés sur l'API
--     publique, c'est-à-dire ouverts à anon ou authenticated (droit sur la
--     table OU sur une seule colonne) et :
--       - table sans RLS ;
--       - vue sans security_invoker (elle lit avec les droits de son
--         propriétaire : la RLS des tables lues ne s'applique pas) ;
--       - vue matérialisée (la RLS ne s'y applique jamais) ;
--   · le nombre de tables sans RLS (fermées par les droits seulement) ;
--   · les fonctions SECURITY DEFINER exécutables par anon (surface d'API
--     publique à connaître, pas une faute en soi) ;
--   · la taille de la base (offre gratuite : 500 Mo) ;
--   · la dernière sauvegarde écrite et le dernier échec (system_events).
-- La tâche transforme ces relevés en alertes growth.alerts (ouvertes et
-- refermées seules) ; les tâches en échec ou en retard s'y ajoutent.
--
-- Ré-exécutable. Retour arrière : supabase/rollback/20261207140000_growth_sante_infra_down.sql.
-- ═══════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION growth.sante_infra_v1()
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  WITH o AS (
    SELECT n.nspname || '.' || c.relname AS nom, c.relkind, c.relrowsecurity AS rls,
           coalesce(c.reloptions @> ARRAY['security_invoker=true'], false) AS invoker,
           -- Un droit sur une seule colonne suffit : has_table_privilege ne le voit pas.
           has_any_column_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE') OR has_table_privilege('anon', c.oid, 'DELETE')
             OR has_any_column_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE') OR has_table_privilege('authenticated', c.oid, 'DELETE') AS ouverte
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relkind IN ('r', 'p', 'v', 'm') AND n.nspname IN ('public', 'growth', 'supply')
  ),
  t AS (SELECT * FROM o WHERE relkind IN ('r', 'p')),
  exposes AS (
    SELECT nom || CASE relkind WHEN 'v' THEN ' (vue)' WHEN 'm' THEN ' (vue matérialisée)' ELSE '' END AS nom
      FROM o
     WHERE ouverte AND CASE relkind WHEN 'v' THEN NOT invoker WHEN 'm' THEN true ELSE NOT rls END
  ),
  f AS (
    SELECT DISTINCT n.nspname || '.' || p.proname AS nom
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'growth', 'supply') AND p.prosecdef
       AND has_function_privilege('anon', p.oid, 'EXECUTE')
  ),
  s AS (
    SELECT max(created_at) FILTER (WHERE level = 'info') AS ok,
           max(created_at) FILTER (WHERE level = 'error') AS ko
      FROM public.system_events
     WHERE source = 'sauvegarde' AND created_at > now() - interval '8 days'
  )
  SELECT jsonb_build_object(
    'tables', (SELECT count(*) FROM t),
    'sans_rls', (SELECT count(*) FROM t WHERE NOT rls),
    'exposees_sans_rls', coalesce((SELECT jsonb_agg(nom ORDER BY nom) FROM exposes), '[]'::jsonb),
    'definer_anon', coalesce((SELECT jsonb_agg(nom ORDER BY nom) FROM f), '[]'::jsonb),
    'taille_mo', round(pg_database_size(current_database()) / 1048576.0, 1),
    'sauvegarde_ok_le', (SELECT ok FROM s),
    'sauvegarde_echec_le', (SELECT ko FROM s),
    'mesure_le', now())
$$;

REVOKE ALL ON FUNCTION growth.sante_infra_v1() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION growth.sante_infra_v1() TO service_role;

INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority) VALUES
  ('sc', 'orc.sante_infra', 'ORC', 'daily', 15)
ON CONFLICT DO NOTHING;

INSERT INTO growth.settings (boutique_id, key, value, comment) VALUES
  ('sc', 'infra.db_plafond_mo', '500', 'Taille maximale de la base (offre Supabase gratuite : 500 Mo)'),
  ('sc', 'infra.seuil_taille', '0.8', 'Part du plafond qui ouvre l''alerte de taille'),
  ('sc', 'infra.sauvegarde_max_heures', '26', 'Âge maximal de la dernière sauvegarde écrite avant alerte')
ON CONFLICT DO NOTHING;
