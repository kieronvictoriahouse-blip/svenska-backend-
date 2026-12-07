-- Retour de 117_growth_concurrence.sql (MIE M3).
-- Rétablit le contrat M7 de la migration 116 (sans les types
-- « ecart_concurrence » et « nouveaute_suede »), retire sources et
-- réglages de M3, puis supprime concurrents, observations et imports.
-- ATTENTION : l'historique des relevés concurrents est perdu ; l'exporter
-- avant (SELECT * FROM growth.competitor_observations). Les opportunités
-- déjà proposées restent dans growth.opportunities.
BEGIN;
DELETE FROM growth.source_status WHERE source IN ('concurrents', 'nouveautes_suede');
DELETE FROM growth.settings WHERE key IN ('mie.concurrence_jours', 'mie.d4_concurrents_min', 'mie.d8_ecart_pct', 'mie.d8_marge_min_pct', 'mie.d7_conservation_min_mois');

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
       (o.signals->'saison'->>'date_limite_stock')::date                  AS date_limite_stock,
       (o.signals->'saison'->>'date_pic')::date                           AS saison_pic
  FROM growth.opportunities o
  LEFT JOIN growth.market_topics t ON t.boutique_id = o.boutique_id
       AND t.cle = coalesce(o.signals->>'sujet_cle', o.signals->>'cle')
 WHERE o.engine = 'MIE'
   AND o.type IN ('mie.reassort', 'mie.demande_exprimee', 'mie.recherche_sans_produit', 'mie.progression', 'mie.saison')
   AND o.status IN ('new', 'queued')
   AND o.signals ? 'cle';
REVOKE ALL ON growth.v_opportunites_appro_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_opportunites_appro_v1 TO service_role;

DROP VIEW IF EXISTS growth.v_concurrence_derniere;
DROP TABLE IF EXISTS growth.competitor_observations;
DROP TABLE IF EXISTS growth.competitor_imports;
DROP TABLE IF EXISTS growth.competitors;
COMMIT;
