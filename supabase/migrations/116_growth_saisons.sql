-- 116_growth_saisons.sql — Market Intelligence M2 : saisonnalité.
-- Calendrier des fêtes (growth.calendar_events, lu aussi par la
-- migration 106 des contenus : 116 s'applique avant 106), profils
-- saisonniers, source Wikipedia, détecteur D3. Le contrat M7
-- (growth.v_opportunites_appro_v1) garde ses colonnes et sa version :
-- il reçoit le type « saison », la date limite de stock et la date du pic.
-- Aucune donnée personnelle. Schéma growth : RLS sans politique, aucun
-- droit pour anon ni authenticated.
BEGIN;

-- ─── Calendrier : une ligne par fête et par année
CREATE TABLE IF NOT EXISTS growth.calendar_events (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id    text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  code           text NOT NULL CHECK (code ~ '^[a-z0-9_]+$' AND length(code) <= 60),
  year           integer NOT NULL CHECK (year BETWEEN 2020 AND 2100),
  date_debut     date NOT NULL,
  date_pic       date NOT NULL,
  name_fr        text NOT NULL CHECK (length(name_fr) BETWEEN 1 AND 120),
  name_sv        text CHECK (name_sv IS NULL OR length(name_sv) <= 120),
  name_en        text CHECK (name_en IS NULL OR length(name_en) <= 120),
  marche         text NOT NULL CHECK (marche IN ('SE', 'FR')),
  lead_days      integer NOT NULL CHECK (lead_days BETWEEN 0 AND 180),
  sujets         text[] NOT NULL DEFAULT '{}' CHECK (cardinality(sujets) <= 30),
  products_tags  text[] NOT NULL DEFAULT '{}' CHECK (cardinality(products_tags) <= 30),
  content_angles jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(content_angles) = 'array'),
  origine        text NOT NULL DEFAULT 'regle' CHECK (origine IN ('regle', 'manuel')),
  actif          boolean NOT NULL DEFAULT true,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (date_debut <= date_pic),
  CHECK (date_pic - date_debut <= 120),
  UNIQUE (boutique_id, code, year)
);
CREATE INDEX IF NOT EXISTS calendar_events_pic ON growth.calendar_events (boutique_id, date_pic);

-- ─── Profils saisonniers : 52 coefficients hebdomadaires par sujet
CREATE TABLE IF NOT EXISTS growth.seasonal_profiles (
  boutique_id        text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  sujet_cle          text NOT NULL CHECK (sujet_cle ~ '^[a-z0-9]+( [a-z0-9]+)*$' AND length(sujet_cle) <= 120),
  source             text NOT NULL CHECK (source ~ '^[a-z0-9_]+$'),
  mesure             text NOT NULL,
  coefficients       numeric(7,3)[] NOT NULL CHECK (array_length(coefficients, 1) = 52 AND array_ndims(coefficients) = 1),
  annees_observees   integer NOT NULL CHECK (annees_observees >= 1),
  semaines_observees integer NOT NULL CHECK (semaines_observees >= 52),
  semaine_pic        integer NOT NULL CHECK (semaine_pic BETWEEN 1 AND 52),
  coefficient_pic    numeric(7,3) NOT NULL,
  confiance          text NOT NULL CHECK (confiance IN ('faible', 'moyenne', 'forte')),
  sources_examinees  text[] NOT NULL DEFAULT '{}',
  calcule_le         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, sujet_cle)
);

DO $droits$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['calendar_events', 'seasonal_profiles'] LOOP
    EXECUTE format('ALTER TABLE growth.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON growth.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON growth.%I TO service_role', t);
  END LOOP;
END
$droits$;

-- ─── Sources, tâches, réglages (lignes ajoutées ; le CHECK n'est pas touché)
INSERT INTO growth.source_status (boutique_id, source, configured, freshness_days) VALUES
  ('sc', 'wikipedia_vues', false, 14),
  ('sc', 'calendrier', false, 45)
ON CONFLICT DO NOTHING;

-- Calendrier le 1er du mois ; Wikipedia le lundi, avant la détection (392).
-- Créées désactivées, comme celles de 107 : activation après un premier passage manuel vérifié.
INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority, enabled) VALUES
  ('sc', 'mie.calendrier', 'MIE', 'monthly:1', 380, false),
  ('sc', 'mie.wikipedia', 'MIE', 'weekly:1', 386, false)
ON CONFLICT DO NOTHING;

INSERT INTO growth.settings (boutique_id, key, value, comment) VALUES
  ('sc', 'mie.wikipedia_articles', '{"kanelbulle": "Kanelbulle", "semla": "Semla (brioche)", "lussekatt": "Lussekatt", "sainte lucie": "Sainte-Lucie (fête)", "fika": "Fika (pause café)", "midsommar": "Midsummer", "kladdkaka": "Kladdkaka", "surstromming": "Surströmming", "knackebrod": "Pain croquant suédois", "julmust": "Julmust", "kraftskiva": "Festin d''écrevisses", "smorgasbord": "Smörgåsbord", "pepparkakor": "Pain d''épices"}', 'Wikipedia : articles de fr.wikipedia suivis (clé MIE → titre exact de l''article, ni redirection ni page d''homonymie : les vues d''une redirection ne comptent pas l''article), 40 au plus'),
  ('sc', 'mie.delai_tournee_jours', '21', 'D3 : jours entre la tournée d''achat en Suède et la mise en vente'),
  ('sc', 'mie.saison_coefficient_pic', '1.5', 'D3 : coefficient saisonnier (1 = semaine moyenne) à partir duquel une semaine est un pic'),
  ('sc', 'mie.max_saisons', '10', 'D3 : nombre maximal d''opportunités saisonnières par détection')
ON CONFLICT DO NOTHING;

-- ─── Contrat M7, version 1 inchangée : mêmes colonnes, type « saison » en plus.
--     La correspondance produit se lit sur le sujet (sujet_cle) quand
--     l'opportunité porte sur un sujet ; un événement n'a pas de produit.
CREATE OR REPLACE VIEW growth.v_opportunites_appro_v1 WITH (security_invoker = true) AS
SELECT md5('mie:' || (o.signals->>'cle'))::uuid                          AS opportunite_id,
       o.dedupe_key                                                       AS opportunite_cle,
       1                                                                  AS version_contrat,
       o.boutique_id,
       replace(o.type, 'mie.', '')                                        AS type,
       o.signals->>'sujet'                                                AS sujet,
       t.product_id,
       t.gtin,
       o.signals->'catalogue'->>'correspondance'                          AS correspondance_catalogue,
       o.signals->'demande'->>'niveau'                                    AS demande_niveau,
       round(CASE WHEN (o.signals->'rentabilite'->>'unites_90j') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (o.signals->'rentabilite'->>'unites_90j')::numeric END, 1)       AS volume_unites_90j,
       round(CASE WHEN (o.signals->'rentabilite'->>'unites_90j') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (o.signals->'rentabilite'->>'unites_90j')::numeric END * 0.5, 1) AS volume_bas,
       round(CASE WHEN (o.signals->'rentabilite'->>'unites_90j') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (o.signals->'rentabilite'->>'unites_90j')::numeric END * 2, 1)   AS volume_haut,
       'unités'::text                                                     AS volume_unite,
       o.confidence                                                       AS confiance,
       ARRAY(SELECT jsonb_array_elements_text(coalesce(o.signals->'sources', '[]'::jsonb))) AS sources,
       o.signals->>'intention'                                            AS intention,
       CASE WHEN (o.signals->'rentabilite'->>'marge_unitaire_eur') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (o.signals->'rentabilite'->>'marge_unitaire_eur')::numeric END         AS marge_unitaire_estimee_eur,
       o.signals->'rentabilite'->>'origine_marge'                         AS origine_marge,
       o.signals->>'action_recommandee'                                   AS action_recommandee,
       (o.signals->>'verifie_le')::timestamptz                            AS verifie_le,
       o.expires_at                                                       AS expire_le,
       (o.signals->'saison'->>'date_limite_stock')::date                  AS date_limite_stock,
       (o.signals->'saison'->>'date_pic')::date                           AS saison_pic
  FROM growth.opportunities o
  LEFT JOIN growth.market_topics t ON t.boutique_id = o.boutique_id
       AND t.cle = coalesce(o.signals->>'sujet_cle', o.signals->>'cle')
 WHERE o.engine = 'MIE'
   AND o.type IN ('mie.reassort', 'mie.demande_exprimee', 'mie.recherche_sans_produit', 'mie.progression', 'mie.saison')
   AND o.status IN ('new', 'queued')
   AND o.signals ? 'cle';

REVOKE ALL ON growth.v_opportunites_appro_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_opportunites_appro_v1 TO service_role;

COMMIT;
