-- Retour arrière de 120_growth_seo_shp.sql : les deux tâches et leurs
-- réglages. Les opportunités déjà proposées restent dans la file (elles
-- expirent seules, orc.expirer, au plus tard 3 jours après).
DELETE FROM growth.jobs WHERE boutique_id = 'sc' AND code IN ('seo.detecteurs', 'shp.diagnostics');
DELETE FROM growth.settings WHERE boutique_id = 'sc' AND key IN (
  'seo.pays', 'seo.ctr_impressions_min', 'seo.ctr_position_max', 'seo.ctr_ratio_alerte', 'seo.ctr_gain_min',
  'seo.ctr_courbe', 'shp.impressions_min', 'seo.ga4_sessions_min', 'seo.jours_validite', 'seo.max_opportunites',
  'seo.contribution_lignes_min');
