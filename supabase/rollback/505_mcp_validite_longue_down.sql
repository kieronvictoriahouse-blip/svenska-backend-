-- Retour arrière de 505 : retire le réglage s'il n'a jamais été changé depuis l'écran.
-- Sans la ligne, le code prend 72 h par défaut ; pour revenir à 15 min partout, revenir aussi au code d'avant.
BEGIN;

DELETE FROM mcp.reglages WHERE cle = 'actions.validite_longue_heures' AND modifie_par = 'migration 505';

COMMIT;
