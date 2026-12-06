-- Retour arrière de 20261207030000_sauvegarde_inventaire.sql.
-- Ne touche à aucune donnée. Après ce retour arrière, /api/cron/sauvegarde
-- se replie sur l'OpenAPI (schéma public exposé seulement) et le signale
-- comme sauvegarde incomplète.
DROP FUNCTION IF EXISTS public.sauvegarde_page_v1(text, text, jsonb, integer, integer);
DROP FUNCTION IF EXISTS public.sauvegarde_page_v1(text, text, bigint, integer, integer);
DROP FUNCTION IF EXISTS public.sauvegarde_inventaire_v1();
