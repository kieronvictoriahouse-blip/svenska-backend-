-- Retour arrière de 504_mcp_limites.sql : retire mcp.consommer_appel et
-- remet les valeurs de départ, seulement si elles sont encore celles
-- posées par la migration 504. À appliquer APRÈS le retour du code
-- (le serveur précédent n'appelle pas mcp.consommer_appel).
BEGIN;
DROP FUNCTION IF EXISTS mcp.consommer_appel(text, integer, text, integer);
UPDATE mcp.reglages SET valeur = '10'::jsonb, modifie_par = 'migration 500', modifie_le = now()
 WHERE cle = 'limite.appels_minute' AND valeur = '30'::jsonb AND modifie_par = 'migration 504';
UPDATE mcp.reglages SET valeur = '60'::jsonb, modifie_par = 'migration 500', modifie_le = now()
 WHERE cle = 'limite.appels_jour' AND valeur = '300'::jsonb AND modifie_par = 'migration 504';
COMMIT;
