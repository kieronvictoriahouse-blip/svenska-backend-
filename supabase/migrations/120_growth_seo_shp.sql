-- ═══════════════════════════════════════════════════════════════
-- 120 · Growth · moteurs SEO et SHP : diagnostics quotidiens
-- (mission du titulaire du 7/12/2026, § 2).
--
-- Deux tâches qui LISENT les données déjà collectées (Search Console,
-- inspection d'URL, Merchant Center, GA4) et proposent des opportunités
-- dans growth.opportunities. Aucune collecte nouvelle, aucun appel
-- externe, aucune écriture sur le site, le catalogue ou Merchant Center.
-- Ce que la MIE détecte déjà (positions 8 à 20, recherches sans produit,
-- contenus) n'est pas refait.
--
-- Aucune table, aucune vue : seulement deux lignes de growth.jobs et des
-- réglages neutres. Ré-exécutable. Retour arrière :
-- supabase/rollback/120_growth_seo_shp_down.sql.
-- ═══════════════════════════════════════════════════════════════

INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority) VALUES
  ('sc', 'seo.detecteurs', 'SEO', 'daily', 200),
  ('sc', 'shp.diagnostics', 'SHP', 'daily', 210)
ON CONFLICT DO NOTHING;

INSERT INTO growth.settings (boutique_id, key, value, comment) VALUES
  ('sc', 'seo.pays', '"fra"', 'Pays Search Console jugé (code à trois lettres, vide = tous)'),
  ('sc', 'seo.ctr_impressions_min', '100', 'Impressions minimales d''une page sur 28 jours pour juger son taux de clic'),
  ('sc', 'seo.ctr_position_max', '7.9', 'Position moyenne maximale jugée ici ; 8 à 20 relèvent de la MIE'),
  ('sc', 'seo.ctr_ratio_alerte', '0.5', 'Clics observés sous cette part des clics attendus : titre et description à revoir'),
  ('sc', 'seo.ctr_gain_min', '3', 'Gain minimal en clics sur 28 jours pour proposer'),
  ('sc', 'seo.ctr_courbe', '[0.2, 0.12, 0.08, 0.06, 0.045, 0.035, 0.03, 0.025, 0.02, 0.018]', 'Taux de clic attendu par position 1 à 10, requêtes hors marque (courbe prudente)'),
  ('sc', 'shp.impressions_min', '100', 'Impressions Shopping minimales sur 28 jours d''une offre sans clic'),
  ('sc', 'seo.ga4_sessions_min', '30', 'Sessions GA4 minimales d''un canal pour en tirer un CA par session'),
  ('sc', 'seo.jours_validite', '3', 'Jours de validité d''une proposition SEO ou SHP sans nouvelle détection'),
  ('sc', 'seo.max_opportunites', '30', 'Plafond de propositions par moteur et par passage'),
  ('sc', 'seo.contribution_lignes_min', '30', 'Lignes de vente web réalisées (Supply, 90 jours) exigées pour chiffrer une valeur ; au-dessous : valeur manquante')
ON CONFLICT DO NOTHING;
