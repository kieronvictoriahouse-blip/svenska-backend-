-- ═══════════════════════════════════════════════════════════════════
-- 300 · Supply Chain & Financial Engine · socle (S00)
--
-- Schéma privé « supply ». Seule la clé de service y accède : aucun droit
-- pour anon ni authenticated, RLS activé sans politique (même règle que
-- le schéma growth, migration 100).
--
-- Le moteur lit public.* et growth.*. Il n'écrit que dans supply.*.
-- Aucune donnée comptable n'est jamais supprimée : pas de DELETE sur les
-- faits ni sur les anomalies. Une anomalie qui disparaît passe à l'état
-- « disparue ».
--
-- Rejouable : IF NOT EXISTS et ON CONFLICT DO NOTHING partout.
-- Retour arrière : supabase/rollback/300_supply_socle_down.sql.
-- ═══════════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF to_regclass('public.boutiques') IS NULL THEN
    RAISE EXCEPTION '300_supply_socle : public.boutiques manquante (migrations antérieures non appliquées)';
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS supply;
REVOKE ALL ON SCHEMA supply FROM PUBLIC;
REVOKE ALL ON SCHEMA supply FROM anon, authenticated;
GRANT USAGE ON SCHEMA supply TO service_role;

-- ─── Paramètres : niveaux d'autonomie, budgets, seuils ─────────────
CREATE TABLE IF NOT EXISTS supply.parametres (
  boutique_id text NOT NULL REFERENCES public.boutiques(code),
  cle         text NOT NULL CHECK (cle ~ '^[a-z0-9_.]{2,64}$'),
  valeur      jsonb NOT NULL,
  modifie_le  timestamptz NOT NULL DEFAULT now(),
  modifie_par text,
  PRIMARY KEY (boutique_id, cle)
);

-- ─── Registre des sources ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS supply.sources (
  boutique_id      text NOT NULL REFERENCES public.boutiques(code),
  code             text NOT NULL CHECK (code ~ '^[a-z0-9_]{2,40}$'),
  systeme          text NOT NULL,
  etat             text NOT NULL DEFAULT 'non_configuree'
                   CHECK (etat IN ('active', 'non_configuree', 'en_erreur', 'desactivee')),
  fiabilite_defaut text NOT NULL CHECK (fiabilite_defaut IN ('A', 'B', 'C', 'D')),
  derniere_lecture timestamptz,
  derniere_erreur  text,
  note             text,
  PRIMARY KEY (boutique_id, code)
);

-- ─── Faits financiers (S00) : un chiffre, sa source, sa fiabilité ──
CREATE TABLE IF NOT EXISTS supply.faits (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id      text NOT NULL REFERENCES public.boutiques(code),
  domaine          text NOT NULL CHECK (domaine IN ('ventes', 'encaissements', 'achats', 'stock', 'charges',
                     'tresorerie', 'cotisations', 'fiscal', 'transport', 'rentabilite')),
  cle              text NOT NULL CHECK (length(cle) BETWEEN 3 AND 200),
  periode_debut    date,
  periode_fin      date,
  montant_minor    bigint,
  devise           text NOT NULL DEFAULT 'EUR' CHECK (devise ~ '^[A-Z]{3}$'),
  quantite         numeric,
  statut           text NOT NULL CHECK (statut IN ('reel', 'estime', 'manquant')),
  fiabilite        text NOT NULL CHECK (fiabilite IN ('A', 'B', 'C', 'D', 'M')),
  source           text NOT NULL CHECK (length(source) BETWEEN 2 AND 80),
  source_ref       text,
  justificatif_ref text,
  regle_version    text NOT NULL CHECK (regle_version ~ '^[a-z0-9_.-]{1,40}$'),
  detail           jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object'),
  maj_le           timestamptz NOT NULL DEFAULT now(),
  -- Un manquant n'a pas de valeur ; une valeur n'est jamais « manquante ».
  CHECK ((statut = 'manquant') = (fiabilite = 'M')),
  CHECK (statut <> 'manquant' OR (montant_minor IS NULL AND quantite IS NULL)),
  CHECK (statut = 'manquant' OR montant_minor IS NOT NULL OR quantite IS NOT NULL),
  CHECK (periode_debut IS NULL OR periode_fin IS NULL OR periode_debut <= periode_fin),
  UNIQUE (boutique_id, cle, regle_version)
);
CREATE INDEX IF NOT EXISTS faits_domaine ON supply.faits (boutique_id, domaine, periode_debut);

-- ─── Anomalies (S00, S10) : idempotentes par clé ──────────────────
CREATE TABLE IF NOT EXISTS supply.anomalies (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id   text NOT NULL REFERENCES public.boutiques(code),
  cle           text NOT NULL CHECK (length(cle) BETWEEN 3 AND 200),
  type          text NOT NULL CHECK (type ~ '^[a-z_]{3,48}$'),
  gravite       text NOT NULL CHECK (gravite IN ('haute', 'moyenne', 'basse', 'info')),
  objet         text NOT NULL CHECK (length(objet) BETWEEN 3 AND 300),
  montant_minor bigint,
  devise        text CHECK (devise IS NULL OR devise ~ '^[A-Z]{3}$'),
  -- Preuves : références et montants uniquement, jamais de donnée personnelle.
  preuve        jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(preuve) = 'object'),
  etat          text NOT NULL DEFAULT 'ouverte'
                CHECK (etat IN ('ouverte', 'expliquee', 'corrigee_titulaire', 'ignoree', 'disparue')),
  explication   text,
  vue_premiere  timestamptz NOT NULL DEFAULT now(),
  vue_derniere  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (boutique_id, cle)
);
CREATE INDEX IF NOT EXISTS anomalies_ouvertes ON supply.anomalies (boutique_id, etat, gravite);

ALTER TABLE supply.parametres ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.sources    ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.faits      ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.anomalies  ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON ALL TABLES IN SCHEMA supply FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON supply.parametres, supply.sources, supply.faits, supply.anomalies TO service_role;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA supply TO service_role;

-- ─── Valeurs initiales (boutique « sc ») ──────────────────────────
-- Tous les modules démarrent au niveau N0 (observer). Enveloppe IA :
-- 2 $ par mois au plus, validée par le titulaire le 6/12/2026 (D11).
INSERT INTO supply.parametres (boutique_id, cle, valeur, modifie_par)
SELECT b.code, p.cle, p.valeur, 'migration:300'
FROM public.boutiques b
CROSS JOIN (VALUES
  ('autonomie.defaut',         '"N0"'::jsonb),
  ('achats.repartition',       '{"reassort": 0.65, "croissance": 0.25, "tests": 0.10}'::jsonb),
  ('ia.plafond_usd_mois',      '2'::jsonb),
  ('change.sek_par_eur_estime','10.80'::jsonb),
  ('cotisations.taux',         '{"urssaf": 0.123, "cfp": 0.001, "source": "service-public.fr F36232", "verifie_le": "2026-12-06"}'::jsonb)
) AS p(cle, valeur)
WHERE b.code = 'sc'
ON CONFLICT (boutique_id, cle) DO NOTHING;

INSERT INTO supply.sources (boutique_id, code, systeme, etat, fiabilite_defaut, note)
SELECT b.code, s.code, s.systeme, s.etat, s.fiabilite, s.note
FROM public.boutiques b
CROSS JOIN (VALUES
  ('supabase', 'Supabase public.*', 'active',          'A', 'commandes, stock, réceptions, tickets'),
  ('stripe',   'Stripe (lecture)',  'active',          'A', 'encaissements, frais, versements'),
  ('odoo',     'Odoo (lecture)',    'non_configuree',  'B', 'API externe absente du forfait gratuit : agrégats par tâche planifiée'),
  ('banque',   'Revolut Business',  'non_configuree',  'A', 'décision D6 du titulaire'),
  ('urssaf',   'Échéancier URSSAF', 'non_configuree',  'B', 'saisie manuelle de l''échéancier')
) AS s(code, systeme, etat, fiabilite, note)
WHERE b.code = 'sc'
ON CONFLICT (boutique_id, code) DO NOTHING;
