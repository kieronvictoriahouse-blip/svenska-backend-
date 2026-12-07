-- ═══════════════════════════════════════════════════════════════════
-- 123 · Growth · rédaction : calendrier éditorial, brouillons (blog,
-- articles SEO, Instagram, Facebook, fiches produit, corrections SEO,
-- titres Merchant), maillage interne et rapport quotidien
-- (mission du titulaire du 7/12/2026, § 1).
--
-- RIEN N'EST PUBLIÉ. Les tâches écrivent des brouillons dans
-- growth.brouillons ; seul le titulaire les valide ou les rejette dans
-- Croissance → Rédaction. Le statut « publie » n'est posé qu'à la main,
-- quand le titulaire a publié lui-même. Aucune tâche n'écrit sur le site,
-- dans le catalogue, dans Merchant Center ni sur un réseau social.
--
-- Textes : modèle déterministe tiré des seules données du catalogue ; la
-- passerelle IA (113) les enrichit quand le titulaire l'active (clé,
-- ia.actif, niveau 2 des moteurs BLG/CSE/SEO), dans l'enveloppe Growth
-- (7 $ sur les 10 $ du mois). Sans activation : aucun appel, aucun coût.
--
-- Même régime que 100 : RLS active, aucun droit pour anon ni
-- authenticated, lecture et écriture par la clé de service seulement.
-- Ré-exécutable. Retour arrière : supabase/rollback/123_growth_redaction_down.sql.
-- ═══════════════════════════════════════════════════════════════════

BEGIN;

CREATE TABLE IF NOT EXISTS growth.calendrier_editorial (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id  text NOT NULL,
  jour         date NOT NULL,
  canal        text NOT NULL CHECK (canal IN ('blog', 'instagram', 'facebook')),
  theme        text NOT NULL CHECK (theme IN ('evenement', 'nouveaute', 'retour', 'incontournable', 'usage', 'recherche', 'origine')),
  titre        text NOT NULL CHECK (char_length(titre) BETWEEN 3 AND 200),
  evenement_code text,
  produit_ids  text[] NOT NULL DEFAULT '{}',
  angle        text CHECK (angle IS NULL OR char_length(angle) <= 300),
  sujet_ref    text,
  dedupe_key   text NOT NULL,
  statut       text NOT NULL DEFAULT 'prevu' CHECK (statut IN ('prevu', 'brouillon', 'annule')),
  brouillon_id uuid,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (boutique_id, dedupe_key)
);
CREATE INDEX IF NOT EXISTS calendrier_editorial_jour ON growth.calendrier_editorial (boutique_id, jour);

CREATE TABLE IF NOT EXISTS growth.brouillons (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id  text NOT NULL,
  engine       text NOT NULL CHECK (engine IN ('BLG', 'CSE', 'SEO', 'SHP')),
  canal        text NOT NULL CHECK (canal IN ('blog', 'instagram', 'facebook', 'fiche', 'seo', 'merchant')),
  type         text NOT NULL CHECK (char_length(type) BETWEEN 3 AND 60),
  sujet_ref    text,
  dedupe_key   text NOT NULL,
  titre        text NOT NULL CHECK (char_length(titre) BETWEEN 3 AND 200),
  corps        text NOT NULL CHECK (char_length(corps) BETWEEN 1 AND 20000),
  langue       text NOT NULL DEFAULT 'fr' CHECK (langue IN ('fr', 'sv', 'en')),
  meta         jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(meta) = 'object'),
  source       text NOT NULL CHECK (source IN ('ia', 'modele')),
  modele       text,
  cout_usd     numeric(10, 6) NOT NULL DEFAULT 0 CHECK (cout_usd >= 0),
  usage_id     bigint,
  prevu_le     date,
  statut       text NOT NULL DEFAULT 'brouillon' CHECK (statut IN ('brouillon', 'valide', 'rejete', 'publie')),
  motif        text CHECK (motif IS NULL OR char_length(motif) <= 500),
  decide_par   text,
  decide_le    timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (boutique_id, dedupe_key),
  -- Une décision porte toujours son auteur et sa date.
  CHECK (statut = 'brouillon' OR (decide_par IS NOT NULL AND decide_le IS NOT NULL)),
  -- Un rejet porte toujours son motif.
  CHECK (statut <> 'rejete' OR coalesce(btrim(motif), '') <> '')
);
CREATE INDEX IF NOT EXISTS brouillons_statut ON growth.brouillons (boutique_id, statut, canal, created_at DESC);

CREATE TABLE IF NOT EXISTS growth.rapports_quotidiens (
  boutique_id  text NOT NULL,
  jour         date NOT NULL,
  contenu      jsonb NOT NULL CHECK (jsonb_typeof(contenu) = 'object'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, jour)
);

ALTER TABLE growth.calendrier_editorial ENABLE ROW LEVEL SECURITY;
ALTER TABLE growth.brouillons ENABLE ROW LEVEL SECURITY;
ALTER TABLE growth.rapports_quotidiens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON growth.calendrier_editorial, growth.brouillons, growth.rapports_quotidiens FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON growth.calendrier_editorial, growth.brouillons, growth.rapports_quotidiens TO service_role;

-- Tâches : lecture des données déjà collectées et du catalogue ; écriture
-- dans les seules tables ci-dessus et dans la file d'opportunités.
INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority) VALUES
  ('sc', 'seo.fiches', 'SEO', 'daily', 220),
  ('sc', 'seo.maillage', 'SEO', 'weekly:1', 230),
  ('sc', 'seo.corrections', 'SEO', 'daily', 240),
  ('sc', 'red.calendrier', 'BLG', 'daily', 300),
  ('sc', 'red.brouillons', 'BLG', 'daily', 310),
  ('sc', 'rap.quotidien', 'ORC', 'daily', 890)
ON CONFLICT DO NOTHING;

INSERT INTO growth.settings (boutique_id, key, value, comment) VALUES
  ('sc', 'red.horizon_jours', '42', 'Jours planifiés à l''avance dans le calendrier éditorial'),
  ('sc', 'red.avance_jours', '14', 'Un brouillon est préparé quand son créneau tombe dans ce nombre de jours'),
  ('sc', 'red.rythme', '{"blog": [4], "instagram": [2, 5], "facebook": [3]}', 'Jours de la semaine (1 = lundi) de chaque canal'),
  ('sc', 'red.brouillons_max', '6', 'Brouillons écrits au plus par passage (toutes catégories)'),
  ('sc', 'red.repos_produit_jours', '21', 'Un produit n''est pas remis en avant avant ce nombre de jours'),
  ('sc', 'red.gamme', '"haiku"', 'Gamme de modèle des brouillons quand la passerelle IA est active'),
  ('sc', 'red.site', '"https://www.swedishcravings.fr"', 'Adresse publique du site (liens des brouillons, maillage)'),
  ('sc', 'red.fiche_desc_min', '250', 'Longueur minimale d''une description française de fiche (caractères)'),
  ('sc', 'red.fiches_brouillons_max', '5', 'Descriptions de fiche préparées au plus par passage'),
  ('sc', 'red.maillage_liens_min', '2', 'Liens internes entrants minimaux d''une fiche produit active'),
  ('sc', 'red.maillage_pages_max', '250', 'Pages du site lues au plus par passage du maillage'),
  ('sc', 'red.fiches_propositions_max', '20', 'Fiches incomplètes proposées au plus par passage (les plus graves d''abord)')
ON CONFLICT DO NOTHING;

COMMIT;
