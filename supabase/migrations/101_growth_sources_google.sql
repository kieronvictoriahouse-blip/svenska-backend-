-- ═══════════════════════════════════════════════════════════════
-- Migration 101 — Growth Machine : sources Google en lecture (G01)
--
-- Faits quotidiens relevés chez Google par les tâches sources.* :
--   gsc_daily            clics et impressions Search Console (plateforme)
--   gsc_page_index       inspection d'URL (état d'indexation)
--   merchant_products    instantané quotidien des produits Merchant Center
--   merchant_perf_daily  clics et impressions Google Shopping (plateforme)
--   ga4_daily            sessions GA4 (visites consenties uniquement)
--
-- Les clics des plateformes et les sessions GA4 sont dans des tables
-- distinctes et ne s'additionnent jamais.
--
-- Même sécurité que 100 : RLS activée sans politique, aucun droit pour
-- anon/authenticated, clé de service seulement. Aucune donnée réelle :
-- les tables se remplissent depuis les API, une fois les variables
-- d'environnement posées sur Vercel.
--
-- Ré-exécutable (IF NOT EXISTS, ON CONFLICT DO NOTHING).
-- Retour arrière : supabase/rollback/101_growth_sources_google_down.sql.
-- ═══════════════════════════════════════════════════════════════

-- Horodatage des lignes réécrites par upsert.
CREATE OR REPLACE FUNCTION growth.horodater_maj() RETURNS trigger
LANGUAGE plpgsql SET search_path = growth, pg_catalog AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;

-- ─── Search Console : performances quotidiennes ──────────────────
CREATE TABLE IF NOT EXISTS growth.gsc_daily (
  boutique_id text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  date        date NOT NULL,
  page        text NOT NULL,
  query       text NOT NULL,              -- « (autres) » : requêtes anonymisées par Google
  country     text NOT NULL DEFAULT '',   -- ISO 3166-1 alpha-3, minuscules (Search Console)
  device      text NOT NULL DEFAULT '',   -- DESKTOP, MOBILE, TABLET
  clicks      integer NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  impressions integer NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  position    numeric(8,2) CHECK (position IS NULL OR position >= 1),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, date, page, query, country, device)
);
CREATE INDEX IF NOT EXISTS gsc_daily_page ON growth.gsc_daily (boutique_id, page, date);
COMMENT ON TABLE growth.gsc_daily IS
  'Clics et impressions Google Search comptés par Google (plateforme), date au fuseau de Search Console. Pas des sessions : ne jamais additionner à ga4_daily.';

-- ─── Search Console : inspection d'URL (historique par jour) ─────
CREATE TABLE IF NOT EXISTS growth.gsc_page_index (
  boutique_id      text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  url              text NOT NULL,
  checked_on       date NOT NULL,
  checked_at       timestamptz NOT NULL DEFAULT now(),
  verdict          text,   -- PASS, PARTIAL, FAIL, NEUTRAL
  coverage_state   text,
  indexing_state   text,
  robots_txt_state text,
  page_fetch_state text,
  last_crawl       timestamptz,
  google_canonical text,
  user_canonical   text,
  crawled_as       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, url, checked_on)
);
CREATE INDEX IF NOT EXISTS gsc_page_index_recent ON growth.gsc_page_index (boutique_id, checked_on DESC);

-- ─── Merchant Center : instantané quotidien des produits ─────────
CREATE TABLE IF NOT EXISTS growth.merchant_products (
  boutique_id          text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  snapshot_date        date NOT NULL,
  product_id           text NOT NULL,     -- langue~libellé de flux~offre (identifiant Merchant API)
  offer_id             text NOT NULL,
  content_language     text,
  feed_label           text,
  title                text,              -- titre effectif vu par Google
  price                numeric(12,2),     -- prix vu par Google
  currency             text,
  availability         text,
  status_free_listings text NOT NULL DEFAULT 'absent' CHECK (status_free_listings IN ('approved', 'pending', 'disapproved', 'absent')),
  status_shopping_ads  text NOT NULL DEFAULT 'absent' CHECK (status_shopping_ads IN ('approved', 'pending', 'disapproved', 'absent')),
  destination_statuses jsonb NOT NULL DEFAULT '[]'::jsonb,
  issues               jsonb NOT NULL DEFAULT '[]'::jsonb,
  fetched_at           timestamptz NOT NULL DEFAULT now(),
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, snapshot_date, product_id)
);
CREATE INDEX IF NOT EXISTS merchant_products_offre ON growth.merchant_products (boutique_id, offer_id, snapshot_date DESC);

-- ─── Merchant Center : performances quotidiennes ─────────────────
CREATE TABLE IF NOT EXISTS growth.merchant_perf_daily (
  boutique_id text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  date        date NOT NULL,
  offer_id    text NOT NULL,
  program     text NOT NULL CHECK (program IN ('free', 'ads', 'autre')),  -- free = ORGANIC, ads = ADS
  clicks      integer NOT NULL DEFAULT 0 CHECK (clicks >= 0),
  impressions integer NOT NULL DEFAULT 0 CHECK (impressions >= 0),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, date, offer_id, program)
);
CREATE INDEX IF NOT EXISTS merchant_perf_offre ON growth.merchant_perf_daily (boutique_id, offer_id, date);
COMMENT ON TABLE growth.merchant_perf_daily IS
  'Clics et impressions Google Shopping comptés par Google (plateforme). Pas des sessions : ne jamais additionner à ga4_daily.';

-- ─── GA4 : sessions quotidiennes ─────────────────────────────────
CREATE TABLE IF NOT EXISTS growth.ga4_daily (
  boutique_id      text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  date             date NOT NULL,
  channel_group    text NOT NULL DEFAULT '',
  source           text NOT NULL DEFAULT '',
  medium           text NOT NULL DEFAULT '',
  campaign         text NOT NULL DEFAULT '',
  landing_page     text NOT NULL DEFAULT '',
  sessions         integer NOT NULL DEFAULT 0 CHECK (sessions >= 0),
  engaged_sessions integer NOT NULL DEFAULT 0 CHECK (engaged_sessions >= 0),
  key_events       numeric(12,2) NOT NULL DEFAULT 0,
  purchase_revenue numeric(12,2) NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, date, channel_group, source, medium, campaign, landing_page)
);
CREATE INDEX IF NOT EXISTS ga4_daily_page ON growth.ga4_daily (boutique_id, landing_page, date);
COMMENT ON TABLE growth.ga4_daily IS
  'Sessions GA4 : seules les visites ayant accepté la mesure d''audience sont comptées. Ne jamais additionner aux clics de gsc_daily ou merchant_perf_daily.';

-- Horodatage des réécritures.
DROP TRIGGER IF EXISTS gsc_daily_maj ON growth.gsc_daily;
CREATE TRIGGER gsc_daily_maj BEFORE UPDATE ON growth.gsc_daily
  FOR EACH ROW EXECUTE FUNCTION growth.horodater_maj();
DROP TRIGGER IF EXISTS merchant_perf_daily_maj ON growth.merchant_perf_daily;
CREATE TRIGGER merchant_perf_daily_maj BEFORE UPDATE ON growth.merchant_perf_daily
  FOR EACH ROW EXECUTE FUNCTION growth.horodater_maj();
DROP TRIGGER IF EXISTS ga4_daily_maj ON growth.ga4_daily;
CREATE TRIGGER ga4_daily_maj BEFORE UPDATE ON growth.ga4_daily
  FOR EACH ROW EXECUTE FUNCTION growth.horodater_maj();

-- ─── Sécurité : même règle que 100 ───────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['gsc_daily', 'gsc_page_index', 'merchant_products', 'merchant_perf_daily', 'ga4_daily'] LOOP
    EXECUTE format('ALTER TABLE growth.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON growth.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON growth.%I TO service_role', t);
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION growth.horodater_maj() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION growth.horodater_maj() TO service_role;

-- ─── Tâches et état des sources ──────────────────────────────────
-- L'inspection hebdomadaire passe en fin de cycle (priorité 850, avant
-- orc.executer) : elle prend le temps restant et reprend par curseur.
INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority) VALUES
  ('sc', 'sources.gsc', 'ORC', 'daily', 30),
  ('sc', 'sources.merchant', 'ORC', 'daily', 31),
  ('sc', 'sources.ga4', 'ORC', 'daily', 32),
  ('sc', 'sources.gsc_index', 'ORC', 'weekly:1', 850)
ON CONFLICT DO NOTHING;

INSERT INTO growth.source_status (boutique_id, source, configured) VALUES
  ('sc', 'gsc', false),
  ('sc', 'merchant', false),
  ('sc', 'ga4', false)
ON CONFLICT DO NOTHING;
