-- Retour arrière de 313. Refusé s'il existe déjà des saisies des nouveaux
-- types (frais, substitutions, tickets) ou des photos : les exporter d'abord.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM supply.saisies_terrain WHERE type IN ('frais', 'substitution', 'kvitto')) THEN
    RAISE EXCEPTION '313 : saisies frais/substitution/kvitto présentes, exporter avant de revenir en arrière';
  END IF;
  IF to_regclass('storage.objects') IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'inkop-kvitton') THEN
      RAISE EXCEPTION '313 : photos de tickets présentes dans inkop-kvitton, exporter avant de revenir en arrière';
    END IF;
    DELETE FROM storage.buckets WHERE id = 'inkop-kvitton';
  END IF;
END $$;

DROP INDEX IF EXISTS supply.saisies_terrain_type_jour;
ALTER TABLE supply.saisies_terrain DROP CONSTRAINT IF EXISTS saisies_terrain_313_check;
ALTER TABLE supply.saisies_terrain DROP CONSTRAINT IF EXISTS saisies_terrain_type_check;
ALTER TABLE supply.saisies_terrain ADD CONSTRAINT saisies_terrain_type_check
  CHECK (type IN ('prix', 'indisponible', 'nouveaute', 'achat', 'colis', 'kilometrage', 'temps'));
