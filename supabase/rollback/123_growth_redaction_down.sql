-- Retour arrière de 123 (rédaction). Retirer d'abord le code (sinon les
-- tâches échouent sans table), puis exécuter ce fichier. Les brouillons
-- et le calendrier sont supprimés : exportez-les avant si besoin.
DELETE FROM growth.jobs WHERE boutique_id = 'sc' AND code IN ('seo.fiches', 'seo.maillage', 'seo.corrections', 'red.calendrier', 'red.brouillons', 'rap.quotidien');
DELETE FROM growth.settings WHERE boutique_id = 'sc' AND key IN (
  'red.horizon_jours', 'red.avance_jours', 'red.rythme', 'red.brouillons_max', 'red.repos_produit_jours', 'red.gamme', 'red.site',
  'seo.fiche_desc_min', 'seo.fiches_brouillons_max', 'seo.maillage_liens_min', 'seo.maillage_pages_max');
DROP TABLE IF EXISTS growth.rapports_quotidiens;
DROP TABLE IF EXISTS growth.brouillons;
DROP TABLE IF EXISTS growth.calendrier_editorial;
