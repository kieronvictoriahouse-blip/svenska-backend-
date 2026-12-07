-- Retour de 119_growth_mie_concurrents_seo.sql.
-- Retire le contrat SEO v1, les vues d'assortiment et de livraison, les
-- concurrents proposés par 119 qui n'ont ni relevé, ni page suivie, ni
-- validation, puis les colonnes « categories » et « livre_en_france ».
-- Un concurrent proposé par 119 déjà validé ou déjà relevé est CONSERVÉ :
-- ses relevés en dépendent (le supprimer, c'est perdre l'historique).
-- Est aussi CONSERVÉ, même sans relevé (contre-audit Supply du 07/12/2026) :
--   · une fiche du même code qui ne vient pas de la liste (domaine
--     découvert ou ajout manuel avant 119 : 119 ne l'a pas créée) ;
--   · une fiche relue par le titulaire (verdict, collecte…) : chaque
--     écriture de l'administration avance updated_at.
BEGIN;
DROP VIEW IF EXISTS growth.v_opportunites_seo_v1;
DROP VIEW IF EXISTS growth.v_concurrence_livraison_v1;
DROP VIEW IF EXISTS growth.v_concurrence_assortiment_v1;

DELETE FROM growth.competitors c
 WHERE c.boutique_id = 'sc'
   AND c.code IN ('karamell', 'candymix', 'candyrock', 'nordic_candy', 'bonbons_suedois_fr', 'espace_bonbon', 'svenska_affaren',
                  'swedish_food_shop', 'scandmarkt', 'capalus', 'scandikitchen', 'ica', 'coop_se', 'hemkop', 'mathem')
   AND NOT c.valide
   AND c.origine = 'liste'
   AND c.updated_at = c.created_at
   AND NOT EXISTS (SELECT 1 FROM growth.competitor_observations o WHERE o.boutique_id = c.boutique_id AND o.competitor_code = c.code)
   AND NOT EXISTS (SELECT 1 FROM growth.competitor_cibles t WHERE t.boutique_id = c.boutique_id AND t.competitor_code = c.code);

ALTER TABLE growth.competitors
  DROP COLUMN IF EXISTS livre_en_france,
  DROP COLUMN IF EXISTS categories;
COMMIT;
