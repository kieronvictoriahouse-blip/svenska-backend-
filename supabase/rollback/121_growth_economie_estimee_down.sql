-- Retour arrière de 121_growth_economie_estimee.sql : la v2 disparaît, la v1
-- (118) reste. SEO & Shopping retombe alors sur « valeur manquante » tant que
-- le code qui lit la v2 n'est pas lui aussi ramené en arrière.
DROP FUNCTION IF EXISTS growth.mie_veille_economie_v2(text, integer);
UPDATE growth.settings
   SET comment = 'Lignes de vente web réalisées (Supply, 90 jours) exigées pour chiffrer une valeur ; au-dessous : valeur manquante'
 WHERE boutique_id = 'sc' AND key = 'seo.contribution_lignes_min';
