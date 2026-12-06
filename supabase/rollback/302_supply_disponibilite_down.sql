-- Retour arrière de 302_supply_disponibilite. Tables dérivées, recalculables :
-- rien de comptable n'est perdu.
DO $$
BEGIN
  IF to_regclass('supply.economie_lignes') IS NOT NULL THEN
    RAISE EXCEPTION 'Défaire 303_supply_finance avant 302_supply_disponibilite';
  END IF;
END $$;

DROP VIEW IF EXISTS supply.v_demand_v1;
DROP VIEW IF EXISTS supply.v_availability_v1;
DROP VIEW IF EXISTS supply.v_receipts_v1;
DROP TABLE IF EXISTS supply.erreurs_prevision;
DROP TABLE IF EXISTS supply.scenarios_demande;
DROP TABLE IF EXISTS supply.ecoulement_lots;
DROP TABLE IF EXISTS supply.disponibilite;
DROP FUNCTION IF EXISTS supply.lignes_json(jsonb);
