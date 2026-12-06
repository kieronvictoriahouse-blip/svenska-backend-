-- ═══════════════════════════════════════════════════════════════
-- Migration 100 — Growth Machine : socle (G00)
--
-- Schéma privé « growth » : réglages, moteurs, arrêts, politiques,
-- budgets, tâches, file d'actions et journal en ajout seul.
--
-- Rien n'est exposé au public : aucun droit pour anon/authenticated,
-- RLS activée sans aucune politique. Seule la clé de service lit et
-- écrit. Pour que le serveur y accède par l'API, ajouter « growth »
-- aux schémas exposés de l'API Supabase (les droits ci-dessous
-- empêchent toute lecture avec la clé publique).
--
-- Aucun objectif commercial, seuil de marge ou budget réel n'est
-- écrit ici (dépôt public) : ils se règlent dans le back-office.
-- Tous les moteurs démarrent au niveau 1, en simulation. Tout budget
-- vaut 0 €. Aucune politique n'est active.
--
-- Ré-exécutable (IF NOT EXISTS, ON CONFLICT DO NOTHING).
-- Retour arrière : supabase/rollback/100_growth_socle_down.sql (supprime le schéma
-- growth uniquement, aucune table publique n'est touchée).
-- ═══════════════════════════════════════════════════════════════

CREATE SCHEMA IF NOT EXISTS growth;

REVOKE ALL ON SCHEMA growth FROM PUBLIC;
REVOKE ALL ON SCHEMA growth FROM anon, authenticated;
GRANT USAGE ON SCHEMA growth TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA growth REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA growth REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA growth GRANT ALL ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA growth GRANT USAGE, SELECT ON SEQUENCES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA growth GRANT EXECUTE ON FUNCTIONS TO service_role;

-- ─── Réglages versionnés ──────────────────────────────────────────
-- Une modification crée une nouvelle version ; la valeur courante est
-- la version la plus haute par clé et par boutique.
CREATE TABLE IF NOT EXISTS growth.settings (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  key         text NOT NULL CHECK (key ~ '^[a-z0-9_.]+$'),
  value       jsonb NOT NULL,
  version     integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  valid_from  timestamptz NOT NULL DEFAULT now(),
  updated_by  text NOT NULL DEFAULT 'migration',
  comment     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (boutique_id, key, version)
);

-- ─── Moteurs ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS growth.engines (
  boutique_id   text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  code          text NOT NULL CHECK (code ~ '^[A-Z]{3}$'),
  label         text NOT NULL,
  level         smallint NOT NULL DEFAULT 1 CHECK (level BETWEEN 1 AND 4),
  max_level     smallint NOT NULL DEFAULT 2 CHECK (max_level BETWEEN 1 AND 4),
  enabled       boolean NOT NULL DEFAULT true,
  simulation    boolean NOT NULL DEFAULT true,
  paused_reason text,
  updated_by    text NOT NULL DEFAULT 'migration',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, code),
  CHECK (level <= max_level)
);

-- ─── Arrêts manuels ───────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS growth.kill_switches (
  boutique_id  text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  scope        text NOT NULL CHECK (scope = 'global' OR scope ~ '^engine:[A-Z]{3}$' OR scope ~ '^action_type:[a-z0-9_.]+$'),
  active       boolean NOT NULL DEFAULT false,
  reason       text,
  activated_by text,
  activated_at timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, scope),
  CHECK (NOT active OR (reason IS NOT NULL AND length(trim(reason)) > 0))
);

-- ─── Disjoncteurs automatiques (armés en G00, déclenchés à partir de G11)
CREATE TABLE IF NOT EXISTS growth.breakers (
  boutique_id  text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  code         text NOT NULL CHECK (code ~ '^[a-z0-9_.]+$'),
  scope        text NOT NULL,
  state        text NOT NULL DEFAULT 'armé' CHECK (state IN ('armé', 'déclenché')),
  triggered_at timestamptz,
  reason       text,
  reset_by     text,
  reset_at     timestamptz,
  PRIMARY KEY (boutique_id, code)
);

-- ─── Budgets (0 € par défaut, aucune hausse automatique) ─────────
CREATE TABLE IF NOT EXISTS growth.budgets (
  id            text NOT NULL CHECK (id ~ '^[a-z0-9_.]+$'),
  boutique_id   text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  engine        text CHECK (engine IS NULL OR engine ~ '^[A-Z]{3}$'),
  label         text NOT NULL,
  period        text NOT NULL DEFAULT 'month' CHECK (period IN ('month', 'campaign')),
  cap_eur       numeric(12,2) NOT NULL DEFAULT 0 CHECK (cap_eur >= 0),
  consumed_eur  numeric(12,2) NOT NULL DEFAULT 0 CHECK (consumed_eur >= 0),
  committed_eur numeric(12,2) NOT NULL DEFAULT 0 CHECK (committed_eur >= 0),
  starts_on     date,
  ends_on       date,
  approved_by   text,
  approved_at   timestamptz,
  hard_stop     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, id),
  CHECK (cap_eur = 0 OR approved_by IS NOT NULL)
);

-- ─── Politiques préalablement approuvées ─────────────────────────
CREATE TABLE IF NOT EXISTS growth.policies (
  id             text NOT NULL CHECK (id ~ '^P[0-9]{2}$'),
  boutique_id    text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  code           text NOT NULL,
  engine         text NOT NULL CHECK (engine ~ '^[A-Z]{3}$'),
  action_type    text NOT NULL CHECK (action_type ~ '^[a-z0-9_.]+$'),
  level_required smallint NOT NULL DEFAULT 3 CHECK (level_required BETWEEN 3 AND 4),
  constraints    jsonb NOT NULL DEFAULT '{}'::jsonb,
  budget_id      text,
  max_per_day    integer CHECK (max_per_day IS NULL OR max_per_day >= 0),
  max_per_week   integer CHECK (max_per_week IS NULL OR max_per_week >= 0),
  valid_from     timestamptz,
  valid_until    timestamptz,
  approved_by    text,
  approved_at    timestamptz,
  version        integer NOT NULL DEFAULT 1,
  active         boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, id),
  -- Une politique active doit avoir été approuvée et porter une échéance.
  CHECK (NOT active OR (approved_by IS NOT NULL AND approved_at IS NOT NULL AND valid_until IS NOT NULL))
);

-- ─── Tâches planifiées (lues par l'orchestrateur) ────────────────
CREATE TABLE IF NOT EXISTS growth.jobs (
  boutique_id      text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  code             text NOT NULL CHECK (code ~ '^[a-z0-9_.]+$'),
  engine           text NOT NULL CHECK (engine ~ '^[A-Z]{3}$'),
  cadence          text NOT NULL DEFAULT 'daily' CHECK (cadence ~ '^(daily|weekly:[1-7]|monthly:([1-9]|1[0-9]|2[0-8]))$'),
  priority         integer NOT NULL DEFAULT 100,
  enabled          boolean NOT NULL DEFAULT true,
  requires_sources text[] NOT NULL DEFAULT '{}',
  last_run_at      timestamptz,
  last_status      text CHECK (last_status IS NULL OR last_status IN ('ok', 'partiel', 'ignoré', 'erreur')),
  last_message     text,
  last_duration_ms integer,
  lock_until       timestamptz,
  cursor           jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, code)
);

-- ─── État des sources ────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS growth.source_status (
  boutique_id     text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  source          text NOT NULL CHECK (source ~ '^[a-z0-9_]+$'),
  configured      boolean NOT NULL DEFAULT false,
  last_success_at timestamptz,
  last_error      text,
  last_error_at   timestamptz,
  freshness_days  integer NOT NULL DEFAULT 3 CHECK (freshness_days >= 1),
  coverage        jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, source)
);

-- ─── Opportunités ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS growth.opportunities (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id    text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  engine         text NOT NULL CHECK (engine ~ '^[A-Z]{3}$'),
  type           text NOT NULL CHECK (type ~ '^[a-z0-9_.]+$'),
  subject_type   text NOT NULL CHECK (subject_type IN ('product', 'page', 'query', 'segment', 'partner', 'campaign', 'event', 'site')),
  subject_ref    text,
  dedupe_key     text NOT NULL,
  title          text NOT NULL,
  signals        jsonb NOT NULL DEFAULT '{}'::jsonb,
  value_90d_eur  numeric(12,2) NOT NULL DEFAULT 0,
  cost_eur       numeric(12,2) NOT NULL DEFAULT 0 CHECK (cost_eur >= 0),
  confidence     numeric(4,3) NOT NULL DEFAULT 0.5 CHECK (confidence BETWEEN 0 AND 1),
  data_quality   numeric(4,3) NOT NULL DEFAULT 0.5 CHECK (data_quality BETWEEN 0 AND 1),
  risk           text NOT NULL DEFAULT 'R1' CHECK (risk IN ('R0', 'R1', 'R2', 'R3')),
  priority_score numeric(14,4) NOT NULL DEFAULT 0,
  status         text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'queued', 'dismissed', 'expired', 'converted')),
  detected_at    timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz
);
-- Une seule opportunité ouverte par clé de déduplication.
CREATE UNIQUE INDEX IF NOT EXISTS opportunities_dedupe_ouverte
  ON growth.opportunities (boutique_id, dedupe_key) WHERE status IN ('new', 'queued');
CREATE INDEX IF NOT EXISTS opportunities_priorite
  ON growth.opportunities (boutique_id, status, priority_score DESC);

-- ─── Actions : le registre demandé pour chaque action ────────────
CREATE TABLE IF NOT EXISTS growth.actions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id         text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  opportunity_id      uuid REFERENCES growth.opportunities(id),
  engine              text NOT NULL CHECK (engine ~ '^[A-Z]{3}$'),
  action_type         text NOT NULL CHECK (action_type ~ '^[a-z0-9_.]+$'),
  target_ref          text,
  title               text NOT NULL,
  rationale           text NOT NULL,
  objective           text NOT NULL,
  kpi                 text,
  baseline_value      numeric,
  expected_effect     numeric,
  min_effect          numeric,
  measure_window_days integer CHECK (measure_window_days IS NULL OR measure_window_days > 0),
  measure_method      text CHECK (measure_method IS NULL OR measure_method IN ('A', 'B', 'C', 'D')),
  control_ref         text,
  estimated_cost_eur  numeric(12,2) NOT NULL DEFAULT 0 CHECK (estimated_cost_eur >= 0),
  budget_id           text,
  risk                text NOT NULL CHECK (risk IN ('R0', 'R1', 'R2', 'R3')),
  confidence          numeric(4,3) NOT NULL DEFAULT 0.5 CHECK (confidence BETWEEN 0 AND 1),
  reversible          boolean NOT NULL,
  requires_sources    text[] NOT NULL DEFAULT '{}',
  expected_result     text,
  payload             jsonb NOT NULL DEFAULT '{}'::jsonb,
  previous_state      jsonb,
  rollback            jsonb,
  status              text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'approved', 'scheduled', 'executing', 'done', 'measuring', 'closed', 'rejected', 'failed', 'rolled_back', 'expired')),
  policy_id           text,
  proposed_by         text NOT NULL DEFAULT 'system',
  approved_by         text,
  approved_at         timestamptz,
  scheduled_for       timestamptz,
  executed_at         timestamptz,
  result_value        numeric,
  result_ci           jsonb,
  actual_result       text,
  contribution_eur    numeric(12,2),
  contribution_status text CHECK (contribution_status IS NULL OR contribution_status IN ('réelle', 'estimée', 'manquante')),
  decision            text CHECK (decision IS NULL OR decision IN ('continuer', 'modifier', 'arrêter', 'annuler')),
  decided_at          timestamptz,
  decided_by          text,
  simulated           boolean NOT NULL DEFAULT true,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  -- Une action exécutée réversible garde son état antérieur.
  CHECK (NOT (status IN ('done', 'measuring', 'closed', 'rolled_back') AND reversible AND NOT simulated) OR previous_state IS NOT NULL),
  -- Une action approuvée l'a été par quelqu'un ou par une politique.
  CHECK (status IN ('proposed', 'rejected', 'expired') OR approved_by IS NOT NULL OR policy_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS actions_file ON growth.actions (boutique_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS actions_politique ON growth.actions (boutique_id, policy_id, executed_at) WHERE policy_id IS NOT NULL;

-- Les engagements de mesure sont figés une fois l'action approuvée :
-- on ne peut pas réécrire l'objectif après avoir vu le résultat.
CREATE OR REPLACE FUNCTION growth.figer_engagements() RETURNS trigger
LANGUAGE plpgsql SET search_path = growth, pg_catalog AS $$
BEGIN
  IF OLD.status <> 'proposed' AND (
       NEW.objective IS DISTINCT FROM OLD.objective
    OR NEW.kpi IS DISTINCT FROM OLD.kpi
    OR NEW.baseline_value IS DISTINCT FROM OLD.baseline_value
    OR NEW.expected_effect IS DISTINCT FROM OLD.expected_effect
    OR NEW.min_effect IS DISTINCT FROM OLD.min_effect
    OR NEW.measure_window_days IS DISTINCT FROM OLD.measure_window_days
    OR NEW.measure_method IS DISTINCT FROM OLD.measure_method
    OR NEW.control_ref IS DISTINCT FROM OLD.control_ref
    OR NEW.engine IS DISTINCT FROM OLD.engine
    OR NEW.action_type IS DISTINCT FROM OLD.action_type
    OR NEW.risk IS DISTINCT FROM OLD.risk
    OR NEW.reversible IS DISTINCT FROM OLD.reversible) THEN
    RAISE EXCEPTION 'Engagements de mesure figés après approbation (action %)', OLD.id;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS actions_figer ON growth.actions;
CREATE TRIGGER actions_figer BEFORE UPDATE ON growth.actions
  FOR EACH ROW EXECUTE FUNCTION growth.figer_engagements();

-- ─── Journal d'activité, en ajout seul ───────────────────────────
CREATE TABLE IF NOT EXISTS growth.action_events (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  action_id   uuid REFERENCES growth.actions(id),
  at          timestamptz NOT NULL DEFAULT now(),
  actor       text NOT NULL CHECK (actor IN ('system', 'agent') OR actor ~ '^(admin|policy|job):.+$'),
  event       text NOT NULL CHECK (event IN (
                'proposed', 'edited', 'approved', 'rejected', 'scheduled', 'executed', 'failed',
                'rolled_back', 'measured', 'decided', 'expired', 'blocked_by_guard',
                'settings_changed', 'engine_changed', 'policy_activated', 'policy_suspended',
                'budget_changed', 'kill_switch_changed', 'breaker_triggered', 'breaker_reset',
                'job_failed')),
  details     jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Un événement d'action porte son action ; un événement de gouvernance n'en a pas.
  CHECK ((event IN ('settings_changed', 'engine_changed', 'policy_activated', 'policy_suspended',
                    'budget_changed', 'kill_switch_changed', 'breaker_triggered', 'breaker_reset', 'job_failed'))
         OR action_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS action_events_action ON growth.action_events (action_id, at);
CREATE INDEX IF NOT EXISTS action_events_recent ON growth.action_events (boutique_id, at DESC);

CREATE OR REPLACE FUNCTION growth.journal_ajout_seul() RETURNS trigger
LANGUAGE plpgsql SET search_path = growth, pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'growth.action_events est un journal en ajout seul';
END $$;
DROP TRIGGER IF EXISTS action_events_ajout_seul ON growth.action_events;
CREATE TRIGGER action_events_ajout_seul BEFORE UPDATE OR DELETE ON growth.action_events
  FOR EACH ROW EXECUTE FUNCTION growth.journal_ajout_seul();
DROP TRIGGER IF EXISTS action_events_pas_de_vidage ON growth.action_events;
CREATE TRIGGER action_events_pas_de_vidage BEFORE TRUNCATE ON growth.action_events
  FOR EACH STATEMENT EXECUTE FUNCTION growth.journal_ajout_seul();

-- ─── Expériences ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS growth.experiments (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id           text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  action_id             uuid REFERENCES growth.actions(id),
  unit_type             text NOT NULL,
  assignment            text NOT NULL CHECK (assignment IN ('random', 'matched', 'none')),
  treatment_refs        text[] NOT NULL DEFAULT '{}',
  control_refs          text[] NOT NULL DEFAULT '{}',
  seed                  text,
  metric                text NOT NULL,
  window_days           integer NOT NULL CHECK (window_days > 0),
  min_detectable_effect numeric,
  -- Surface touchée : permet de refuser un chevauchement avec le Conversion Engine.
  surface               text NOT NULL CHECK (surface IN ('seo', 'flux', 'email', 'social', 'ads', 'contenu', 'catalogue', 'autre')),
  status                text NOT NULL DEFAULT 'prévue' CHECK (status IN ('prévue', 'en_cours', 'terminée', 'annulée')),
  result                jsonb,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- ─── Alertes ─────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS growth.alerts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id     text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  severity        text NOT NULL CHECK (severity IN ('info', 'attention', 'critique')),
  source          text NOT NULL,
  dedupe_key      text NOT NULL,
  message         text NOT NULL,
  subject_ref     text,
  opened_at       timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  resolved_at     timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS alerts_ouverte
  ON growth.alerts (boutique_id, dedupe_key) WHERE resolved_at IS NULL;

-- ─── Verrou de tâche atomique (deux passages du cron ne se chevauchent pas)
CREATE OR REPLACE FUNCTION growth.prendre_verrou(p_boutique text, p_job text, p_secondes integer)
RETURNS boolean LANGUAGE sql SET search_path = growth, pg_catalog AS $$
  WITH pris AS (
    UPDATE growth.jobs
       SET lock_until = now() + make_interval(secs => p_secondes)
     WHERE boutique_id = p_boutique AND code = p_job
       AND (lock_until IS NULL OR lock_until < now())
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM pris)
$$;

CREATE OR REPLACE FUNCTION growth.rendre_verrou(p_boutique text, p_job text)
RETURNS void LANGUAGE sql SET search_path = growth, pg_catalog AS $$
  UPDATE growth.jobs SET lock_until = NULL WHERE boutique_id = p_boutique AND code = p_job
$$;

-- ─── Sécurité : RLS sur tout, aucune politique, aucun droit public ─
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'growth' LOOP
    EXECUTE format('ALTER TABLE growth.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON growth.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON growth.%I TO service_role', t);
  END LOOP;
END $$;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA growth FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA growth TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA growth TO service_role;

-- ─── Données initiales : prudentes, sans chiffre commercial ──────
INSERT INTO growth.engines (boutique_id, code, label, level, max_level) VALUES
  ('sc', 'ORC', 'Orchestration', 1, 1),
  ('sc', 'MIE', 'Market Intelligence', 1, 2),
  ('sc', 'SEO', 'SEO', 1, 4),
  ('sc', 'SHP', 'Google Shopping', 1, 4),
  ('sc', 'CSE', 'Contenus et réseaux', 1, 3),
  ('sc', 'BLG', 'Auto Blog', 1, 3),
  ('sc', 'RET', 'Fidélisation', 1, 3),
  ('sc', 'PAR', 'Partenariats', 1, 3),
  ('sc', 'PIE', 'Product Intelligence', 1, 2),
  ('sc', 'PAE', 'Acquisition payante', 1, 4)
ON CONFLICT DO NOTHING;

INSERT INTO growth.kill_switches (boutique_id, scope, active) VALUES ('sc', 'global', false)
ON CONFLICT DO NOTHING;

INSERT INTO growth.budgets (boutique_id, id, engine, label) VALUES
  ('sc', 'ia.mensuel', NULL, 'Appels aux API d''IA'),
  ('sc', 'pae.ads', 'PAE', 'Publicité Google Ads')
ON CONFLICT DO NOTHING;

-- Réglages techniques neutres. Les objectifs commerciaux (CA, contribution,
-- trafic) restent vides jusqu'à leur saisie dans le back-office.
INSERT INTO growth.settings (boutique_id, key, value, comment) VALUES
  ('sc', 'objectifs', '{"ca_web_mensuel_eur": null, "contribution_mensuelle_eur": null, "trafic_qualifie_mensuel": null}', 'À saisir dans le back-office'),
  ('sc', 'score.facteur_risque', '{"R0": 1, "R1": 0.9, "R2": 0.7, "R3": 0.4}', 'Pondération du risque dans le score de priorité'),
  ('sc', 'score.cout_plancher_eur', '5', 'Coût minimal au dénominateur du score'),
  ('sc', 'file.max_validations_semaine', '10', 'Actions soumises à validation par semaine, au plus'),
  ('sc', 'orchestrateur.budget_ms', '250000', 'Temps de travail maximal par passage du cron'),
  ('sc', 'contact.plafonds', '{"par_semaine": 2, "par_mois": 6, "ecart_heures": 48, "heure_min": 8, "heure_max": 20, "dimanche": false}', 'Plafond commun des messages commerciaux')
ON CONFLICT DO NOTHING;

-- Politiques proposées, toutes inactives : elles ne valent rien tant
-- qu'un administrateur ne les a pas approuvées et datées.
INSERT INTO growth.policies (boutique_id, id, code, engine, action_type, level_required, max_per_day, max_per_week, constraints) VALUES
  ('sc', 'P01', 'seo.meta_description.fiche', 'SEO', 'seo.meta_description', 3, 2, 5, '{"temporisation_jours": 56, "annulation_auto": {"indicateur": "clics_gsc", "baisse_relative": 0.25, "fenetre_jours": 28}}'),
  ('sc', 'P02', 'seo.title.fiche', 'SEO', 'seo.title', 3, 1, 3, '{"temporisation_jours": 56, "annulation_auto": {"indicateur": "clics_gsc", "baisse_relative": 0.25, "fenetre_jours": 28}}'),
  ('sc', 'P03', 'shp.correction_flux', 'SHP', 'shp.feed_attribute', 3, 10, NULL, '{"controle_merchant_j1": true, "annulation_sur_refus": true}'),
  ('sc', 'P04', 'shp.exclusion_rupture', 'SHP', 'shp.exclusion', 3, NULL, NULL, '{"reinclusion_auto": true}'),
  ('sc', 'P05', 'cse.newsletter_bloc', 'CSE', 'cse.newsletter_bloc', 3, 1, 1, '{"contenu_approuve_seulement": true, "promotion_interdite": true}'),
  ('sc', 'P06', 'pae.pause_regle', 'PAE', 'pae.pause', 3, NULL, NULL, '{"pause_seulement": true}'),
  ('sc', 'P07', 'ret.reassort', 'RET', 'ret.rappel_reassort', 3, NULL, NULL, '{"envoi_unitaire_non_reversible": true, "remise_interdite": true, "pilote_valide_requis": true}'),
  ('sc', 'P08', 'par.relance', 'PAR', 'par.relance', 3, NULL, NULL, '{"envoi_unitaire_non_reversible": true, "relances_max": 1, "delai_jours": 10}')
ON CONFLICT DO NOTHING;

-- Tâches de l'orchestrateur lui-même.
INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority) VALUES
  ('sc', 'orc.fraicheur_sources', 'ORC', 'daily', 10),
  ('sc', 'orc.expirer', 'ORC', 'daily', 20),
  ('sc', 'orc.executer', 'ORC', 'daily', 900)
ON CONFLICT DO NOTHING;
