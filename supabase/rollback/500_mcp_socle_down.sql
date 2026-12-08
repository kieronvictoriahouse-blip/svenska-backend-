-- Retour arrière de 500_mcp_socle.sql : supprime le schéma mcp entier.
-- Aucune donnée métier n'y vit (accès, jetons, journal MCP seulement).
-- Avant de l'appliquer en production : exporter mcp.journal si la trace doit être gardée.
BEGIN;
DROP SCHEMA IF EXISTS mcp CASCADE;
COMMIT;
