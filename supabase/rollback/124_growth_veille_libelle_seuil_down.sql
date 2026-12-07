-- Retour arrière de 124_growth_veille_libelle_seuil.sql : libellé de 118.
UPDATE growth.settings
   SET comment = 'Veille : lignes réalisées (C06, Supply) minimales pour employer la marge réelle'
 WHERE boutique_id = 'sc' AND key = 'mie.veille_c06_lignes_min';
