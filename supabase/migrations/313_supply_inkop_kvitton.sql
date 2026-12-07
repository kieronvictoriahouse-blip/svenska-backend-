-- ═══════════════════════════════════════════════════════════════
-- 313 · S08 : frais, substitutions et photos de tickets de l'assistant
-- d'achat. PRÉPARÉE, NON APPLIQUÉE : à passer par Growth (seul
-- déployeur) après validation du titulaire.
--
-- · saisies_terrain accepte trois types de plus : frais (kr), substitution
--   (produit prévu → EAN du remplaçant, prix kr), kvitto (total kr + photo) ;
-- · bucket de stockage PRIVÉ inkop-kvitton (3 Mo, JPEG/PNG/WebP), sans
--   aucune politique pour anon ni authenticated : seule la clé de service
--   (routes serveur) y lit et écrit. Lien de lecture signé et court côté
--   back-office.
-- ═══════════════════════════════════════════════════════════════

ALTER TABLE supply.saisies_terrain DROP CONSTRAINT IF EXISTS saisies_terrain_type_check;
ALTER TABLE supply.saisies_terrain ADD CONSTRAINT saisies_terrain_type_check
  CHECK (type IN ('prix', 'indisponible', 'nouveaute', 'achat', 'colis', 'kilometrage', 'temps', 'frais', 'substitution', 'kvitto'));

-- Une substitution porte le produit prévu ET l'EAN du remplaçant ; un ticket porte sa photo.
ALTER TABLE supply.saisies_terrain DROP CONSTRAINT IF EXISTS saisies_terrain_313_check;
ALTER TABLE supply.saisies_terrain ADD CONSTRAINT saisies_terrain_313_check CHECK (
  (type <> 'substitution' OR (product_id IS NOT NULL AND ean IS NOT NULL)) AND
  (type <> 'kvitto' OR (photo_chemin IS NOT NULL AND photo_chemin ~ '^[a-z]{2,8}/[0-9]{4}-[0-9]{2}-[0-9]{2}/[A-Za-z0-9_-]{8,64}\.(jpg|png|webp)$')) AND
  (type NOT IN ('frais', 'kvitto') OR (valeur IS NOT NULL AND unite = 'sek'))
);

CREATE INDEX IF NOT EXISTS saisies_terrain_type_jour ON supply.saisies_terrain (boutique_id, type, saisie_le);

DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public) VALUES ('inkop-kvitton', 'inkop-kvitton', false)
    ON CONFLICT (id) DO UPDATE SET public = false;
    -- Limites de taille et de type, là où le stockage Supabase les porte.
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'storage' AND table_name = 'buckets' AND column_name = 'allowed_mime_types') THEN
      EXECUTE $q$UPDATE storage.buckets SET file_size_limit = 3145728, allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'] WHERE id = 'inkop-kvitton'$q$;
    END IF;
  END IF;
END $$;
