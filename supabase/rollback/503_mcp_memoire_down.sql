-- Retour arrière de 503 : la mémoire opérationnelle disparaît (notes comprises).
BEGIN;
DROP TABLE IF EXISTS mcp.memoire;
DROP FUNCTION IF EXISTS mcp.memoire_figee();
DELETE FROM mcp.reglages WHERE cle = 'memoire.max_jour';
COMMIT;
