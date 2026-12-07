-- Retour arrière de 501_mcp_politiques.sql : retire les autorisations
-- permanentes. Les actions déjà exécutées sous autorisation gardent leur
-- trace dans mcp.journal ; leur canal « politique » est ramené à NULL
-- pour que l'ancienne contrainte s'applique de nouveau.
BEGIN;
DROP TABLE IF EXISTS mcp.politiques;
DROP FUNCTION IF EXISTS mcp.politiques_figees();
DELETE FROM mcp.reglages WHERE cle = 'politiques.actives';
ALTER TABLE mcp.actions DISABLE TRIGGER actions_figees;
UPDATE mcp.actions SET canal = NULL WHERE canal = 'politique';
ALTER TABLE mcp.actions ENABLE TRIGGER actions_figees;
ALTER TABLE mcp.actions DROP CONSTRAINT IF EXISTS actions_canal_check;
ALTER TABLE mcp.actions ADD CONSTRAINT actions_canal_check
  CHECK (canal IS NULL OR canal IN ('back_office', 'conversation'));
COMMIT;
