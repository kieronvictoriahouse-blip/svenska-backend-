-- Retour arrière de 309_supply_direction. La MIE lit
-- supply.v_decisions_opportunites_v1 : prévenir Growth avant de l'exécuter.
DO $$
BEGIN
  -- Toute décision qui ne vient pas du moteur : titulaire, ou demandée par un assistant MCP (« mcp:… », 316).
  IF EXISTS (SELECT 1 FROM supply.decisions_opportunites WHERE decide_par <> 'moteur') THEN
    RAISE EXCEPTION 'Des décisions du titulaire ou d''un assistant MCP existent : les exporter avant le retour arrière';
  END IF;
END $$;

DROP VIEW IF EXISTS supply.v_decisions_opportunites_v1;
DROP VIEW IF EXISTS supply.v_bloc_matin_v1;
DROP TABLE IF EXISTS supply.decisions_opportunites;
DROP TABLE IF EXISTS supply.questions;
DROP TABLE IF EXISTS supply.rapports;
DROP TABLE IF EXISTS supply.simulations;
DROP TABLE IF EXISTS supply.hypotheses_fiscales;
