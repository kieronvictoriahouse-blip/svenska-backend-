-- Retour de 118_growth_veille_concurrentielle.sql (veille concurrentielle).
-- Rétablit les vues de la migration 117 (contrat M7 sans
-- « rupture_concurrents », dernière observation sans les colonnes de 118),
-- retire tâches, réglages, sources, pages suivies, candidats, positions et
-- rapports, puis les colonnes ajoutées.
-- ATTENTION : positions, rapports, candidats, pages suivies, relevés
-- Google Shopping (origine « merchant ») et relevés d'Amazon sont perdus ;
-- les exporter avant. Les opportunités déjà proposées restent dans
-- growth.opportunities.
BEGIN;
DELETE FROM growth.jobs WHERE code IN ('mie.veille', 'mie.veille_rapport');
DELETE FROM growth.source_status WHERE source IN ('veille_sites', 'merchant_concurrence');
DELETE FROM growth.settings WHERE key IN ('mie.veille_jours', 'mie.veille_variation_pct', 'mie.veille_pages_max_jour', 'mie.veille_budget_s',
  'mie.veille_hausse_ecart_pct', 'mie.veille_hausse_max_pct', 'mie.veille_sous_mediane_pct', 'mie.veille_rupture_min',
  'mie.veille_c06_lignes_min', 'mie.veille_categories_google', 'mie.taux_sek_eur');

DROP VIEW IF EXISTS growth.v_opportunites_marketing_v1;
DROP VIEW IF EXISTS growth.v_concurrence_evenements_v1;
DROP FUNCTION IF EXISTS growth.mie_veille_economie_v1(text, integer);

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
   AND o.type IN ('mie.reassort', 'mie.demande_exprimee', 'mie.recherche_sans_produit', 'mie.progression', 'mie.saison',
                  'mie.ecart_concurrence', 'mie.nouveaute_suede')
   AND o.status IN ('new', 'queued')
   AND o.signals ? 'cle';
REVOKE ALL ON growth.v_opportunites_appro_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_opportunites_appro_v1 TO service_role;

DROP TABLE IF EXISTS growth.rapports_concurrence;
DROP TABLE IF EXISTS growth.concurrence_positions;
DROP TABLE IF EXISTS growth.competitor_candidates;
DROP TABLE IF EXISTS growth.competitor_cibles;

DROP VIEW IF EXISTS growth.v_concurrence_derniere;
DELETE FROM growth.competitor_observations WHERE origine = 'merchant' OR competitor_code IN ('google_shopping', 'amazon_fr');
DROP INDEX IF EXISTS growth.competitor_observations_produit;
ALTER TABLE growth.competitor_observations DROP CONSTRAINT IF EXISTS competitor_observations_quantite;
ALTER TABLE growth.competitor_observations DROP CONSTRAINT IF EXISTS competitor_observations_origine_check;
ALTER TABLE growth.competitor_observations ADD CONSTRAINT competitor_observations_origine_check CHECK (origine IN ('manuel', 'csv', 'auto'));
ALTER TABLE growth.competitor_observations
  DROP COLUMN IF EXISTS prix_par_kg_l,
  DROP COLUMN IF EXISTS quantite_nette,
  DROP COLUMN IF EXISTS unite_nette,
  DROP COLUMN IF EXISTS product_id;

CREATE VIEW growth.v_concurrence_derniere WITH (security_invoker = true) AS
SELECT DISTINCT ON (o.boutique_id, o.competitor_code, o.type, o.sujet_cle_k)
       o.boutique_id, o.competitor_code, c.nom AS competitor_nom, c.role, c.pays, c.valide, c.actif,
       o.observe_le, o.type, o.sujet_cle, o.libelle, o.gtin, o.prix_eur, o.prix_barre_eur, o.disponible, o.nouveaute,
       o.conservation_mois, o.produit_sec, o.seuil_livraison_eur, o.frais_livraison_eur, o.url, o.origine
  FROM growth.competitor_observations o
  JOIN growth.competitors c ON c.boutique_id = o.boutique_id AND c.code = o.competitor_code
 ORDER BY o.boutique_id, o.competitor_code, o.type, o.sujet_cle_k, o.observe_le DESC, o.id DESC;
REVOKE ALL ON growth.v_concurrence_derniere FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_concurrence_derniere TO service_role;

DELETE FROM growth.competitors WHERE boutique_id = 'sc' AND code IN ('google_shopping', 'amazon_fr');
-- Une collecte autorisée sous 118 redevient manuelle (la règle de 117 l'exigerait sinon relue).
UPDATE growth.competitors SET collecte = 'manuel', collecte_auto_statut = 'non_evaluee' WHERE collecte_auto_statut = 'autorisee';
ALTER TABLE growth.competitors DROP CONSTRAINT IF EXISTS competitors_auto_autorisee;
DROP INDEX IF EXISTS growth.competitors_domaine;
ALTER TABLE growth.competitors
  DROP COLUMN IF EXISTS auto_autorise_le,
  DROP COLUMN IF EXISTS auto_autorise_par,
  DROP COLUMN IF EXISTS delai_entre_pages_s,
  DROP COLUMN IF EXISTS robots_resume,
  DROP COLUMN IF EXISTS robots_verifie_le,
  DROP COLUMN IF EXISTS cgu_relu_le,
  DROP COLUMN IF EXISTS cgu_note,
  DROP COLUMN IF EXISTS cgu_verdict,
  DROP COLUMN IF EXISTS origine,
  DROP COLUMN IF EXISTS domaine;
COMMIT;
