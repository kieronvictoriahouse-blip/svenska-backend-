-- Retour arrière de 300_supply_socle. N'affecte que le schéma supply.
-- Refuse de tourner si des migrations Supply postérieures sont encore en
-- place (les défaire d'abord, dans l'ordre inverse).
DO $$
BEGIN
  IF to_regclass('supply.journal_publication') IS NOT NULL THEN
    RAISE EXCEPTION 'Défaire 301_supply_publication avant 300_supply_socle';
  END IF;
END $$;

DROP TABLE IF EXISTS supply.anomalies;
DROP TABLE IF EXISTS supply.faits;
DROP TABLE IF EXISTS supply.sources;
DROP TABLE IF EXISTS supply.parametres;
-- Sans CASCADE : échoue si un objet inattendu reste dans le schéma.
DROP SCHEMA IF EXISTS supply;
