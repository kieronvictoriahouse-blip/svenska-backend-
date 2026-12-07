-- Retour arrière de 303_supply_finance. Refuse de partir si des dépenses
-- ou des instantanés de trésorerie ont été enregistrés : ce sont des
-- historiques, à exporter avant toute suppression.
DO $$
BEGIN
  IF to_regclass('supply.propositions_achat') IS NOT NULL THEN
    RAISE EXCEPTION 'Défaire 307_supply_achats avant 303_supply_finance';
  END IF;
  IF EXISTS (SELECT 1 FROM supply.depenses) OR EXISTS (SELECT 1 FROM supply.tresorerie_instantanes) THEN
    RAISE EXCEPTION 'supply.depenses ou supply.tresorerie_instantanes contient un historique : l''exporter avant le retour arrière';
  END IF;
END $$;

DROP VIEW IF EXISTS supply.v_product_economics_v1;
DROP TABLE IF EXISTS supply.depenses;
DROP TABLE IF EXISTS supply.flux_prevus;
DROP TABLE IF EXISTS supply.tresorerie_instantanes;
DROP TABLE IF EXISTS supply.economie_lignes;
DROP TABLE IF EXISTS supply.mouvements_stripe;
