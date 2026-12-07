-- ═══════════════════════════════════════════════════════════════
-- Santé de l'infrastructure : deux précisions (note basse du contre-audit
-- Conversion du 07/12 sur 20261207140000, appliquée en production à 13:17).
--
--   · security_invoker se reconnaît sous toutes ses écritures : Postgres
--     garde l'option telle qu'elle est écrite (« = on », « = 1 »,
--     « = yes », celle de la documentation Supabase) ; seule « true »
--     était reconnue, une vue protégée aurait ouvert une alerte critique.
--   · Les fonctions SECURITY DEFINER signalées excluent les fonctions de
--     déclencheur (trigger, event_trigger) : l'API ne peut pas les appeler
--     (en production : public.rls_auto_enable, déclencheur d'événement).
--
-- Même signature, même sortie. Ré-exécutable. Retour arrière : réappliquer
-- la fonction de 20261207140000_growth_sante_infra.sql.
-- ═══════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION growth.sante_infra_v1()
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  WITH o AS (
    SELECT n.nspname || '.' || c.relname AS nom, c.relkind, c.relrowsecurity AS rls,
           EXISTS (SELECT 1 FROM unnest(c.reloptions) x
                    WHERE lower(replace(x, ' ', '')) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1', 'security_invoker=yes')) AS invoker,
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
       AND p.prorettype NOT IN ('trigger'::regtype, 'event_trigger'::regtype)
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
