-- Retour arrière de 20261207220000_conversion_mie_synthese.sql. Retirer
-- d'abord le code (sinon mie.synthese échoue sans table), puis exécuter ce
-- fichier. Les synthèses déjà écrites sont supprimées : exportez-les avant
-- si besoin. Les propositions MIE elles-mêmes ne sont pas touchées.
BEGIN;
DELETE FROM growth.jobs WHERE boutique_id = 'sc' AND code = 'mie.synthese';
DROP TABLE IF EXISTS growth.mie_syntheses;
COMMIT;
