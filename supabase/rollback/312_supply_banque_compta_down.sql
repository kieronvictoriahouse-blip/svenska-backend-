-- Retour arrière de 312_supply_banque_compta. Les lignes lues se
-- retrouvent en redéposant les mêmes fichiers ; les pièces rattachées à
-- la main (justificatif_ref) seraient perdues : on refuse s'il y en a.
DO $$
BEGIN
  IF to_regclass('supply.banque_lignes') IS NOT NULL
     AND EXISTS (SELECT 1 FROM supply.banque_lignes WHERE justificatif_ref IS NOT NULL) THEN
    RAISE EXCEPTION 'Des justificatifs ont été rattachés à des lignes bancaires : les exporter avant le retour arrière';
  END IF;
END $$;

DROP TABLE IF EXISTS supply.compta_lignes;
DROP TABLE IF EXISTS supply.banque_lignes;
DROP TABLE IF EXISTS supply.imports_fichiers;
