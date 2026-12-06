-- ═══════════════════════════════════════════════════════════════════
-- 302 · Supply · disponibilité, écoulement, scénarios de demande (S01, S02)
-- Contrats : supply_receipts_v1, supply_availability_v1, supply_demand_v1.
--
-- Tables DÉRIVÉES : elles sont recalculées par les tâches Supply. On peut
-- y supprimer des lignes, car ce ne sont pas des données comptables.
-- Les vues de contrat sont en security_invoker : la clé de service seule
-- les lit.
-- ═══════════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF to_regclass('supply.journal_publication') IS NULL THEN
    RAISE EXCEPTION '302_supply_disponibilite : appliquer 301_supply_publication d''abord';
  END IF;
END $$;

-- Les lignes JSON sont parfois rangées en chaîne JSON : même lecture
-- tolérante que growth.lignes_json (102), recopiée pour que Supply ne
-- dépende pas d'une fonction d'un autre moteur.
CREATE OR REPLACE FUNCTION supply.lignes_json(v jsonb) RETURNS jsonb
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
REVOKE ALL ON FUNCTION supply.lignes_json(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION supply.lignes_json(jsonb) TO service_role;

CREATE TABLE IF NOT EXISTS supply.disponibilite (
  boutique_id   text NOT NULL REFERENCES public.boutiques(code),
  product_id    uuid NOT NULL,
  debut         date NOT NULL,
  fin           date NOT NULL,
  etat          text NOT NULL CHECK (etat IN ('available', 'out_of_stock', 'not_listed', 'unknown')),
  jours         integer NOT NULL CHECK (jours > 0),
  ventes        numeric NOT NULL DEFAULT 0 CHECK (ventes >= 0),
  calcule_le    timestamptz NOT NULL DEFAULT now(),
  regle_version text NOT NULL DEFAULT 'v1',
  CHECK (debut <= fin),
  PRIMARY KEY (boutique_id, product_id, debut)
);

CREATE TABLE IF NOT EXISTS supply.ecoulement_lots (
  boutique_id        text NOT NULL REFERENCES public.boutiques(code),
  product_id         uuid NOT NULL,
  lot_ref            text NOT NULL,
  recu_le            date NOT NULL,
  quantite           numeric NOT NULL CHECK (quantite > 0),
  vendu              numeric NOT NULL CHECK (vendu >= 0),
  jalon_25           date, jalon_50 date, jalon_80 date, jalon_100 date,
  exposes_25         integer, exposes_50 integer, exposes_80 integer, exposes_100 integer,
  censure            boolean NOT NULL DEFAULT false,
  taux_borne_basse   numeric,
  calcule_le         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, product_id, lot_ref)
);

CREATE TABLE IF NOT EXISTS supply.scenarios_demande (
  boutique_id     text NOT NULL REFERENCES public.boutiques(code),
  product_id      uuid NOT NULL,
  horizon_j       integer NOT NULL CHECK (horizon_j IN (7, 14, 30, 60, 90)),
  moyenne         numeric NOT NULL CHECK (moyenne >= 0),
  prudent         integer NOT NULL CHECK (prudent >= 0),
  central         integer NOT NULL CHECK (central >= prudent),
  optimiste       integer NOT NULL CHECK (optimiste >= central),
  facteur_saison  numeric NOT NULL CHECK (facteur_saison BETWEEN 0.5 AND 2),
  confiance       text NOT NULL CHECK (confiance IN ('haute', 'moyenne', 'basse')),
  censure         boolean NOT NULL DEFAULT false,
  jours_exposes   integer,
  jours_rupture   integer,
  calcule_le      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, product_id, horizon_j)
);

-- Prévision figée le lundi (prevu), réel posé une fois la semaine écoulée.
CREATE TABLE IF NOT EXISTS supply.erreurs_prevision (
  boutique_id   text NOT NULL REFERENCES public.boutiques(code),
  product_id    uuid NOT NULL,
  horizon_j     integer NOT NULL CHECK (horizon_j = 7),
  semaine       date NOT NULL CHECK (extract(isodow FROM semaine) = 1),
  prevu         numeric NOT NULL CHECK (prevu >= 0),
  reel          numeric CHECK (reel IS NULL OR reel >= 0),
  fige_le       timestamptz NOT NULL DEFAULT now(),
  mesure_le     timestamptz,
  PRIMARY KEY (boutique_id, product_id, horizon_j, semaine)
);

ALTER TABLE supply.disponibilite     ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.ecoulement_lots   ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.scenarios_demande ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.erreurs_prevision ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON supply.disponibilite, supply.ecoulement_lots, supply.scenarios_demande, supply.erreurs_prevision
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON supply.disponibilite, supply.ecoulement_lots, supply.scenarios_demande
  TO service_role;
GRANT SELECT, INSERT, UPDATE ON supply.erreurs_prevision TO service_role;

-- ─── Contrats v1 ─────────────────────────────────────────────────
-- Réceptions retenues : celles qui ont fait entrer du stock (ni brouillon
-- ni annulée, comme REC-0003). Une ligne par ligne de réception.
-- Mêmes règles que lib/reception-utils.ts :
--   quantité = received_qty, sinon qty_received (lignes de ticket) ;
--   coût     = stock_unit_cost (port compris), sinon unit_cost_eur.
-- `unit_cost` seul n'est PAS repris : les anciennes lignes de ticket y
-- portaient des couronnes. Sans coût en euros, le coût reste NULL.
CREATE OR REPLACE VIEW supply.v_receipts_v1 WITH (security_invoker = true) AS
SELECT 'sc'::text                                   AS boutique_id,
       r.id                                         AS reception_id,
       r.number                                     AS reception_ref,
       l.ordinality::int                            AS ligne,
       CASE WHEN l.value->>'product_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN (l.value->>'product_id')::uuid END AS product_id,
       (r.received_at AT TIME ZONE 'Europe/Paris')::date AS recu_le,
       CASE WHEN coalesce(l.value->>'received_qty', l.value->>'qty_received') ~ '^-?[0-9]+(\.[0-9]+)?$'
            THEN coalesce(l.value->>'received_qty', l.value->>'qty_received')::numeric END AS quantite_recue,
       CASE WHEN coalesce(l.value->>'stock_unit_cost', l.value->>'unit_cost_eur') ~ '^[0-9]+(\.[0-9]+)?$'
            THEN coalesce(l.value->>'stock_unit_cost', l.value->>'unit_cost_eur')::numeric END AS cout_unitaire_eur,
       r.supplier_id                                AS fournisseur_id,
       r.purchase_order_id                          AS bon_commande_id,
       1                                            AS version_contrat
FROM public.receptions r
CROSS JOIN LATERAL jsonb_array_elements(supply.lignes_json(r.lines)) WITH ORDINALITY AS l(value, ordinality)
WHERE coalesce(r.status, 'draft') NOT IN ('cancelled', 'draft')
  AND jsonb_typeof(l.value) = 'object';

CREATE OR REPLACE VIEW supply.v_availability_v1 WITH (security_invoker = true) AS
SELECT boutique_id, product_id, 'web'::text AS canal, debut, fin, etat, jours, ventes,
       calcule_le, 1 AS version_contrat
FROM supply.disponibilite;

CREATE OR REPLACE VIEW supply.v_demand_v1 WITH (security_invoker = true) AS
SELECT boutique_id, product_id, horizon_j, moyenne, prudent, central, optimiste, facteur_saison,
       confiance, censure, jours_exposes, jours_rupture, calcule_le, 1 AS version_contrat
FROM supply.scenarios_demande;

REVOKE ALL ON supply.v_receipts_v1, supply.v_availability_v1, supply.v_demand_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON supply.v_receipts_v1, supply.v_availability_v1, supply.v_demand_v1 TO service_role;
