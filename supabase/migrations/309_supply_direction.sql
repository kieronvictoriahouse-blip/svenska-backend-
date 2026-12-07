-- ═══════════════════════════════════════════════════════════════════
-- 309 · Supply · fiscalité datée, direction, contrat avec la MIE
-- (S12, S13, décisions vers la Market Intelligence).
--
-- Plan : 310 (direction) et 311 (contrat MIE) sont réunis ici. Ils
-- restent réservés et inutilisés.
-- ═══════════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF to_regclass('supply.propositions_achat') IS NULL THEN
    RAISE EXCEPTION '309_supply_direction : appliquer 307_supply_achats d''abord';
  END IF;
END $$;

-- S12 : chaque règle fiscale avec sa source officielle et sa date de vérification.
CREATE TABLE IF NOT EXISTS supply.hypotheses_fiscales (
  cle         text NOT NULL CHECK (cle ~ '^[a-z0-9_]{3,48}$'),
  valeur      numeric NOT NULL,
  source      text NOT NULL,
  verifiee_le date NOT NULL,
  valable_du  date NOT NULL,
  valable_au  date,
  a_confirmer boolean NOT NULL DEFAULT false,
  PRIMARY KEY (cle, valable_du)
);

INSERT INTO supply.hypotheses_fiscales (cle, valeur, source, verifiee_le, valable_du, a_confirmer) VALUES
  ('franchise_tva_seuil', 85000, 'impots.gouv.fr, fiche « régimes réservés aux petites entreprises » 2026 ; BOI-TVA-DECLA-40-10-10-20260701 (réformes LF 2025 et LF 2026 non entrées en vigueur)', DATE '2026-12-07', DATE '2026-01-01', false),
  ('franchise_tva_majore', 93500, 'impots.gouv.fr, même fiche 2026 (seuil majoré)', DATE '2026-12-07', DATE '2026-01-01', false),
  ('micro_plafond_ventes', 203100, 'autoentrepreneur.urssaf.fr, « 2026 : modification des seuils » (ventes de marchandises)', DATE '2026-12-07', DATE '2026-01-01', false),
  ('urssaf_ventes', 0.123, 'autoentrepreneur.urssaf.fr, taux 2026 achat-revente (BIC)', DATE '2026-12-07', DATE '2026-01-01', false),
  ('cfp_commercant', 0.001, 'service-public.fr F36232', DATE '2026-12-06', DATE '2026-01-01', false),
  ('aic_seuil', 10000, 'CGI art. 256 bis, acquisitions intracommunautaires', DATE '2026-12-06', DATE '2026-01-01', true),
  ('arbetsgivaravgifter', 0.3142, 'skatteverket.se, arbetsgivaravgifter (taux plein 2026)', DATE '2026-12-07', DATE '2026-01-01', false),
  ('arbetsgivaravgifter_utlandsk', 0.188, 'skatteverket.se, utländsk arbetsgivare utan fast driftställe : 31,42 % − allmän löneavgift 12,62 % en 2026 (19,80 % de 2020 à 2025) ; confirmé par le contre-audit du 7/12', DATE '2026-12-07', DATE '2026-01-01', false),
  ('skatteavdrag_sans_fskatt', 0.30, 'skatteverket.se, skatteavdrag med 30 procent', DATE '2026-12-07', DATE '2026-01-01', false),
  ('milersattning_sek_km', 2.5, 'skatteverket.se, belopp och procent 2026 : 25 kr par mil (voiture personnelle)', DATE '2026-12-07', DATE '2026-01-01', false),
  ('autoliquidation_services_ue', 0.20, 'impots.gouv.fr : en franchise, TVA française autoliquidée sur les services achetés dans l’UE, non déductible', DATE '2026-12-07', DATE '2026-01-01', false)
-- Rejouée sur une base qui a déjà une version antérieure de 309 : une règle revérifiée depuis remplace
-- l'ancienne (contre-audit N6 du 7/12 : 188 700 € et « à confirmer » restaient sinon). Une règle
-- vérifiée plus récemment, par exemple corrigée par le titulaire, n'est jamais écrasée.
ON CONFLICT (cle, valable_du) DO UPDATE
  SET valeur = EXCLUDED.valeur, source = EXCLUDED.source, verifiee_le = EXCLUDED.verifiee_le, a_confirmer = EXCLUDED.a_confirmer
  WHERE supply.hypotheses_fiscales.verifiee_le <= EXCLUDED.verifiee_le;

CREATE TABLE IF NOT EXISTS supply.simulations (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id text NOT NULL REFERENCES public.boutiques(code),
  calcule_le  timestamptz NOT NULL DEFAULT now(),
  entrees     jsonb NOT NULL CHECK (jsonb_typeof(entrees) = 'object'),
  resultats   jsonb NOT NULL CHECK (jsonb_typeof(resultats) = 'array')
);

-- S13 : bloc du rapport du matin (agrégats seulement) et questions posées.
CREATE TABLE IF NOT EXISTS supply.rapports (
  boutique_id text NOT NULL REFERENCES public.boutiques(code),
  jour        date NOT NULL,
  bloc        jsonb NOT NULL CHECK (jsonb_typeof(bloc) = 'object'),
  calcule_le  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, jour)
);

CREATE TABLE IF NOT EXISTS supply.questions (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id text NOT NULL REFERENCES public.boutiques(code),
  pose_le     timestamptz NOT NULL DEFAULT now(),
  intention   text NOT NULL,
  faits_cites bigint[] NOT NULL DEFAULT '{}',
  manquants   text[] NOT NULL DEFAULT '{}',
  ia          boolean NOT NULL DEFAULT false,
  cout_usd    numeric NOT NULL DEFAULT 0 CHECK (cout_usd >= 0)
);

-- Contrat MIE → Supply (retour) : décisions sur les opportunités de growth.v_opportunites_appro_v1.
CREATE TABLE IF NOT EXISTS supply.decisions_opportunites (
  boutique_id     text NOT NULL REFERENCES public.boutiques(code),
  opportunite_id  uuid NOT NULL,
  version_contrat integer NOT NULL DEFAULT 1,
  decision        text NOT NULL CHECK (decision IN ('a_etudier', 'retenue', 'ecartee', 'commandee', 'recue')),
  motif_code      text CHECK (motif_code IS NULL OR motif_code IN ('marge', 'tresorerie', 'fournisseur_indisponible',
                    'dluo', 'transport', 'demande_insuffisante', 'autre')),
  decide_par      text NOT NULL CHECK (decide_par IN ('titulaire', 'moteur')),
  decide_le       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, opportunite_id)
);

ALTER TABLE supply.hypotheses_fiscales    ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.simulations            ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.rapports               ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.questions              ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.decisions_opportunites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON supply.hypotheses_fiscales, supply.simulations, supply.rapports, supply.questions,
  supply.decisions_opportunites FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON supply.hypotheses_fiscales, supply.simulations, supply.rapports, supply.questions,
  supply.decisions_opportunites TO service_role;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA supply TO service_role;

CREATE OR REPLACE VIEW supply.v_bloc_matin_v1 WITH (security_invoker = true) AS
SELECT boutique_id, jour, bloc, calcule_le, 1 AS version_contrat FROM supply.rapports;

CREATE OR REPLACE VIEW supply.v_decisions_opportunites_v1 WITH (security_invoker = true) AS
SELECT boutique_id, opportunite_id, version_contrat, decision, motif_code, decide_par, decide_le
FROM supply.decisions_opportunites;

REVOKE ALL ON supply.v_bloc_matin_v1, supply.v_decisions_opportunites_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON supply.v_bloc_matin_v1, supply.v_decisions_opportunites_v1 TO service_role;
