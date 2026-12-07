-- Retour arrière de 106_growth_jobs_supply.sql : retire les tâches et le
-- moteur SUP de l'orchestrateur. Les données du schéma supply restent.
DELETE FROM growth.jobs WHERE boutique_id = 'sc' AND engine = 'SUP';
DELETE FROM growth.engines WHERE boutique_id = 'sc' AND code = 'SUP';
