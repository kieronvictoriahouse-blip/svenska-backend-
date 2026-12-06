-- ═══════════════════════════════════════════════════════════════
-- Migration 102 — Growth Machine : Product Intelligence (G02, moteur PIE)
--
-- Vues de lecture des commandes payées, résultats du moteur (prévisions,
-- ventes perdues, scores, listes de tournée, associations) et lots avec
-- date de durabilité. PIE n'écrit QUE dans le schéma growth : aucune
-- commande fournisseur, aucune table publique modifiée (risque R0).
--
-- Comme 100 : RLS activée sans politique, aucun droit pour anon ni
-- authenticated, la clé de service seule lit et écrit.
--
-- Aucun chiffre commercial : le budget de tournée vaut null (« sans
-- contrainte »), les autres réglages sont techniques ou neutres.
--
-- Ré-exécutable (IF NOT EXISTS, CREATE OR REPLACE, ON CONFLICT DO NOTHING).
-- Retour arrière : supabase/rollback/102_growth_pie_down.sql.
-- ═══════════════════════════════════════════════════════════════

-- ─── Lecture prudente du JSONB des lignes ─────────────────────────
-- Les anciennes commandes rangent parfois leurs lignes comme une chaîne
-- JSON dans la colonne jsonb. Une chaîne illisible donne un tableau vide
-- au lieu de faire échouer toute la vue.
CREATE OR REPLACE FUNCTION growth.lignes_json(v jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE r jsonb;
BEGIN
  IF v IS NULL THEN RETURN '[]'::jsonb; END IF;
  IF jsonb_typeof(v) = 'array' THEN RETURN v; END IF;
  IF jsonb_typeof(v) = 'string' THEN
    BEGIN
      r := (v #>> '{}')::jsonb;
    EXCEPTION WHEN others THEN
      RETURN '[]'::jsonb;
    END;
    IF jsonb_typeof(r) = 'array' THEN RETURN r; END IF;
  END IF;
  RETURN '[]'::jsonb;
END $$;

-- ─── Commandes payées (vue provisoire du contrat C05) ────────────
-- Même filtre que lib/velocity.ts : hors test, hors exclusions, statuts
-- qui ont réellement vendu (ni annulée, ni en attente, ni abandonnée).
-- `canal` sépare la caisse (préfixe « [CAISSE] » des notes, ou client
-- « Vente au marché ») du web. Le client n'apparaît que sous forme
-- d'empreinte (md5 de l'e-mail normalisé) : de quoi compter les
-- réachats, sans adresse lisible. À remplacer par la vue canonique du
-- Conversion Engine (C05) dès qu'elle existe.
CREATE OR REPLACE VIEW growth.v_paid_orders WITH (security_invoker = true) AS
SELECT o.id,
       o.boutique_id,
       o.order_number,
       o.created_at,
       (o.created_at AT TIME ZONE 'Europe/Paris')::date AS jour,
       o.status,
       growth.lignes_json(o.lines) AS lines,
       o.subtotal,
       o.discount,
       o.shipping,
       o.total,
       o.currency,
       CASE WHEN coalesce(o.notes, '') LIKE '[CAISSE]%' OR o.customer_name = 'Vente au marché'
            THEN 'caisse' ELSE 'web' END AS canal,
       CASE WHEN nullif(trim(coalesce(o.customer_email, '')), '') IS NULL THEN NULL
            ELSE md5(lower(trim(o.customer_email))) END AS client_hash
  FROM public.orders o
 WHERE NOT o.is_test
   AND NOT o.exclude_from_stats
   AND o.status NOT IN ('cancelled', 'pending', 'abandoned');

-- ─── Lignes des commandes payées ─────────────────────────────────
-- Une ligne par article TEL QUE VENDU : une box reste une box. Le
-- développement des box en sachets (stock, vitesse de vente) se fait
-- dans le code avec developper() de lib/lots.ts, exactement comme
-- velocity.ts, pour qu'une seule règle existe.
CREATE OR REPLACE VIEW growth.v_order_lines WITH (security_invoker = true) AS
SELECT po.id AS order_id,
       po.boutique_id,
       po.created_at,
       po.jour,
       po.canal,
       po.client_hash,
       l.ordinality::int AS line_no,
       nullif(l.value ->> 'product_id', '') AS product_id,
       CASE WHEN (l.value ->> 'qty') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (l.value ->> 'qty')::numeric ELSE 0 END AS qty,
       CASE WHEN (l.value ->> 'price') ~ '^-?[0-9]+(\.[0-9]+)?$' THEN (l.value ->> 'price')::numeric ELSE NULL END AS unit_price,
       l.value ->> 'name' AS name
  FROM growth.v_paid_orders po
 CROSS JOIN LATERAL jsonb_array_elements(po.lines) WITH ORDINALITY AS l(value, ordinality)
 WHERE jsonb_typeof(l.value) = 'object';

-- ─── Lots avec date de durabilité minimale (DLUO / DDM) ──────────
-- Aucune colonne de date limite n'existe ailleurs. Un lot ne se
-- décrémente pas à la vente : le moteur suppose un écoulement « premier
-- périmé, premier sorti » à partir du stock physique.
CREATE TABLE IF NOT EXISTS growth.stock_lots (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id  text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  product_id   uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  quantity     integer NOT NULL CHECK (quantity > 0),
  best_before  date NOT NULL,
  reception_id uuid REFERENCES public.receptions(id) ON DELETE SET NULL,
  source       text NOT NULL DEFAULT 'admin' CHECK (source ~ '^[a-z0-9_.:-]{1,40}$'),
  note         text,
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stock_lots_produit ON growth.stock_lots (boutique_id, product_id, best_before);

-- ─── Prévisions de demande ───────────────────────────────────────
CREATE TABLE IF NOT EXISTS growth.demand_forecasts (
  boutique_id        text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  computed_on        date NOT NULL,
  product_id         uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  methode            text NOT NULL CHECK (methode IN ('sba', 'ses', 'moyenne', 'aucune')),
  classe             text NOT NULL CHECK (classe IN ('regulier', 'erratique', 'intermittent', 'sporadique', 'insuffisant', 'sans_demande')),
  adi                numeric(10,3),
  cv2                numeric(10,3),
  semaines           integer NOT NULL DEFAULT 0,
  hebdo              numeric(12,4) NOT NULL DEFAULT 0,
  taux_jour          numeric(12,5) NOT NULL DEFAULT 0,
  horizon_jours      integer NOT NULL,
  facteur_saison     numeric(6,3) NOT NULL DEFAULT 1,
  moyenne_horizon    numeric(12,3) NOT NULL DEFAULT 0,
  p90_horizon        integer NOT NULL DEFAULT 0,
  loi                text NOT NULL CHECK (loi IN ('poisson', 'binomiale_negative')),
  vmr                numeric(10,3) NOT NULL DEFAULT 1,
  confiance          numeric(4,3) NOT NULL DEFAULT 0 CHECK (confiance BETWEEN 0 AND 1),
  disponible         integer NOT NULL DEFAULT 0,
  en_route           integer NOT NULL DEFAULT 0,
  couverture_jours   numeric(10,1),
  delai_jours        integer,
  rotation_90j       numeric(10,2),
  jours_depuis_vente integer,
  quantite_conseillee integer NOT NULL DEFAULT 0,
  details            jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, computed_on, product_id)
);

-- ─── Ventes perdues par épisode de rupture ───────────────────────
-- unités = taux de demande avant la rupture × jours valorisés × (1 − substitution),
-- jours valorisés = jours de rupture plafonnés à la durée de mesure du taux.
-- Jamais le chiffre d'affaires historique d'un produit masqué.
CREATE TABLE IF NOT EXISTS growth.lost_sales (
  boutique_id       text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  computed_on       date NOT NULL,
  product_id        uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  episode_debut     date NOT NULL,
  episode_fin       date,
  en_cours          boolean NOT NULL DEFAULT false,
  jours             integer NOT NULL CHECK (jours > 0),
  jours_valorises   integer NOT NULL CHECK (jours_valorises > 0 AND jours_valorises <= jours),
  taux_jour         numeric(12,5) NOT NULL,
  source_taux       text NOT NULL CHECK (source_taux IN ('avant_rupture', 'historique', 'velocite')),
  taux_substitution numeric(4,3) NOT NULL,
  unites            numeric(12,2) NOT NULL,
  ca_perdu_eur      numeric(12,2) NOT NULL,
  marge_perdue_eur  numeric(12,2),
  cout_manquant     boolean NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, computed_on, product_id, episode_debut)
);

-- ─── Score d'opportunité produit (9 composantes) ─────────────────
CREATE TABLE IF NOT EXISTS growth.product_scores (
  boutique_id      text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  computed_on      date NOT NULL,
  product_id       uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  score            numeric(6,4) NOT NULL CHECK (score BETWEEN 0 AND 1),
  data_quality     numeric(4,3) NOT NULL CHECK (data_quality BETWEEN 0 AND 1),
  demande          numeric(4,3),
  marge            numeric(4,3),
  stock            numeric(4,3),
  conversion       numeric(4,3),
  seo              numeric(4,3),
  reachat          numeric(4,3),
  saisonnalite     numeric(4,3),
  logistique       numeric(4,3),
  cout_acquisition numeric(4,3),
  stockout_loss_eur_week numeric(12,2) NOT NULL DEFAULT 0,
  recommendation   text NOT NULL CHECK (recommendation IN ('réassort', 'pousser', 'surveiller', 'retirer', 'créer_pack')),
  explanation      jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, computed_on, product_id)
);

-- ─── Listes de tournée (recommandations, jamais une commande) ────
CREATE TABLE IF NOT EXISTS growth.restock_lists (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id        text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  computed_on        date NOT NULL,
  origine            text NOT NULL DEFAULT 'auto' CHECK (origine IN ('auto', 'manuel')),
  trip_budget_eur    numeric(12,2) CHECK (trip_budget_eur IS NULL OR trip_budget_eur >= 0),
  fournisseur_id     uuid,
  total_eur          numeric(12,2) NOT NULL DEFAULT 0,
  marge_attendue_eur numeric(12,2) NOT NULL DEFAULT 0,
  nb_lignes          integer NOT NULL DEFAULT 0,
  lines              jsonb NOT NULL DEFAULT '[]'::jsonb,
  exclus             jsonb NOT NULL DEFAULT '[]'::jsonb,
  parametres         jsonb NOT NULL DEFAULT '{}'::jsonb,
  status             text NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon', 'exportée', 'achetée')),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS restock_lists_recentes ON growth.restock_lists (boutique_id, computed_on DESC, created_at DESC);

-- ─── Produits achetés ensemble (candidats pour le Conversion Engine) ─
CREATE TABLE IF NOT EXISTS growth.product_affinities (
  boutique_id   text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  computed_on   date NOT NULL,
  product_a     uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  product_b     uuid NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  n_ab          integer NOT NULL CHECK (n_ab > 0),
  n_a           integer NOT NULL,
  n_b           integer NOT NULL,
  commandes     integer NOT NULL,
  support       numeric(8,5) NOT NULL,
  confidence_ab numeric(6,4) NOT NULL,
  confidence_ba numeric(6,4) NOT NULL,
  lift          numeric(10,4) NOT NULL,
  window_days   integer NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, computed_on, product_a, product_b),
  CHECK (product_a < product_b)
);

-- ─── Sécurité : même régime que 100 ──────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'growth' LOOP
    EXECUTE format('ALTER TABLE growth.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON growth.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON growth.%I TO service_role', t);
  END LOOP;
END $$;
REVOKE ALL ON growth.v_paid_orders, growth.v_order_lines FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_paid_orders, growth.v_order_lines TO service_role;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA growth FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA growth TO service_role;

-- ─── Tâches de l'orchestrateur (aucune source Google requise) ────
INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority) VALUES
  ('sc', 'pie.previsions', 'PIE', 'daily', 300),
  ('sc', 'pie.scores', 'PIE', 'daily', 310),
  ('sc', 'pie.reassort', 'PIE', 'daily', 320),
  ('sc', 'pie.affinites', 'PIE', 'weekly:1', 330)
ON CONFLICT DO NOTHING;

-- ─── Réglages neutres (modifiables dans le back-office) ──────────
INSERT INTO growth.settings (boutique_id, key, value, comment) VALUES
  ('sc', 'pie.budget_tournee_eur', 'null', 'Budget d''une tournée d''achats en € ; null = sans contrainte'),
  ('sc', 'pie.substitution', '0.3', 'Hypothèse : part de la demande perdue reportée sur un autre produit pendant une rupture'),
  ('sc', 'pie.niveau_service', '0.9', 'Probabilité de ne pas manquer avant la tournée suivante (stock de sécurité)'),
  ('sc', 'pie.periode_revue_jours', '30', 'Jours jusqu''à la tournée suivante (période de revue)'),
  ('sc', 'pie.delai_defaut_jours', '7', 'Délai d''un fournisseur sans délai renseigné (même repli que l''écran d''achat)'),
  ('sc', 'pie.prevision.alpha', '0.1', 'Constante de lissage de Croston/SBA et du lissage simple'),
  ('sc', 'pie.prevision.semaines', '26', 'Semaines d''historique pour la prévision'),
  ('sc', 'pie.peremption.marge_jours', '14', 'Marge de sécurité avant la date de durabilité'),
  ('sc', 'pie.reassort.besoin_min_unites', '0.5', 'Besoin en dessous duquel aucun achat n''est proposé'),
  ('sc', 'pie.pertes.fenetre_jours', '90', 'Fenêtre de calcul des ventes perdues'),
  ('sc', 'pie.pertes.jours_dispo_min', '14', 'Jours en stock minimum pour mesurer un taux de demande'),
  ('sc', 'pie.tva_vente_taux', '0', 'TVA collectée sur les ventes (franchise en base : 0, prix HT = TTC)'),
  ('sc', 'pie.saisons', '[{"code":"jul","debut":"11-20","fin":"12-24","facteur":1.15,"tags":[]},{"code":"lucia","debut":"12-06","fin":"12-13","facteur":1,"tags":[]},{"code":"semla","debut":"01-07","fin":{"paques":-47},"facteur":1,"tags":[]},{"code":"pask","debut":{"paques":-14},"fin":{"paques":1},"facteur":1,"tags":[]},{"code":"midsommar","debut":"06-12","fin":"06-26","facteur":1,"tags":[]},{"code":"kanelbullens_dag","debut":"09-27","fin":"10-04","facteur":1,"tags":[]}]', 'Fenêtres saisonnières et facteurs de demande (1 = neutre) ; tags vides = tous les produits'),
  ('sc', 'pie.score.poids', '{"demande":0.25,"marge":0.15,"stock":0.10,"conversion":0.10,"seo":0.10,"reachat":0.10,"saisonnalite":0.10,"logistique":0.05,"cout_acquisition":0.05}', 'Poids des 9 composantes du score produit'),
  ('sc', 'pie.score.couverture_ok_jours', '21', 'Couverture à partir de laquelle la composante stock vaut 1'),
  ('sc', 'pie.score.poids_impression', '0.005', 'Poids d''une impression Google face à une unité vendue (composante demande)'),
  ('sc', 'pie.affinites.min_commandes', '2', 'Commandes communes minimales pour retenir une paire'),
  ('sc', 'pie.affinites.fenetre_jours', '365', 'Fenêtre des commandes analysées pour les associations'),
  ('sc', 'pie.opportunites.max', '3', 'Opportunités de rupture proposées par jour, au plus')
ON CONFLICT DO NOTHING;
