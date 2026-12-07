-- Retour arrière de 20261207040000_paniers_historique.sql.
-- Retire d'abord chaque import encore actif (soustraction exacte des heures
-- importées, jours recalculés), puis supprime le registre et les fonctions.
-- Ne touche ni aux commandes, ni aux paiements, ni aux paniers en cours.
DO $$
DECLARE
  r record;
BEGIN
  IF to_regclass('public.mesure_paniers_imports') IS NOT NULL THEN
    FOR r IN SELECT boutique_id, import_id FROM public.mesure_paniers_imports WHERE retire_le IS NULL LOOP
      PERFORM public.paniers_mesure_retirer_import_v1(r.boutique_id, r.import_id);
    END LOOP;
  END IF;
END $$;
DROP FUNCTION IF EXISTS public.paniers_mesure_imports_v1(text);
DROP FUNCTION IF EXISTS public.paniers_mesure_retirer_import_v1(text, text);
DROP FUNCTION IF EXISTS public.paniers_mesure_importer_v1(text, text, text, jsonb, text);
DROP FUNCTION IF EXISTS public.paniers_mesure_recalculer_jours_v1(text, date[]);
DROP TABLE IF EXISTS public.mesure_paniers_imports;
