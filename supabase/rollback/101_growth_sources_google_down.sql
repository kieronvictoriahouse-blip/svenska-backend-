-- Retour arrière de 101_growth_sources_google.sql : supprime les faits
-- Google relevés, les tâches sources.* et l'état des sources Google.
-- Le reste du schéma growth (socle 100) est conservé.
DELETE FROM growth.jobs WHERE code IN ('sources.gsc', 'sources.merchant', 'sources.ga4', 'sources.gsc_index');
DELETE FROM growth.source_status WHERE source IN ('gsc', 'merchant', 'ga4');
DROP TABLE IF EXISTS growth.gsc_daily;
DROP TABLE IF EXISTS growth.gsc_page_index;
DROP TABLE IF EXISTS growth.merchant_products;
DROP TABLE IF EXISTS growth.merchant_perf_daily;
DROP TABLE IF EXISTS growth.ga4_daily;
DROP FUNCTION IF EXISTS growth.horodater_maj();
