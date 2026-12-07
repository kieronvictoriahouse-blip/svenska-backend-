-- 118_growth_veille_concurrentielle.sql — Market Intelligence : veille
-- concurrentielle permanente (demande du titulaire du 6 décembre 2026).
--
-- - Concurrents : domaine, verdict des conditions d'utilisation, robots.txt,
--   délai entre deux pages. Une collecte automatique exige en base : un
--   concurrent validé, des conditions qui la permettent (auto_possible) et
--   l'autorisation journalisée du titulaire (qui, quand).
-- - Pages produit suivies (competitor_cibles) : la collecte automatique ne
--   lit QUE ces pages, jamais un parcours du site.
-- - Observations : produit rapproché, quantité nette, prix au kilo (ou au
--   litre) calculé par la base ; origine « merchant » (rapports Google
--   Merchant du compte de la boutique).
-- - Découverte : domaines concurrents vus par Google Shopping, proposés au
--   titulaire (jamais ajoutés seuls).
-- - Événements (vue) : nouvelle référence, changement de prix, début et fin
--   de promotion, rupture, retour en stock. Fenêtres SQL, aucune IA.
-- - Positionnement quotidien par produit et rapport hebdomadaire.
-- - Transmissions : type « rupture_concurrents » dans le contrat M7 (Supply,
--   colonnes v1 inchangées) ; contrat marketing v1 pour Growth.
--
-- Nos prix ne sont jamais modifiés : aucune écriture sur public.products.
-- Aucune donnée personnelle.
BEGIN;

-- ─── Concurrents : verdicts et autorisation
ALTER TABLE growth.competitors
  ADD COLUMN IF NOT EXISTS domaine text
    CHECK (domaine IS NULL OR (domaine ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' AND length(domaine) <= 120)),
  ADD COLUMN IF NOT EXISTS origine text NOT NULL DEFAULT 'liste' CHECK (origine IN ('liste', 'decouverte', 'manuel')),
  ADD COLUMN IF NOT EXISTS cgu_verdict text NOT NULL DEFAULT 'a_relire'
    CHECK (cgu_verdict IN ('a_relire', 'manuel_seul', 'auto_possible', 'interdit')),
  ADD COLUMN IF NOT EXISTS cgu_note text CHECK (cgu_note IS NULL OR length(cgu_note) <= 600),
  ADD COLUMN IF NOT EXISTS cgu_relu_le date,
  ADD COLUMN IF NOT EXISTS robots_verifie_le timestamptz,
  ADD COLUMN IF NOT EXISTS robots_resume text CHECK (robots_resume IS NULL OR length(robots_resume) <= 300),
  ADD COLUMN IF NOT EXISTS delai_entre_pages_s integer NOT NULL DEFAULT 10 CHECK (delai_entre_pages_s BETWEEN 5 AND 120),
  ADD COLUMN IF NOT EXISTS auto_autorise_par text,
  ADD COLUMN IF NOT EXISTS auto_autorise_le timestamptz;

CREATE UNIQUE INDEX IF NOT EXISTS competitors_domaine ON growth.competitors (boutique_id, domaine) WHERE domaine IS NOT NULL;

DO $c$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'competitors_auto_autorisee') THEN
    -- Autorisée = validée + conditions qui le permettent + autorisation datée et signée.
    ALTER TABLE growth.competitors ADD CONSTRAINT competitors_auto_autorisee CHECK (
      collecte_auto_statut <> 'autorisee'
      OR (valide AND cgu_verdict = 'auto_possible' AND auto_autorise_par IS NOT NULL AND auto_autorise_le IS NOT NULL));
  END IF;
END
$c$;

-- Verdicts relus le 6 décembre 2026 (détail : VEILLE_CONCURRENTIELLE.md).
-- Posés une seule fois : un verdict déjà relu (par le titulaire ensuite) n'est jamais réécrit.
UPDATE growth.competitors SET domaine = 'nordictemptations.com', cgu_verdict = 'interdit', cgu_relu_le = '2026-12-06',
  cgu_note = 'Site protégé par un défi anti-robot : relevés à la main seulement, jamais de contournement.'
 WHERE boutique_id = 'sc' AND code = 'nordic_temptations' AND cgu_relu_le IS NULL;
UPDATE growth.competitors SET domaine = 'sweetsbysvea.com', cgu_verdict = 'manuel_seul', cgu_relu_le = '2026-12-06',
  cgu_note = 'Conditions : aucune réutilisation du contenu sans accord écrit. Relevés à la main, ou accord écrit à demander.'
 WHERE boutique_id = 'sc' AND code = 'sweets_by_svea' AND cgu_relu_le IS NULL;
UPDATE growth.competitors SET domaine = 'onfos.de', cgu_verdict = 'auto_possible', cgu_relu_le = '2026-12-06',
  cgu_note = 'robots.txt ouvert à tous les robots (seul ClaudeBot, le robot d''Anthropic, est exclu ; notre collecteur est un programme de la boutique, sans IA). Conditions générales muettes sur la collecte. Possible après autorisation du titulaire : pages produit listées seulement, une page toutes les 10 s au plus.'
 WHERE boutique_id = 'sc' AND code = 'onfos' AND cgu_relu_le IS NULL;
UPDATE growth.competitors SET domaine = 'ikea.com', cgu_verdict = 'manuel_seul', cgu_relu_le = '2026-12-06',
  cgu_note = 'Conditions d''utilisation : consultation à titre personnel seulement. Relevés à la main.'
 WHERE boutique_id = 'sc' AND code = 'ikea_fr' AND cgu_relu_le IS NULL;
UPDATE growth.competitors SET domaine = 'willys.se', cgu_verdict = 'a_relire', cgu_relu_le = '2026-12-06',
  cgu_note = 'robots.txt : 10 s entre deux pages, recherche (/sok) interdite. Conditions du site introuvables : à relire avant toute collecte automatique.'
 WHERE boutique_id = 'sc' AND code = 'willys' AND cgu_relu_le IS NULL;

INSERT INTO growth.competitors (boutique_id, code, nom, url, pays, role, positionnement, domaine, cgu_verdict, cgu_note, cgu_relu_le) VALUES
  ('sc', 'google_shopping', 'Google Shopping (rapports du compte Merchant)', 'https://merchants.google.com', 'FR', 'reference_prix',
   'Prix de référence des offres comparables et domaines concurrents vus sur Google Shopping, lus dans les rapports du compte Merchant de la boutique.',
   NULL, 'auto_possible',
   'API officielle Merchant (rapports), compte de la boutique : usage prévu par Google, gratuit. Exige l''accès Google configuré par Growth.', '2026-12-06'),
  ('sc', 'amazon_fr', 'Amazon.fr (vendeurs d''épicerie suédoise)', 'https://www.amazon.fr', 'FR', 'concurrent',
   'Place de marché : vendeurs tiers de bonbons et d''épicerie suédois.',
   'amazon.fr', 'manuel_seul',
   'Conditions d''utilisation : extraction automatisée interdite ; l''API de prix exige un compte vendeur. Relevés à la main.', '2026-12-06')
ON CONFLICT DO NOTHING;

-- ─── Pages produit suivies (seules pages lues par la collecte automatique)
CREATE TABLE IF NOT EXISTS growth.competitor_cibles (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id          text NOT NULL DEFAULT 'sc',
  competitor_code      text NOT NULL,
  url                  text NOT NULL CHECK (url ~ '^https://[^/\s]+/\S*$' AND length(url) <= 500),
  product_id           uuid REFERENCES public.products(id) ON DELETE SET NULL,
  sujet_cle            text CHECK (sujet_cle IS NULL OR (sujet_cle ~ '^[a-z0-9]+( [a-z0-9]+)*$' AND length(sujet_cle) <= 120)),
  actif                boolean NOT NULL DEFAULT true,
  ajoute_par           text NOT NULL,
  ajoute_le            timestamptz NOT NULL DEFAULT now(),
  derniere_collecte_le timestamptz,
  dernier_statut       text CHECK (dernier_statut IS NULL OR dernier_statut IN ('ok', 'robots', 'erreur', 'sans_donnees', 'hors_domaine')),
  dernier_message      text CHECK (dernier_message IS NULL OR length(dernier_message) <= 300),
  FOREIGN KEY (boutique_id, competitor_code) REFERENCES growth.competitors(boutique_id, code) ON UPDATE CASCADE ON DELETE CASCADE,
  UNIQUE (boutique_id, url)
);

-- ─── Observations : produit rapproché, quantité nette, prix au kilo
ALTER TABLE growth.competitor_observations
  ADD COLUMN IF NOT EXISTS product_id uuid REFERENCES public.products(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS quantite_nette numeric(10,1) CHECK (quantite_nette IS NULL OR quantite_nette > 0),
  ADD COLUMN IF NOT EXISTS unite_nette text CHECK (unite_nette IS NULL OR unite_nette IN ('g', 'ml')),
  ADD COLUMN IF NOT EXISTS prix_par_kg_l numeric(10,2)
    GENERATED ALWAYS AS (CASE WHEN quantite_nette > 0 AND prix_eur IS NOT NULL THEN round(prix_eur * 1000 / quantite_nette, 2) END) STORED;

DO $o$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'competitor_observations_quantite') THEN
    ALTER TABLE growth.competitor_observations ADD CONSTRAINT competitor_observations_quantite
      CHECK ((quantite_nette IS NULL) = (unite_nette IS NULL));
  END IF;
  ALTER TABLE growth.competitor_observations DROP CONSTRAINT IF EXISTS competitor_observations_origine_check;
  ALTER TABLE growth.competitor_observations ADD CONSTRAINT competitor_observations_origine_check
    CHECK (origine IN ('manuel', 'csv', 'auto', 'merchant'));
END
$o$;
CREATE INDEX IF NOT EXISTS competitor_observations_produit ON growth.competitor_observations (boutique_id, product_id, observe_le DESC)
  WHERE product_id IS NOT NULL;

-- Dernière observation : mêmes colonnes qu'en 117, les nouvelles à la fin.
CREATE OR REPLACE VIEW growth.v_concurrence_derniere WITH (security_invoker = true) AS
SELECT DISTINCT ON (o.boutique_id, o.competitor_code, o.type, o.sujet_cle_k)
       o.boutique_id, o.competitor_code, c.nom AS competitor_nom, c.role, c.pays, c.valide, c.actif,
       o.observe_le, o.type, o.sujet_cle, o.libelle, o.gtin, o.prix_eur, o.prix_barre_eur, o.disponible, o.nouveaute,
       o.conservation_mois, o.produit_sec, o.seuil_livraison_eur, o.frais_livraison_eur, o.url, o.origine,
       o.product_id, o.quantite_nette, o.unite_nette, o.prix_par_kg_l
  FROM growth.competitor_observations o
  JOIN growth.competitors c ON c.boutique_id = o.boutique_id AND c.code = o.competitor_code
 ORDER BY o.boutique_id, o.competitor_code, o.type, o.sujet_cle_k, o.observe_le DESC, o.id DESC;

-- ─── Découverte : domaines concurrents proposés au titulaire
CREATE TABLE IF NOT EXISTS growth.competitor_candidates (
  boutique_id  text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  domaine      text NOT NULL CHECK (domaine ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' AND length(domaine) <= 120),
  source       text NOT NULL CHECK (source IN ('merchant_visibilite', 'observation', 'manuel')),
  premiere_vue date NOT NULL,
  derniere_vue date NOT NULL,
  vues         integer NOT NULL DEFAULT 1 CHECK (vues >= 1),
  indicateurs  jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(indicateurs) = 'object'),
  statut       text NOT NULL DEFAULT 'nouveau' CHECK (statut IN ('nouveau', 'ajoute', 'ignore')),
  decide_par   text,
  decide_le    timestamptz,
  CHECK (statut = 'nouveau' OR (decide_par IS NOT NULL AND decide_le IS NOT NULL)),
  CHECK (derniere_vue >= premiere_vue),
  PRIMARY KEY (boutique_id, domaine)
);

-- ─── Positionnement quotidien, par produit du catalogue
CREATE TABLE IF NOT EXISTS growth.concurrence_positions (
  boutique_id            text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  jour                   date NOT NULL,
  product_id             uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  notre_prix_eur         numeric(10,2) NOT NULL CHECK (notre_prix_eur >= 0),
  notre_livre_eur        numeric(10,2) NOT NULL CHECK (notre_livre_eur >= 0),
  notre_prix_kg_l        numeric(10,2),
  en_stock               boolean NOT NULL,
  concurrents            integer NOT NULL CHECK (concurrents >= 0),
  concurrents_en_stock   integer NOT NULL CHECK (concurrents_en_stock >= 0),
  livre_min_eur          numeric(10,2),
  livre_median_eur       numeric(10,2),
  livre_max_eur          numeric(10,2),
  prix_kg_l_median       numeric(10,2),
  base_comparaison       text NOT NULL CHECK (base_comparaison IN ('prix_livre', 'prix_article', 'prix_au_kilo', 'aucune')),
  rang                   integer CHECK (rang IS NULL OR rang >= 1),
  position               text NOT NULL CHECK (position IN ('moins_cher', 'dans_le_marche', 'plus_cher', 'seul_en_stock', 'sans_comparaison')),
  ecart_median_pct       numeric(8,1),
  marge_unitaire_eur     numeric(10,2),
  marge_pct              numeric(6,1),
  marge_source           text NOT NULL CHECK (marge_source IN ('reelle_c06', 'estimee_cout_achat', 'inconnue')),
  plancher_eur           numeric(10,2),
  prix_propose_eur       numeric(10,2),
  recommandation         text NOT NULL CHECK (recommandation IN ('hausse_possible', 'baisse_possible', 'maintenir', 'differenciation', 'a_documenter')),
  unites_90j             numeric(12,1) NOT NULL DEFAULT 0,
  effet_90j_eur          numeric(12,2),
  seuil_volume_pct       numeric(8,1),
  details                jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(details) = 'object'),
  calcule_le             timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, jour, product_id)
);

-- ─── Rapport hebdomadaire (lundi)
CREATE TABLE IF NOT EXISTS growth.rapports_concurrence (
  boutique_id text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  semaine     date NOT NULL CHECK (extract(isodow FROM semaine) = 1),
  genere_le   timestamptz NOT NULL DEFAULT now(),
  contenu     jsonb NOT NULL CHECK (jsonb_typeof(contenu) = 'object'),
  texte       text NOT NULL CHECK (length(texte) <= 60000),
  PRIMARY KEY (boutique_id, semaine)
);

DO $droits$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['competitor_cibles', 'competitor_candidates', 'concurrence_positions', 'rapports_concurrence'] LOOP
    EXECUTE format('ALTER TABLE growth.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON growth.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON growth.%I TO service_role', t);
  END LOOP;
END
$droits$;
REVOKE ALL ON growth.v_concurrence_derniere FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_concurrence_derniere TO service_role;

-- ─── Événements : comparaison de chaque relevé au précédent, même
--     concurrent et même produit (un relevé par jour, la promotion prime).
CREATE OR REPLACE VIEW growth.v_concurrence_evenements_v1 WITH (security_invoker = true) AS
WITH jour AS (
  SELECT DISTINCT ON (o.boutique_id, o.competitor_code, o.sujet_cle, o.observe_le)
         o.id, o.boutique_id, o.competitor_code, o.sujet_cle, o.product_id, o.libelle, o.observe_le, o.type,
         o.prix_eur, o.prix_barre_eur, o.disponible, o.url, o.origine,
         (o.type = 'promotion' OR (o.prix_barre_eur IS NOT NULL AND o.prix_eur IS NOT NULL AND o.prix_barre_eur > o.prix_eur)) AS en_promo
    FROM growth.competitor_observations o
   WHERE o.type IN ('produit', 'promotion') AND o.sujet_cle IS NOT NULL
   ORDER BY o.boutique_id, o.competitor_code, o.sujet_cle, o.observe_le, (o.type = 'promotion') DESC, o.id DESC
), suite AS (
  SELECT j.*,
         lag(j.observe_le) OVER w AS avant_le,
         lag(j.prix_eur)   OVER w AS prix_avant,
         lag(j.en_promo)   OVER w AS promo_avant,
         lag(j.disponible) OVER w AS dispo_avant,
         min(j.observe_le) OVER (PARTITION BY j.boutique_id, j.competitor_code) AS premier_releve,
         -- Réglage versionné : dernière version en vigueur ; valeur non numérique → 3 %.
         coalesce((SELECT CASE WHEN (s.value #>> '{}') ~ '^[0-9]+(\.[0-9]+)?$' THEN (s.value #>> '{}')::numeric END
                     FROM growth.settings s
                    WHERE s.boutique_id = j.boutique_id AND s.key = 'mie.veille_variation_pct' AND s.valid_from <= now()
                    ORDER BY s.version DESC LIMIT 1), 3) AS seuil_pct
    FROM jour j
  WINDOW w AS (PARTITION BY j.boutique_id, j.competitor_code, j.sujet_cle ORDER BY j.observe_le)
)
SELECT s.boutique_id, s.competitor_code, c.nom AS competitor_nom, c.role, c.valide, c.actif,
       s.sujet_cle, s.product_id, s.libelle, s.observe_le, s.avant_le, e.evenement,
       s.prix_avant, s.prix_eur AS prix_apres,
       CASE WHEN s.prix_avant > 0 AND s.prix_eur IS NOT NULL THEN round((s.prix_eur / s.prix_avant - 1) * 100, 1) END AS variation_pct,
       s.prix_barre_eur, s.disponible, s.url, s.origine
  FROM suite s
  JOIN growth.competitors c ON c.boutique_id = s.boutique_id AND c.code = s.competitor_code
 CROSS JOIN LATERAL (VALUES
   -- Le premier relevé d'un concurrent n'annonce rien : tout y serait « nouveau ».
   ('nouvelle_reference', s.avant_le IS NULL AND s.observe_le > s.premier_releve),
   ('changement_prix', s.avant_le IS NOT NULL AND s.prix_avant > 0 AND s.prix_eur > 0
      AND s.en_promo = s.promo_avant AND abs(s.prix_eur / s.prix_avant - 1) * 100 >= s.seuil_pct),
   ('debut_promotion', s.avant_le IS NOT NULL AND s.en_promo AND NOT s.promo_avant),
   ('fin_promotion', s.avant_le IS NOT NULL AND NOT s.en_promo AND s.promo_avant),
   ('rupture', s.avant_le IS NOT NULL AND s.disponible = false AND s.dispo_avant IS DISTINCT FROM false),
   ('retour_stock', s.avant_le IS NOT NULL AND s.disponible = true AND s.dispo_avant = false)
 ) AS e(evenement, vrai)
 WHERE e.vrai;
REVOKE ALL ON growth.v_concurrence_evenements_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_concurrence_evenements_v1 TO service_role;

-- ─── Économie par produit : unités vendues en ligne (commandes payées) et,
--     si Supply est déployé, contribution réelle C06 des lignes réalisées.
CREATE OR REPLACE FUNCTION growth.mie_veille_economie_v1(p_boutique text, p_jours integer DEFAULT 90)
RETURNS TABLE (product_id uuid, unites numeric, lignes_c06 integer, recette_minor bigint, contribution_minor bigint)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_depuis date := (now() AT TIME ZONE 'Europe/Paris')::date - greatest(1, least(coalesce(p_jours, 90), 730));
BEGIN
  IF to_regclass('supply.v_product_economics_v1') IS NULL THEN
    RETURN QUERY
      SELECT l.product_id::uuid, sum(l.qty)::numeric, 0, 0::bigint, 0::bigint
        FROM growth.v_order_lines l
       WHERE l.boutique_id = p_boutique AND l.canal = 'web' AND l.jour >= v_depuis
         AND l.product_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       GROUP BY 1;
  ELSE
    RETURN QUERY EXECUTE $q$
      WITH v AS (
        SELECT l.product_id::uuid AS product_id, sum(l.qty)::numeric AS unites
          FROM growth.v_order_lines l
         WHERE l.boutique_id = $1 AND l.canal = 'web' AND l.jour >= $2
           AND l.product_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         GROUP BY 1
      ), c AS (
        SELECT e.product_id::text::uuid AS product_id, count(*)::integer AS lignes,
               sum(e.recette_minor)::bigint AS recette, sum(e.contribution_minor)::bigint AS contribution
          FROM supply.v_product_economics_v1 e
         WHERE e.boutique_id = $1 AND e.canal = 'web' AND e.jour >= $2 AND e.etat = 'realized'
           AND e.contribution_minor IS NOT NULL AND e.product_id IS NOT NULL
         GROUP BY 1
      )
      SELECT coalesce(v.product_id, c.product_id), coalesce(v.unites, 0), coalesce(c.lignes, 0),
             coalesce(c.recette, 0), coalesce(c.contribution, 0)
        FROM v FULL JOIN c ON c.product_id = v.product_id $q$
      USING p_boutique, v_depuis;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION growth.mie_veille_economie_v1(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION growth.mie_veille_economie_v1(text, integer) TO service_role;

-- ─── Contrat M7 v1 (Supply) : colonnes inchangées. Type « rupture_concurrents »
--     en plus ; produit lu aussi dans le signal quand aucun sujet ne le porte.
CREATE OR REPLACE VIEW growth.v_opportunites_appro_v1 WITH (security_invoker = true) AS
SELECT md5('mie:' || (o.signals->>'cle'))::uuid                          AS opportunite_id,
       o.dedupe_key                                                       AS opportunite_cle,
       1                                                                  AS version_contrat,
       o.boutique_id,
       replace(o.type, 'mie.', '')                                        AS type,
       o.signals->>'sujet'                                                AS sujet,
       coalesce(t.product_id, CASE WHEN o.signals->'catalogue'->>'product_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                                   THEN (o.signals->'catalogue'->>'product_id')::uuid END) AS product_id,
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
   AND o.type IN ('mie.reassort', 'mie.demande_exprimee', 'mie.recherche_sans_produit', 'mie.progression', 'mie.saison',
                  'mie.ecart_concurrence', 'mie.nouveaute_suede', 'mie.rupture_concurrents')
   AND o.status IN ('new', 'queued')
   AND o.signals ? 'cle';
REVOKE ALL ON growth.v_opportunites_appro_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_opportunites_appro_v1 TO service_role;

-- ─── Contrat marketing v1 (Growth) : arguments de vente tirés de la veille.
CREATE OR REPLACE VIEW growth.v_opportunites_marketing_v1 WITH (security_invoker = true) AS
SELECT md5('mie:' || (o.signals->>'cle'))::uuid                          AS opportunite_id,
       o.dedupe_key                                                       AS opportunite_cle,
       1                                                                  AS version_contrat,
       o.boutique_id,
       replace(o.type, 'mie.', '')                                        AS type,
       o.signals->>'sujet'                                                AS sujet,
       CASE WHEN o.signals->'catalogue'->>'product_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN (o.signals->'catalogue'->>'product_id')::uuid END         AS product_id,
       o.title                                                            AS titre,
       o.signals->'marketing'->>'argument'                                AS argument,
       ARRAY(SELECT jsonb_array_elements_text(coalesce(o.signals->'marketing'->'canaux', '[]'::jsonb))) AS canaux,
       o.signals->>'action_recommandee'                                   AS action_recommandee,
       o.value_90d_eur                                                    AS valeur_90j_eur,
       o.confidence                                                       AS confiance,
       o.risk                                                             AS risque,
       o.signals->'concurrence'                                           AS preuves,
       (o.signals->>'verifie_le')::timestamptz                            AS verifie_le,
       o.expires_at                                                       AS expire_le
  FROM growth.opportunities o
 WHERE o.engine = 'MIE'
   AND o.type IN ('mie.avantage_prix', 'mie.exclusivite', 'mie.promo_concurrente')
   AND o.status IN ('new', 'queued')
   AND o.signals ? 'cle';
REVOKE ALL ON growth.v_opportunites_marketing_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_opportunites_marketing_v1 TO service_role;

-- ─── Sources, réglages, tâches (plage MIE 340–399)
INSERT INTO growth.source_status (boutique_id, source, configured, freshness_days) VALUES
  ('sc', 'veille_sites', false, 3),
  ('sc', 'merchant_concurrence', false, 7)
ON CONFLICT DO NOTHING;

INSERT INTO growth.settings (boutique_id, key, value, comment) VALUES
  ('sc', 'mie.veille_jours', '30', 'Veille : âge maximal d''un relevé pris en compte pour le positionnement (jours)'),
  ('sc', 'mie.veille_variation_pct', '3', 'Veille : variation de prix (%) signalée comme changement'),
  ('sc', 'mie.veille_pages_max_jour', '30', 'Veille : pages produit lues au plus par jour, tous concurrents autorisés confondus'),
  ('sc', 'mie.veille_budget_s', '60', 'Veille : temps maximal de collecte par passage (secondes). Avec 10 à 12 s entre deux pages d''un même site, 60 s ≈ 5 pages par jour ; les pages non lues passent en tête le lendemain'),
  ('sc', 'mie.veille_hausse_ecart_pct', '10', 'Veille : notre prix livré sous le médian d''au moins X % → hausse étudiée'),
  ('sc', 'mie.veille_hausse_max_pct', '8', 'Veille : hausse proposée en une fois au plus (%), ou un cran de prix (x,90 suivant) si ce pourcentage n''y suffit pas'),
  ('sc', 'mie.veille_sous_mediane_pct', '3', 'Veille : une hausse proposée reste au moins X % sous le prix livré médian'),
  ('sc', 'mie.veille_rupture_min', '2', 'Veille : concurrents en rupture (produit en stock ici) pour alerter Supply et Growth'),
  ('sc', 'mie.veille_c06_lignes_min', '5', 'Veille : lignes réalisées (C06, Supply) minimales pour employer la marge réelle'),
  ('sc', 'mie.veille_categories_google', '[422]', 'Veille : catégories Google (taxonomie produits) du rapport de visibilité concurrentielle. 422 = Alimentation, à confirmer au premier appel'),
  ('sc', 'mie.taux_sek_eur', '0.0926', 'Veille : conversion d''un prix en couronnes (règle de prix de la boutique : kr ÷ 10,80)')
ON CONFLICT DO NOTHING;

-- Créées désactivées, comme celles de 107 et 116 : activation après un premier passage manuel vérifié.
INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority, enabled) VALUES
  ('sc', 'mie.veille', 'MIE', 'daily', 390, false),
  ('sc', 'mie.veille_rapport', 'MIE', 'weekly:1', 396, false)
ON CONFLICT DO NOTHING;

COMMIT;
