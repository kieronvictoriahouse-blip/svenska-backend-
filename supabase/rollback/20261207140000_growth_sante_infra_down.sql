-- Retour arrière de 20261207140000_growth_sante_infra.sql (lecture seule : rien à restaurer).
DELETE FROM growth.jobs WHERE code = 'orc.sante_infra';
DELETE FROM growth.settings WHERE key IN ('infra.db_plafond_mo', 'infra.seuil_taille', 'infra.sauvegarde_max_heures');
UPDATE growth.alerts SET resolved_at = now() WHERE dedupe_key LIKE 'infra.%' AND resolved_at IS NULL;
DROP FUNCTION IF EXISTS growth.sante_infra_v1();
