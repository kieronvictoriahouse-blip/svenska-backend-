-- 117_growth_concurrence.sql — Market Intelligence M3 : concurrence et
-- nouveautés suédoises. Concurrents (liste proposée, à valider par le
-- titulaire), observations datées avec historique (prix, promotions,
-- disponibilité, nouveautés, frais et seuils de livraison), imports CSV.
-- Saisie manuelle ou CSV seulement : aucune collecte automatique tant que
-- robots.txt et les conditions d'utilisation de chaque site ne sont pas
-- relus et que le titulaire ne l'a pas autorisée (contrainte en base).
-- Contrat M7 v1 inchangé dans ses colonnes : types « ecart_concurrence »
-- et « nouveaute_suede » en plus. Aucune donnée personnelle.
BEGIN;

-- ─── Concurrents et repères
CREATE TABLE IF NOT EXISTS growth.competitors (
  boutique_id          text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  code                 text NOT NULL CHECK (code ~ '^[a-z0-9_]+$' AND length(code) <= 40),
  nom                  text NOT NULL CHECK (length(nom) BETWEEN 1 AND 120),
  url                  text CHECK (url IS NULL OR (url ~ '^https://' AND length(url) <= 300)),
  pays                 text NOT NULL CHECK (pays ~ '^[A-Z]{2}$'),
  role                 text NOT NULL CHECK (role IN ('concurrent', 'reference_prix', 'enseigne_suedoise')),
  positionnement       text CHECK (positionnement IS NULL OR length(positionnement) <= 500),
  collecte             text NOT NULL DEFAULT 'manuel' CHECK (collecte IN ('manuel', 'auto')),
  collecte_auto_statut text NOT NULL DEFAULT 'non_evaluee' CHECK (collecte_auto_statut IN ('non_evaluee', 'autorisee', 'interdite')),
  collecte_auto_note   text CHECK (collecte_auto_note IS NULL OR length(collecte_auto_note) <= 500),
  valide               boolean NOT NULL DEFAULT false,
  valide_par           text,
  valide_le            timestamptz,
  actif                boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, code),
  -- Une collecte automatique n'existe que sur un site relu et autorisé.
  CHECK (collecte = 'manuel' OR collecte_auto_statut = 'autorisee'),
  CHECK (NOT valide OR (valide_par IS NOT NULL AND valide_le IS NOT NULL))
);

-- ─── Imports CSV (idempotents par empreinte)
CREATE TABLE IF NOT EXISTS growth.competitor_imports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  empreinte   text NOT NULL CHECK (empreinte ~ '^[0-9a-f]{64}$'),
  fichier     text CHECK (fichier IS NULL OR length(fichier) <= 200),
  lignes      integer NOT NULL CHECK (lignes >= 0),
  importe_par text NOT NULL,
  importe_le  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (boutique_id, empreinte)
);

-- ─── Observations datées : l'historique n'est jamais réécrit, une ligne
--     par concurrent, jour, type et sujet (une nouvelle saisie du même
--     jour remplace celle du jour).
CREATE TABLE IF NOT EXISTS growth.competitor_observations (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id         text NOT NULL DEFAULT 'sc',
  competitor_code     text NOT NULL,
  observe_le          date NOT NULL,
  type                text NOT NULL CHECK (type IN ('produit', 'promotion', 'livraison', 'contenu')),
  sujet_cle           text CHECK (sujet_cle IS NULL OR (sujet_cle ~ '^[a-z0-9]+( [a-z0-9]+)*$' AND length(sujet_cle) <= 120)),
  sujet_cle_k         text GENERATED ALWAYS AS (coalesce(sujet_cle, '')) STORED,
  libelle             text NOT NULL CHECK (length(libelle) BETWEEN 1 AND 300),
  gtin                text CHECK (gtin IS NULL OR gtin ~ '^[0-9]{8,14}$'),
  prix_eur            numeric(10,2) CHECK (prix_eur IS NULL OR prix_eur >= 0),
  prix_barre_eur      numeric(10,2) CHECK (prix_barre_eur IS NULL OR prix_barre_eur >= 0),
  disponible          boolean,
  nouveaute           boolean NOT NULL DEFAULT false,
  conservation_mois   integer CHECK (conservation_mois IS NULL OR conservation_mois BETWEEN 0 AND 120),
  produit_sec         boolean,
  seuil_livraison_eur numeric(10,2) CHECK (seuil_livraison_eur IS NULL OR seuil_livraison_eur >= 0),
  frais_livraison_eur numeric(10,2) CHECK (frais_livraison_eur IS NULL OR frais_livraison_eur >= 0),
  url                 text CHECK (url IS NULL OR (url ~ '^https://' AND length(url) <= 500)),
  origine             text NOT NULL CHECK (origine IN ('manuel', 'csv', 'auto')),
  import_id           uuid REFERENCES growth.competitor_imports(id) ON DELETE SET NULL,
  collecte_le         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (boutique_id, competitor_code) REFERENCES growth.competitors(boutique_id, code) ON UPDATE CASCADE,
  CHECK (type IN ('livraison', 'contenu') OR sujet_cle IS NOT NULL),
  CHECK (observe_le <= current_date + 1),  -- jour de Paris, serveur en UTC
  UNIQUE (boutique_id, competitor_code, observe_le, type, sujet_cle_k)
);
CREATE INDEX IF NOT EXISTS competitor_observations_sujet ON growth.competitor_observations (boutique_id, sujet_cle, observe_le DESC);

-- Dernière observation connue par concurrent, type et sujet.
CREATE OR REPLACE VIEW growth.v_concurrence_derniere WITH (security_invoker = true) AS
SELECT DISTINCT ON (o.boutique_id, o.competitor_code, o.type, o.sujet_cle_k)
       o.boutique_id, o.competitor_code, c.nom AS competitor_nom, c.role, c.pays, c.valide, c.actif,
       o.observe_le, o.type, o.sujet_cle, o.libelle, o.gtin, o.prix_eur, o.prix_barre_eur, o.disponible, o.nouveaute,
       o.conservation_mois, o.produit_sec, o.seuil_livraison_eur, o.frais_livraison_eur, o.url, o.origine
  FROM growth.competitor_observations o
  JOIN growth.competitors c ON c.boutique_id = o.boutique_id AND c.code = o.competitor_code
 ORDER BY o.boutique_id, o.competitor_code, o.type, o.sujet_cle_k, o.observe_le DESC, o.id DESC;

DO $droits$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['competitors', 'competitor_imports', 'competitor_observations'] LOOP
    EXECUTE format('ALTER TABLE growth.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON growth.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON growth.%I TO service_role', t);
  END LOOP;
END
$droits$;
REVOKE ALL ON growth.v_concurrence_derniere FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_concurrence_derniere TO service_role;

-- ─── Liste proposée, NON validée : le titulaire valide chaque ligne dans
--     le back-office. Aucune n'est collectée automatiquement.
INSERT INTO growth.competitors (boutique_id, code, nom, url, pays, role, positionnement, collecte_auto_statut, collecte_auto_note) VALUES
  ('sc', 'nordic_temptations', 'Nordic Temptations', 'https://nordictemptations.com', 'FR', 'concurrent',
   'Boutique et café scandinaves à Antibes, livraison dans toute la France : concurrent direct.',
   'interdite', 'Site protégé par un défi anti-robot : relevés à la main uniquement, jamais de contournement.'),
  ('sc', 'sweets_by_svea', 'Sweets by Svea', 'https://sweetsbysvea.com', 'SE', 'concurrent',
   'Bonbons et épicerie suédoise en ligne, boutique UE (/en-eu) en euros : repère de prix et de meilleures ventes.',
   'non_evaluee', 'Conditions d''utilisation et robots.txt à relire avant toute collecte automatique.'),
  ('sc', 'onfos', 'Onfos', 'https://www.onfos.de', 'DE', 'concurrent',
   'Épicerie suédoise allemande (gamme ICA), livre en France.',
   'non_evaluee', 'Conditions d''utilisation et robots.txt à relire avant toute collecte automatique.'),
  ('sc', 'ikea_fr', 'IKEA France (épicerie suédoise)', 'https://www.ikea.com/fr/fr/', 'FR', 'reference_prix',
   'Rayon épicerie suédoise : repère de prix et d''assortiment grand public.',
   'non_evaluee', 'Conditions d''utilisation et robots.txt à relire avant toute collecte automatique.'),
  ('sc', 'willys', 'Willys', 'https://www.willys.se', 'SE', 'enseigne_suedoise',
   'Enseigne suédoise : nouveautés et prix en Suède (D7).',
   'non_evaluee', 'Recherche produit déjà consultée à la main ; usage automatique à valider.')
ON CONFLICT DO NOTHING;

INSERT INTO growth.source_status (boutique_id, source, configured, freshness_days) VALUES
  ('sc', 'concurrents', false, 45),
  ('sc', 'nouveautes_suede', false, 45)
ON CONFLICT DO NOTHING;

INSERT INTO growth.settings (boutique_id, key, value, comment) VALUES
  ('sc', 'mie.concurrence_jours', '90', 'D4, D7, D8 : âge maximal d''une observation prise en compte (jours)'),
  ('sc', 'mie.d4_concurrents_min', '2', 'D4 : nombre de concurrents validés qui proposent un produit absent ici'),
  ('sc', 'mie.d8_ecart_pct', '15', 'D8 : écart de notre prix au-dessus du prix médian observé (%) qui déclenche une proposition'),
  ('sc', 'mie.d8_marge_min_pct', '25', 'D8 : marge brute minimale (% du prix TTC) sous laquelle on ne propose pas d''aligner'),
  ('sc', 'mie.d7_conservation_min_mois', '6', 'D7 : durée de conservation minimale d''une nouveauté suédoise (mois), si elle est connue')
ON CONFLICT DO NOTHING;

-- ─── Contrat M7 v1 : mêmes colonnes ; deux types de référencement en plus.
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
   AND o.type IN ('mie.reassort', 'mie.demande_exprimee', 'mie.recherche_sans_produit', 'mie.progression', 'mie.saison',
                  'mie.ecart_concurrence', 'mie.nouveaute_suede')
   AND o.status IN ('new', 'queued')
   AND o.signals ? 'cle';
REVOKE ALL ON growth.v_opportunites_appro_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_opportunites_appro_v1 TO service_role;

COMMIT;
