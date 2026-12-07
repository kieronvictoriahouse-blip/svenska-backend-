-- Retour de 107_growth_marche.sql (G07, MIE M1).
-- Supprime les séries et sujets de la MIE, les imports Trends, les
-- fonctions d'agrégation, les tâches, sources et réglages « mie.* ».
-- Les opportunités déjà proposées par le moteur MIE restent dans
-- growth.opportunities (historique de la file) ; les données sources
-- (Search Console, suggestions, alertes, paniers) ne sont pas touchées.
BEGIN;
DELETE FROM growth.jobs WHERE code IN ('mie.collecte', 'mie.trends_api', 'mie.detection');
DELETE FROM growth.source_status WHERE source IN ('mie_gsc', 'suggestions_clients', 'alertes_stock', 'paniers_agregats', 'trends_manuel', 'trends_api');
DELETE FROM growth.settings WHERE key LIKE 'mie.%';
DROP FUNCTION IF EXISTS growth.mie_paniers_semaines(text, date, date);
DROP FUNCTION IF EXISTS growth.mie_alertes_semaines(text, date, date);
DROP FUNCTION IF EXISTS growth.mie_suggestions_semaines(text, date, date);
DROP FUNCTION IF EXISTS growth.mie_gsc_semaines(text, date, date);
DROP FUNCTION IF EXISTS growth.mie_fenetres(text, date);
DROP VIEW IF EXISTS growth.v_opportunites_appro_v1;
DROP VIEW IF EXISTS growth.market_signals;
DROP TABLE IF EXISTS growth.trends_imports;
DROP TABLE IF EXISTS growth.market_signal_points;
DROP TABLE IF EXISTS growth.market_topics;
COMMIT;
