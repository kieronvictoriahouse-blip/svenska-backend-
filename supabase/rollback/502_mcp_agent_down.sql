-- Retour arrière de 502_mcp_agent.sql : retire la mémoire et les rapports
-- de l'agent, ses réglages, sa tâche et son moteur dans Growth.
-- Avant de l'appliquer en production : exporter mcp.agent_rapports si
-- l'historique des rapports doit être gardé.
BEGIN;
DELETE FROM growth.jobs WHERE boutique_id = 'sc' AND code = 'mcp.agent_cycle';
DELETE FROM growth.engines WHERE boutique_id = 'sc' AND code = 'AGT';
DELETE FROM mcp.reglages WHERE cle IN ('agent.retard_jours_ouvres', 'agent.envois_max_cycle', 'agent.rapport_email');
DROP TABLE IF EXISTS mcp.agent_rapports;
DROP TABLE IF EXISTS mcp.agent_signaux;
COMMIT;
