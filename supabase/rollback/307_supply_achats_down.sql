-- Retour arrière de 307_supply_achats. Refuse de partir si une saisie
-- terrain ou une proposition validée existe : à exporter d'abord.
DO $$
BEGIN
  IF to_regclass('supply.decisions_opportunites') IS NOT NULL THEN
    RAISE EXCEPTION 'Défaire 309_supply_direction avant 307_supply_achats';
  END IF;
  IF EXISTS (SELECT 1 FROM supply.saisies_terrain)
     OR EXISTS (SELECT 1 FROM supply.propositions_achat WHERE statut IN ('validee_titulaire', 'envoyee_assistant', 'commandee_manuellement')) THEN
    RAISE EXCEPTION 'Saisies terrain ou propositions validées présentes : les exporter avant le retour arrière';
  END IF;
END $$;

DROP VIEW IF EXISTS supply.v_replenishment_v1;
DROP TABLE IF EXISTS supply.saisies_terrain;
DROP TABLE IF EXISTS supply.jetons_acheteur;
DROP TABLE IF EXISTS supply.acheteurs;
DROP TABLE IF EXISTS supply.tarifs_transport;
DROP TABLE IF EXISTS supply.tournees;
DROP TABLE IF EXISTS supply.duree_vie_produits;
DROP TABLE IF EXISTS supply.prix_fournisseurs;
DROP TABLE IF EXISTS supply.proposition_lignes;
DROP TABLE IF EXISTS supply.propositions_achat;
