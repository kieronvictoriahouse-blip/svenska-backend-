-- Retour arrière de 20261207200000_conversion_quantites_produits.sql.
--
-- ORDRE : ramener d'abord le code qui lit ces colonnes (veille, vitrine,
-- flux, Supply), PUIS exécuter ce script. `weight` n'a jamais été touché :
-- rien à restaurer. Les colonnes calculées disparaissent avec leurs valeurs
-- (elles se recalculent en réappliquant la migration).
BEGIN;
DROP TRIGGER IF EXISTS quantites_lots ON public.products;
DROP TRIGGER IF EXISTS quantites_produit ON public.products;
DROP FUNCTION IF EXISTS public.quantites_lots_rafraichir();
DROP FUNCTION IF EXISTS public.quantites_produit_calculer();
DROP FUNCTION IF EXISTS public.produit_quantites(uuid, text, text[], jsonb, uuid[]);
DROP FUNCTION IF EXISTS public.quantite_lue(text);
ALTER TABLE public.products
  DROP CONSTRAINT IF EXISTS products_quantite_unite_check,
  DROP CONSTRAINT IF EXISTS products_quantite_origine_check,
  DROP CONSTRAINT IF EXISTS products_prix_unitaire_motif_check,
  DROP CONSTRAINT IF EXISTS products_poids_brut_origine_check,
  DROP COLUMN IF EXISTS quantite_nette,
  DROP COLUMN IF EXISTS quantite_unite,
  DROP COLUMN IF EXISTS quantite_origine,
  DROP COLUMN IF EXISTS quantite_prix_unitaire,
  DROP COLUMN IF EXISTS prix_unitaire_motif,
  DROP COLUMN IF EXISTS poids_brut_g,
  DROP COLUMN IF EXISTS poids_brut_origine;
COMMIT;
