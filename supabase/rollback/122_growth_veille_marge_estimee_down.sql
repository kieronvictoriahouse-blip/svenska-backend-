-- Retour arrière de 122_growth_veille_marge_estimee.sql.
-- Les positions déjà calculées avec une marge C06 estimée perdent cette
-- marge (origine « inconnue », montants vidés) plutôt que d'être
-- présentées comme « réelles » ; elles sont recalculées au passage
-- suivant de la veille. Ramener aussi le code qui lit la v2.
BEGIN;
UPDATE growth.concurrence_positions
   SET marge_source = 'inconnue', marge_unitaire_eur = NULL, marge_pct = NULL
 WHERE marge_source = 'estimee_c06';
ALTER TABLE growth.concurrence_positions DROP CONSTRAINT IF EXISTS concurrence_positions_marge_source_check;
ALTER TABLE growth.concurrence_positions ADD CONSTRAINT concurrence_positions_marge_source_check
  CHECK (marge_source IN ('reelle_c06', 'estimee_cout_achat', 'inconnue'));
COMMIT;
