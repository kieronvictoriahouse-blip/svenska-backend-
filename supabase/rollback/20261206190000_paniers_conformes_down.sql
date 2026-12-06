-- Retour arrière de 20261206190000_paniers_conformes.sql.
-- Non requis pour revenir au back-office précédent : il ignore ces objets,
-- sauf live_carts_sans_commande qui l'empêche, sans bloquer le paiement, de
-- rattacher un panier à sa commande.
-- Les lignes supprimées de live_carts ne sont pas restaurées, et les droits
-- publics retirés sur live_carts ne sont pas rendus (la RLS sans policy les
-- neutralisait déjà).
DROP FUNCTION IF EXISTS public.paniers_enregistrer_v1(integer, jsonb, jsonb);
DROP TABLE IF EXISTS public.paniers_agregats;
ALTER TABLE public.live_carts DROP CONSTRAINT IF EXISTS live_carts_sans_commande;
ALTER TABLE public.live_carts DROP CONSTRAINT IF EXISTS live_carts_page_type_check;
ALTER TABLE public.live_carts DROP CONSTRAINT IF EXISTS live_carts_statut_check;
ALTER TABLE public.live_carts DROP COLUMN IF EXISTS page_type;
ALTER TABLE public.live_carts DROP COLUMN IF EXISTS statut;
