-- Retour de 116_growth_saisons.sql (MIE M2).
-- Rétablit le contrat M7 de la migration 107 (sans le type « saison »),
-- retire les tâches, sources et réglages de M2, puis supprime le
-- calendrier et les profils. Les opportunités « mie.saison » déjà
-- proposées restent dans growth.opportunities (historique de la file).
-- Si la migration 106 (contenus) est appliquée, elle lit
-- growth.calendar_events : retirer 106 d'abord.
BEGIN;
DELETE FROM growth.jobs WHERE code IN ('mie.calendrier', 'mie.wikipedia');
DELETE FROM growth.source_status WHERE source IN ('wikipedia_vues', 'calendrier');
DELETE FROM growth.settings WHERE key IN ('mie.wikipedia_articles', 'mie.delai_tournee_jours', 'mie.saison_coefficient_pic', 'mie.max_saisons');

CREATE OR REPLACE VIEW growth.v_opportunites_appro_v1 WITH (security_invoker = true) AS
SELECT md5('mie:' || (o.signals->>'cle'))::uuid                          AS opportunite_id,
       o.dedupe_key                                                       AS opportunite_cle,
       1                                                                  AS version_contrat,
       o.boutique_id,
       replace(o.type, 'mie.', '')                                        AS type,
       o.signals->>'sujet'                                                AS sujet,
       t.product_id,
       t.gtin,
       o.signals->'catalogue'->>'correspondance'                          AS correspondance_catalogue,
       o.signals->'demande'->>'niveau'                                    AS demande_niveau,
       round(CASE WHEN (o.signals->'rentabilite'->>'unites_90j') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (o.signals->'rentabilite'->>'unites_90j')::numeric END, 1)       AS volume_unites_90j,
       round(CASE WHEN (o.signals->'rentabilite'->>'unites_90j') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (o.signals->'rentabilite'->>'unites_90j')::numeric END * 0.5, 1) AS volume_bas,
       round(CASE WHEN (o.signals->'rentabilite'->>'unites_90j') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (o.signals->'rentabilite'->>'unites_90j')::numeric END * 2, 1)   AS volume_haut,
       'unités'::text                                                     AS volume_unite,
       o.confidence                                                       AS confiance,
       ARRAY(SELECT jsonb_array_elements_text(coalesce(o.signals->'sources', '[]'::jsonb))) AS sources,
       o.signals->>'intention'                                            AS intention,
       CASE WHEN (o.signals->'rentabilite'->>'marge_unitaire_eur') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (o.signals->'rentabilite'->>'marge_unitaire_eur')::numeric END         AS marge_unitaire_estimee_eur,
       o.signals->'rentabilite'->>'origine_marge'                         AS origine_marge,
       o.signals->>'action_recommandee'                                   AS action_recommandee,
       (o.signals->>'verifie_le')::timestamptz                            AS verifie_le,
       o.expires_at                                                       AS expire_le,
       NULL::date                                                         AS date_limite_stock,
       NULL::date                                                         AS saison_pic
  FROM growth.opportunities o
  LEFT JOIN growth.market_topics t ON t.boutique_id = o.boutique_id AND t.cle = o.signals->>'cle'
 WHERE o.engine = 'MIE'
   AND o.type IN ('mie.reassort', 'mie.demande_exprimee', 'mie.recherche_sans_produit', 'mie.progression')
   AND o.status IN ('new', 'queued')
   AND o.signals ? 'cle';
REVOKE ALL ON growth.v_opportunites_appro_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_opportunites_appro_v1 TO service_role;

DROP TABLE IF EXISTS growth.seasonal_profiles;
DROP TABLE IF EXISTS growth.calendar_events;
COMMIT;
