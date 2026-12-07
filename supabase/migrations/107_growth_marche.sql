-- ═══════════════════════════════════════════════════════════════
-- 107 · GROWTH G07 : MARKET INTELLIGENCE (MIE), socle M1
--
-- Séries de signaux de marché normalisées, sujets rapprochés du
-- catalogue, imports CSV Google Trends, et fonctions d'agrégation en
-- lecture sur les tables internes (Search Console déjà collectée,
-- suggestions clients, alertes de retour en stock, compteurs anonymes
-- des paniers). Aucune donnée personnelle n'est copiée : les fonctions
-- ne lisent ni adresse, ni nom, ni identifiant de panier.
--
-- Conventions du schéma growth (migration 100) : RLS sans politique,
-- aucun droit pour anon ni authenticated, service_role seulement.
-- Rejouable (IF NOT EXISTS, OR REPLACE, ON CONFLICT DO NOTHING).
-- Retour : supabase/rollback/107_growth_marche_down.sql.
-- ═══════════════════════════════════════════════════════════════

BEGIN;

-- ─── Sujets : une requête, une marque ou un produit, rapprochés du catalogue
CREATE TABLE IF NOT EXISTS growth.market_topics (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id   text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  cle           text NOT NULL CHECK (cle ~ '^[a-z0-9]+( [a-z0-9]+)*$' AND length(cle) <= 120),
  libelle       text NOT NULL CHECK (length(libelle) BETWEEN 1 AND 300),
  type          text NOT NULL DEFAULT 'theme'
                CHECK (type IN ('produit', 'marque', 'categorie', 'theme', 'recette', 'fete')),
  synonymes     text[] NOT NULL DEFAULT '{}',
  gtin          text CHECK (gtin IS NULL OR gtin ~ '^[0-9]{8,14}$'),
  product_id    uuid REFERENCES public.products(id) ON DELETE SET NULL,
  catalog_match text NOT NULL DEFAULT 'inconnu'
                CHECK (catalog_match IN ('oui', 'partiel', 'non', 'masque', 'epuise', 'exclu', 'inconnu')),
  resolu_par    text NOT NULL DEFAULT 'regle' CHECK (resolu_par IN ('regle', 'ia', 'manuel')),
  verifie_le    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (boutique_id, cle)
);
COMMENT ON TABLE growth.market_topics IS
  'MIE : sujet canonique (clé normalisée) et son rapprochement avec le catalogue. resolu_par = manuel : jamais écrasé par la règle.';

-- ─── Points de signal : une valeur datée, sur l'échelle de sa source
CREATE TABLE IF NOT EXISTS growth.market_signal_points (
  boutique_id       text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  source            text NOT NULL CHECK (source ~ '^[a-z0-9_]+$'),
  sujet_cle         text NOT NULL CHECK (sujet_cle ~ '^[a-z0-9]+( [a-z0-9]+)*$' AND length(sujet_cle) <= 120),
  sujet_brut        text NOT NULL CHECK (length(sujet_brut) BETWEEN 1 AND 300),
  langue            text NOT NULL DEFAULT 'fr' CHECK (langue IN ('fr', 'sv', 'en')),
  geo               text NOT NULL DEFAULT 'FR' CHECK (geo IN ('FR', 'SE', 'EU')),
  granularite       text NOT NULL CHECK (granularite IN ('jour', 'semaine', 'mois')),
  periode_debut     date NOT NULL,
  periode_fin       date NOT NULL,
  mesure            text NOT NULL CHECK (mesure IN ('impressions', 'clics', 'position', 'volume_mensuel', 'interet_relatif',
                      'pages_vues', 'rang_meilleures_ventes', 'demandes', 'ajouts_panier', 'prix', 'presence')),
  valeur            numeric(14,4) NOT NULL,
  valeur_basse      numeric(14,4),
  valeur_haute      numeric(14,4),
  intention         text CHECK (intention IS NULL OR intention IN ('culturel', 'popularite', 'achat')),
  reference_externe text CHECK (reference_externe IS NULL OR length(reference_externe) <= 500),
  collecte_le       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, source, sujet_cle, mesure, geo, granularite, periode_debut),
  CHECK (periode_fin >= periode_debut)
);
CREATE INDEX IF NOT EXISTS market_signal_points_sujet
  ON growth.market_signal_points (boutique_id, sujet_cle, periode_debut);
CREATE INDEX IF NOT EXISTS market_signal_points_periode
  ON growth.market_signal_points (boutique_id, source, periode_debut);
COMMENT ON TABLE growth.market_signal_points IS
  'MIE : séries par source. Deux sources ne s''additionnent jamais (échelles différentes). Rapprochement avec market_topics par (boutique_id, sujet_cle = cle).';

-- ─── Imports CSV Google Trends (export manuel depuis trends.google.fr)
CREATE TABLE IF NOT EXISTS growth.trends_imports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  empreinte   text NOT NULL CHECK (empreinte ~ '^[0-9a-f]{64}$'),
  fichier     text CHECK (fichier IS NULL OR length(fichier) <= 200),
  termes      text[] NOT NULL CHECK (cardinality(termes) BETWEEN 1 AND 5),
  geo         text NOT NULL CHECK (geo IN ('FR', 'SE', 'EU')),
  granularite text NOT NULL CHECK (granularite IN ('jour', 'semaine', 'mois')),
  du          date NOT NULL,
  au          date NOT NULL,
  points      integer NOT NULL CHECK (points >= 0),
  importe_par text NOT NULL,
  importe_le  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (boutique_id, empreinte),
  CHECK (au >= du)
);

-- ─── Vue de synthèse « market_signals » (nom prévu au plan G07) :
--     dernier point connu par source, sujet et mesure.
CREATE OR REPLACE VIEW growth.market_signals WITH (security_invoker = true) AS
SELECT DISTINCT ON (p.boutique_id, p.source, p.sujet_cle, p.mesure, p.geo)
       p.boutique_id, p.source, p.sujet_cle, p.sujet_brut, p.mesure, p.geo, p.granularite,
       p.periode_debut, p.periode_fin, p.valeur, p.intention, p.collecte_le
  FROM growth.market_signal_points p
 ORDER BY p.boutique_id, p.source, p.sujet_cle, p.mesure, p.geo, p.periode_debut DESC;

-- ─── Fenêtres de détection, calculées en base (une ligne par série)
--     ref = dernier jour couvert. s13 : 91 jours ; d4 : 28 derniers jours ;
--     p4 : les 28 précédents ; a4 : les mêmes 28 jours un an plus tôt.
CREATE OR REPLACE FUNCTION growth.mie_fenetres(p_boutique text, p_ref date)
RETURNS TABLE (
  source text, sujet_cle text, mesure text, geo text,
  sujet_brut text, intention text, reference_externe text,
  s13 numeric, m13 numeric, n13 integer,
  d4 numeric, m_d4 numeric, n_d4 integer,
  p4 numeric, m_p4 numeric, n_p4 integer,
  a4 numeric, m_a4 numeric, n_a4 integer,
  semaines integer, premiere date, derniere date
)
LANGUAGE sql STABLE SET search_path = growth, pg_catalog AS $$
  SELECT p.source, p.sujet_cle, p.mesure, p.geo,
         (array_agg(p.sujet_brut ORDER BY p.periode_debut DESC))[1],
         max(p.intention),
         (array_agg(p.reference_externe ORDER BY p.periode_debut DESC))[1],
         coalesce(sum(p.valeur) FILTER (WHERE p.periode_debut >  p_ref - 91), 0),
         avg(p.valeur)          FILTER (WHERE p.periode_debut >  p_ref - 91),
         (count(*)              FILTER (WHERE p.periode_debut >  p_ref - 91))::int,
         coalesce(sum(p.valeur) FILTER (WHERE p.periode_debut >  p_ref - 28), 0),
         avg(p.valeur)          FILTER (WHERE p.periode_debut >  p_ref - 28),
         (count(*)              FILTER (WHERE p.periode_debut >  p_ref - 28))::int,
         coalesce(sum(p.valeur) FILTER (WHERE p.periode_debut >  p_ref - 56 AND p.periode_debut <= p_ref - 28), 0),
         avg(p.valeur)          FILTER (WHERE p.periode_debut >  p_ref - 56 AND p.periode_debut <= p_ref - 28),
         (count(*)              FILTER (WHERE p.periode_debut >  p_ref - 56 AND p.periode_debut <= p_ref - 28))::int,
         coalesce(sum(p.valeur) FILTER (WHERE p.periode_debut >  p_ref - 392 AND p.periode_debut <= p_ref - 364), 0),
         avg(p.valeur)          FILTER (WHERE p.periode_debut >  p_ref - 392 AND p.periode_debut <= p_ref - 364),
         (count(*)              FILTER (WHERE p.periode_debut >  p_ref - 392 AND p.periode_debut <= p_ref - 364))::int,
         count(DISTINCT p.periode_debut)::int,
         min(p.periode_debut), max(p.periode_debut)
    FROM growth.market_signal_points p
   WHERE p.boutique_id = p_boutique
     AND p.periode_debut > p_ref - 400 AND p.periode_debut <= p_ref
   GROUP BY p.source, p.sujet_cle, p.mesure, p.geo
   ORDER BY p.source, p.sujet_cle, p.mesure, p.geo
$$;

-- ─── Collectes internes : agrégats hebdomadaires sans donnée personnelle
--     Semaine = lundi (date_trunc ISO), au fuseau de Paris pour les horodatages.

-- Search Console (déjà collectée par sources.gsc), France seulement.
CREATE OR REPLACE FUNCTION growth.mie_gsc_semaines(p_boutique text, p_du date, p_au date)
RETURNS TABLE (semaine date, requete text, impressions bigint, clics bigint, position_moyenne numeric)
LANGUAGE sql STABLE SET search_path = growth, pg_catalog AS $$
  SELECT date_trunc('week', g.date)::date, g.query,
         sum(g.impressions)::bigint, sum(g.clicks)::bigint,
         round(sum(g.position * g.impressions) FILTER (WHERE g.position IS NOT NULL)
               / nullif(sum(g.impressions) FILTER (WHERE g.position IS NOT NULL), 0), 2)
    FROM growth.gsc_daily g
   WHERE g.boutique_id = p_boutique AND g.date BETWEEN p_du AND p_au
     AND g.query <> '(autres)' AND g.country = 'fra'
   GROUP BY 1, 2
  HAVING sum(g.impressions) > 0
   ORDER BY 1, 2
$$;

-- Suggestions clients : le seul texte du produit demandé (ni nom, ni adresse).
CREATE OR REPLACE FUNCTION growth.mie_suggestions_semaines(p_boutique text, p_du date, p_au date)
RETURNS TABLE (semaine date, produit text, langue text, demandes bigint)
LANGUAGE sql STABLE SET search_path = public, pg_catalog AS $$
  SELECT date_trunc('week', (s.created_at AT TIME ZONE 'Europe/Paris'))::date,
         left(lower(btrim(s.product_name)), 200),
         CASE WHEN max(s.lang) IN ('fr', 'sv', 'en') THEN max(s.lang) ELSE 'fr' END,
         count(*)::bigint
    FROM public.product_suggestions s
   WHERE s.boutique_id = p_boutique
     AND (s.created_at AT TIME ZONE 'Europe/Paris')::date BETWEEN p_du AND p_au
     AND coalesce(btrim(s.product_name), '') <> ''
   GROUP BY 1, 2
   ORDER BY 1, 2
$$;

-- Alertes de retour en stock : nombre d'inscriptions par produit (sans adresse).
CREATE OR REPLACE FUNCTION growth.mie_alertes_semaines(p_boutique text, p_du date, p_au date)
RETURNS TABLE (semaine date, product_id uuid, demandes bigint)
LANGUAGE sql STABLE SET search_path = public, pg_catalog AS $$
  SELECT date_trunc('week', (a.created_at AT TIME ZONE 'Europe/Paris'))::date, a.product_id, count(*)::bigint
    FROM public.stock_alerts a
    JOIN public.products p ON p.id = a.product_id
   WHERE p.boutique_id = p_boutique
     AND (a.created_at AT TIME ZONE 'Europe/Paris')::date BETWEEN p_du AND p_au
   GROUP BY 1, 2
   ORDER BY 1, 2
$$;

-- Compteurs anonymes des paniers (lot 2) : ajouts par produit.
-- En PL/pgSQL : public.paniers_agregats vient d'une migration horodatée,
-- rangée après 107 sur une installation neuve ; le corps n'est résolu
-- qu'à l'exécution.
CREATE OR REPLACE FUNCTION growth.mie_paniers_semaines(p_boutique text, p_du date, p_au date)
RETURNS TABLE (semaine date, product_id uuid, ajouts bigint, retraits bigint)
LANGUAGE plpgsql STABLE SET search_path = public, pg_catalog AS $$
BEGIN
  RETURN QUERY
  SELECT date_trunc('week', (a.heure AT TIME ZONE 'Europe/Paris'))::date, p.id,
         sum(a.ajouts)::bigint, sum(a.retraits)::bigint
    FROM public.paniers_agregats a
    JOIN public.products p ON p.id::text = a.produit_id
   WHERE p.boutique_id = p_boutique
     AND a.produit_id <> ''
     AND (a.heure AT TIME ZONE 'Europe/Paris')::date BETWEEN p_du AND p_au
   GROUP BY 1, 2
  HAVING sum(a.ajouts) > 0
   ORDER BY 1, 2;
END
$$;

-- ─── Contrat M7 vers le Supply Chain & Financial Engine (lecture seule)
--     Les décisions du moteur appro restent dans son schéma
--     (supply.v_decisions_opportunites_v1) : aucune écriture croisée.
--     opportunite_id est stable : il ne dépend que de la clé du sujet.
--     Volume : estimation centrale, intervalle ×0,5 à ×2 (hypothèses dans
--     growth.opportunities.signals.rentabilite).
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
       NULL::date                                                         AS date_limite_stock,
       NULL::date                                                         AS saison_pic
  FROM growth.opportunities o
  LEFT JOIN growth.market_topics t ON t.boutique_id = o.boutique_id AND t.cle = o.signals->>'cle'
 WHERE o.engine = 'MIE'
   AND o.type IN ('mie.reassort', 'mie.demande_exprimee', 'mie.recherche_sans_produit', 'mie.progression')
   AND o.status IN ('new', 'queued')
   AND o.signals ? 'cle';

-- ─── Droits : service_role seulement
DO $droits$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['market_topics', 'market_signal_points', 'trends_imports'] LOOP
    EXECUTE format('ALTER TABLE growth.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON growth.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON growth.%I TO service_role', t);
  END LOOP;
END $droits$;
REVOKE ALL ON growth.market_signals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.market_signals TO service_role;
REVOKE ALL ON growth.v_opportunites_appro_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_opportunites_appro_v1 TO service_role;
REVOKE ALL ON FUNCTION growth.mie_fenetres(text, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION growth.mie_gsc_semaines(text, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION growth.mie_suggestions_semaines(text, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION growth.mie_alertes_semaines(text, date, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION growth.mie_paniers_semaines(text, date, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION growth.mie_fenetres(text, date) TO service_role;
GRANT EXECUTE ON FUNCTION growth.mie_gsc_semaines(text, date, date) TO service_role;
GRANT EXECUTE ON FUNCTION growth.mie_suggestions_semaines(text, date, date) TO service_role;
GRANT EXECUTE ON FUNCTION growth.mie_alertes_semaines(text, date, date) TO service_role;
GRANT EXECUTE ON FUNCTION growth.mie_paniers_semaines(text, date, date) TO service_role;

-- ─── Sources (le CHECK de source_status est une expression régulière)
-- mie_gsc : couverture de l'agrégation MIE ; la fraîcheur de « gsc » reste tenue par sources.gsc.
INSERT INTO growth.source_status (boutique_id, source, configured, freshness_days) VALUES
  ('sc', 'mie_gsc', false, 8),
  ('sc', 'suggestions_clients', false, 8),
  ('sc', 'alertes_stock', false, 8),
  ('sc', 'paniers_agregats', false, 8),
  ('sc', 'trends_manuel', false, 120),
  ('sc', 'trends_api', false, 14)
ON CONFLICT DO NOTHING;

-- ─── Tâches : collecte quotidienne (données internes, 0 €), détection le lundi.
--     Plage MIE de l'orchestrateur : 340–399 (SUP 400–499 passe après, et lit
--     v_opportunites_appro_v1 déjà à jour).
--     Créées DÉSACTIVÉES (contre-revue Growth du 07/12/2026) : elles ne
--     tournent qu'après un premier passage manuel vérifié, sur décision
--     séparée (activation par Growth dans growth.jobs).
INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority, enabled) VALUES
  ('sc', 'mie.collecte', 'MIE', 'daily', 384, false),
  ('sc', 'mie.trends_api', 'MIE', 'weekly:1', 388, false),
  ('sc', 'mie.detection', 'MIE', 'weekly:1', 392, false)
ON CONFLICT DO NOTHING;

-- ─── Réglages neutres (modifiables dans le back-office)
INSERT INTO growth.settings (boutique_id, key, value, comment) VALUES
  ('sc', 'mie.d1_impressions_min', '30', 'D1 : impressions Search Console (France, 91 jours) au-delà desquelles une requête sans fiche devient une opportunité'),
  ('sc', 'mie.d2_ratio_recent', '2', 'D2 : 28 derniers jours ≥ ce multiple des 28 précédents'),
  ('sc', 'mie.d2_ratio_annuel', '1.5', 'D2 : 28 derniers jours ≥ ce multiple des mêmes 28 jours un an plus tôt'),
  ('sc', 'mie.d2_planchers', '{"gsc": 50, "suggestions_clients": 2, "alertes_stock": 2, "paniers_agregats": 5, "trends_manuel": 10, "trends_api": 10}', 'D2 : volume minimal sur 28 jours, par source et sur sa propre échelle (moyenne pour les échelles relatives)'),
  ('sc', 'mie.seo_impressions_min', '100', 'SEO : impressions sur 91 jours d''une requête dont la fiche est en position 8 à 20'),
  ('sc', 'mie.termes_marque', '["swedish cravings", "swedishcravings"]', 'Requêtes de marque, exclues des opportunités'),
  ('sc', 'mie.ctr_cible', '0.05', 'Hypothèse de valeur : part des impressions qui deviendraient des visites avec une fiche bien placée'),
  ('sc', 'mie.taux_conversion', '0.02', 'Hypothèse de valeur : part des visites qui achètent'),
  ('sc', 'mie.max_opportunites', '30', 'Nombre maximal d''opportunités proposées par passage de détection'),
  ('sc', 'mie.trends_termes', '["kanelbulle", "semla", "daim", "marabou", "kalles kaviar", "polkagris", "lakrits", "knäckebröd", "bonbons suédois", "fika"]', 'Termes suivis par l''API Google Trends (25 au plus), dès que l''accès sera accordé')
ON CONFLICT DO NOTHING;

COMMIT;
