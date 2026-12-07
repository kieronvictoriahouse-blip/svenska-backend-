-- Retour arrière de 122_growth_veille_marge_estimee.sql.
--
-- ORDRE : ramener d'abord le code qui lit la v1 (avant b5952b3), PUIS
-- exécuter ce script ; sinon le passage suivant de la veille, encore en
-- v2, écrirait « estimee_c06 » et échouerait sur la contrainte de 118.
-- Ensuite, relancer la veille une fois pour recalculer le dernier jour.
--
-- Les positions calculées avec une marge C06 estimée perdent cette marge
-- (origine « inconnue », montants vidés) plutôt que d'être présentées
-- comme « réelles ». Comme l'ancien code sans marge connue : une baisse
-- n'est plus proposée (« maintenir », prix proposé et effet vidés) ; une
-- hausse reste proposée, sans seuil de volume ; « différenciation » et
-- « à documenter » ne dépendent pas de la marge et restent. Chaque CASE
-- lit l'ancienne valeur de la ligne. Les opportunités déjà créées
-- restent : elles portent leur origine de marge.
BEGIN;
UPDATE growth.concurrence_positions
   SET marge_source = 'inconnue', marge_unitaire_eur = NULL, marge_pct = NULL, seuil_volume_pct = NULL,
       recommandation   = CASE WHEN recommandation = 'baisse_possible' THEN 'maintenir' ELSE recommandation END,
       prix_propose_eur = CASE WHEN recommandation = 'baisse_possible' THEN NULL ELSE prix_propose_eur END,
       effet_90j_eur    = CASE WHEN recommandation = 'baisse_possible' THEN NULL ELSE effet_90j_eur END,
       details = details - 'marge_apres_eur' - 'taux_contribution'
 WHERE marge_source = 'estimee_c06';
ALTER TABLE growth.concurrence_positions DROP CONSTRAINT IF EXISTS concurrence_positions_marge_source_check;
ALTER TABLE growth.concurrence_positions ADD CONSTRAINT concurrence_positions_marge_source_check
  CHECK (marge_source IN ('reelle_c06', 'estimee_cout_achat', 'inconnue'));
COMMIT;
