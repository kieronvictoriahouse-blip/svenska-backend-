-- Retour arrière de 123 (rédaction). Retirer d'abord le code (sinon les
-- tâches échouent sans table), puis exécuter ce fichier. Les brouillons
-- et le calendrier sont supprimés : exportez-les avant si besoin.
-- Les propositions ouvertes des deux types créés par 123 sont fermées
-- (« expired »), comme le ferait orc.expirer : rien ne reste en suspens.
BEGIN;
UPDATE growth.opportunities SET status = 'expired', updated_at = now()
 WHERE boutique_id = 'sc' AND type IN ('seo.fiche_incomplete', 'seo.maillage_faible') AND status IN ('new', 'queued');
DELETE FROM growth.jobs WHERE boutique_id = 'sc' AND code IN ('seo.fiches', 'seo.maillage', 'seo.corrections', 'red.calendrier', 'red.brouillons', 'rap.quotidien');
DELETE FROM growth.settings WHERE boutique_id = 'sc' AND key IN (
  'red.horizon_jours', 'red.avance_jours', 'red.rythme', 'red.brouillons_max', 'red.repos_produit_jours', 'red.gamme', 'red.site',
  'red.fiche_desc_min', 'red.fiches_brouillons_max', 'red.maillage_liens_min', 'red.maillage_pages_max', 'red.fiches_propositions_max');
DROP TABLE IF EXISTS growth.rapports_quotidiens;
DROP TABLE IF EXISTS growth.brouillons;
DROP TABLE IF EXISTS growth.calendrier_editorial;
COMMIT;
