-- ═══════════════════════════════════════════════════════════════
-- Migration 113 — Passerelle IA commune (Anthropic)
--
-- Un seul passage vers l'API Anthropic pour les trois machines :
-- Growth, Conversion (MIE comprise) et Supply. Budget en dollars (la
-- facture Anthropic est en dollars), par machine et au total, décidé par
-- le titulaire le 07/12/2026 : 10 $/mois au plus, dont Growth 7 $,
-- Conversion + MIE 1 $, Supply 2 $.
--
-- Règles tenues EN BASE, pour qu'aucun code ne puisse les contourner :
--   · passerelle inactive par défaut (réglage ia.actif = false) ;
--   · Opus refusé tant que ia.opus_autorise n'est pas vrai ;
--   · arrêts manuels (global, moteur, action_type:ia, action_type:ia.<tâche>) ;
--   · un moteur Growth doit être actif et au niveau 2 au moins ;
--   · chaque réservation verrouille les enveloppes : deux appels simultanés
--     ne voient jamais le même reste ; refus si l'estimation dépasse le reste
--     de la machine OU du total (réel + engagé) ; arrêt dur à 100 % ;
--   · un appel porte toujours un max_tokens et une estimation (CHECK) ;
--   · une réservation abandonnée (processus interrompu) est comptée au coût
--     maximal estimé, jamais à zéro ;
--   · alertes à 80 % et 100 % (growth.alerts), par machine et au total ;
--   · le journal ne se réécrit pas : ligne réglée figée, aucune suppression ;
--   · cadence : au plus ia.appels_max_heure appels par tâche et par heure
--     (une boucle emballée s'arrête d'elle-même) ;
--   · cache des sorties (growth.ia_cache) : une demande identique (même
--     modèle, mêmes consignes, même schéma) relit la sortie validée au
--     lieu de repayer un appel ; servi seulement passerelle active et
--     sans arrêt. Les sorties ne contiennent aucune donnée personnelle
--     (entrée et sortie contrôlées par la passerelle).
--
-- Aucune clé ici : elle vit dans la variable IA_ANTHROPIC_KEY (Vercel),
-- absente tant que le titulaire ne l'a pas créée. Aucun texte envoyé ni
-- reçu n'est conservé, seulement des compteurs.
--
-- Régime de 100 : RLS sans politique, aucun droit pour anon ni
-- authenticated, la clé de service seule lit et écrit.
-- Ré-exécutable. Retour arrière : supabase/rollback/113_growth_ia_down.sql.
-- ═══════════════════════════════════════════════════════════════

-- ─── Mois de facturation, au calendrier de Paris ─────────────────
CREATE OR REPLACE FUNCTION growth.ia_mois(p_ts timestamptz) RETURNS date
LANGUAGE sql STABLE SET search_path = pg_catalog AS $$
  SELECT date_trunc('month', p_ts AT TIME ZONE 'Europe/Paris')::date
$$;

-- Machine d'un moteur : Supply, Conversion (MIE et CNV), sinon Growth.
CREATE OR REPLACE FUNCTION growth.ia_machine(p_engine text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT CASE WHEN p_engine = 'SUP' THEN 'supply'
              WHEN p_engine IN ('MIE', 'CNV') THEN 'conversion'
              ELSE 'growth' END
$$;

-- ─── Enveloppes mensuelles en dollars ────────────────────────────
CREATE TABLE IF NOT EXISTS growth.ia_enveloppes (
  boutique_id  text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  machine      text NOT NULL CHECK (machine IN ('total', 'growth', 'conversion', 'supply')),
  -- Borne absolue contre une faute de frappe (1000 au lieu de 10).
  plafond_usd  numeric(8,2) NOT NULL DEFAULT 0 CHECK (plafond_usd >= 0 AND plafond_usd <= 50),
  approuve_par text,
  approuve_le  timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, machine),
  CHECK (plafond_usd = 0 OR approuve_par IS NOT NULL)
);

-- ─── Journal de consommation ─────────────────────────────────────
CREATE TABLE IF NOT EXISTS growth.ai_usage (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id      text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  mois             date NOT NULL DEFAULT growth.ia_mois(now()),
  machine          text NOT NULL CHECK (machine IN ('growth', 'conversion', 'supply')),
  engine           text NOT NULL CHECK (engine ~ '^[A-Z]{3}$'),
  task             text NOT NULL CHECK (task ~ '^[a-z0-9_.]{1,60}$'),
  model            text CHECK (model IS NULL OR model ~ '^[a-z0-9.-]{1,80}$'),
  status           text NOT NULL CHECK (status IN ('en_cours', 'ok', 'invalide', 'erreur', 'interrompu', 'refusé')),
  reason           text CHECK (reason IS NULL OR reason ~ '^[a-z0-9_]{1,40}$'),
  input_tokens_est integer CHECK (input_tokens_est IS NULL OR input_tokens_est >= 0),
  max_tokens       integer CHECK (max_tokens IS NULL OR max_tokens > 0),
  estimate_usd     numeric(12,6) NOT NULL DEFAULT 0 CHECK (estimate_usd >= 0),
  input_tokens     integer CHECK (input_tokens IS NULL OR input_tokens >= 0),
  output_tokens    integer CHECK (output_tokens IS NULL OR output_tokens >= 0),
  cost_usd         numeric(12,6) NOT NULL DEFAULT 0 CHECK (cost_usd >= 0),
  price            jsonb,
  duration_ms      integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  settled_at       timestamptz,
  CHECK (status <> 'refusé' OR (reason IS NOT NULL AND cost_usd = 0)),
  CHECK (status = 'refusé' OR (model IS NOT NULL AND max_tokens IS NOT NULL AND estimate_usd > 0)),
  CHECK (status IN ('en_cours', 'refusé') OR settled_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS ai_usage_mois ON growth.ai_usage (boutique_id, mois, machine, status);

-- Une ligne réglée est figée ; rien ne se supprime ni ne se vide.
CREATE OR REPLACE FUNCTION growth.ia_journal_fige() RETURNS trigger
LANGUAGE plpgsql SET search_path = growth, pg_catalog AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN
    RAISE EXCEPTION 'growth.ai_usage est un journal : aucune suppression';
  END IF;
  IF OLD.status <> 'en_cours' THEN
    RAISE EXCEPTION 'growth.ai_usage : la ligne % est déjà réglée', OLD.id;
  END IF;
  IF NEW.boutique_id <> OLD.boutique_id OR NEW.mois <> OLD.mois OR NEW.machine <> OLD.machine
     OR NEW.engine <> OLD.engine OR NEW.task <> OLD.task OR NEW.model IS DISTINCT FROM OLD.model
     OR NEW.max_tokens IS DISTINCT FROM OLD.max_tokens OR NEW.estimate_usd <> OLD.estimate_usd
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'growth.ai_usage : la réservation % ne se réécrit pas', OLD.id;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS ai_usage_fige ON growth.ai_usage;
CREATE TRIGGER ai_usage_fige BEFORE UPDATE OR DELETE ON growth.ai_usage
  FOR EACH ROW EXECUTE FUNCTION growth.ia_journal_fige();
DROP TRIGGER IF EXISTS ai_usage_pas_de_vidage ON growth.ai_usage;
CREATE TRIGGER ai_usage_pas_de_vidage BEFORE TRUNCATE ON growth.ai_usage
  FOR EACH STATEMENT EXECUTE FUNCTION growth.ia_journal_fige();

-- ─── Réglages et alertes ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION growth.ia_reglage(p_boutique text, p_key text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = growth, pg_catalog AS $$
  SELECT value FROM growth.settings WHERE boutique_id = p_boutique AND key = p_key
  ORDER BY version DESC LIMIT 1
$$;

CREATE OR REPLACE FUNCTION growth.ia_alerte(p_boutique text, p_severity text, p_key text, p_message text, p_ouvrir boolean)
RETURNS void LANGUAGE plpgsql SET search_path = growth, pg_catalog AS $$
BEGIN
  IF p_ouvrir THEN
    INSERT INTO growth.alerts (boutique_id, severity, source, dedupe_key, message)
    VALUES (p_boutique, p_severity, 'ia', p_key, left(p_message, 500))
    ON CONFLICT (boutique_id, dedupe_key) WHERE resolved_at IS NULL DO NOTHING;
  ELSE
    UPDATE growth.alerts SET resolved_at = now()
     WHERE boutique_id = p_boutique AND dedupe_key = p_key AND resolved_at IS NULL;
  END IF;
END $$;

-- Consommé (réel) et engagé (réservations en cours) du mois, par machine et au total.
CREATE OR REPLACE FUNCTION growth.ia_bilan(p_boutique text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = growth, pg_catalog AS $$
  WITH m AS (SELECT unnest(ARRAY['total', 'growth', 'conversion', 'supply']) AS machine),
  u AS (
    SELECT machine,
           sum(cost_usd) FILTER (WHERE status IN ('ok', 'invalide', 'erreur', 'interrompu')) AS reel,
           sum(estimate_usd) FILTER (WHERE status = 'en_cours') AS engage,
           count(*) FILTER (WHERE status <> 'refusé') AS appels,
           count(*) FILTER (WHERE status = 'refusé') AS refus
      FROM growth.ai_usage WHERE boutique_id = p_boutique AND mois = growth.ia_mois(now())
     GROUP BY ROLLUP (machine)
  )
  SELECT jsonb_object_agg(m.machine, jsonb_build_object(
           'plafond_usd', coalesce(e.plafond_usd, 0),
           'reel_usd', coalesce(u.reel, 0), 'engage_usd', coalesce(u.engage, 0),
           'appels', coalesce(u.appels, 0), 'refus', coalesce(u.refus, 0)))
    FROM m
    LEFT JOIN growth.ia_enveloppes e ON e.boutique_id = p_boutique AND e.machine = m.machine
    LEFT JOIN u ON coalesce(u.machine, 'total') = m.machine
$$;

-- Tient les alertes 80 % / 100 % de la machine et du total.
CREATE OR REPLACE FUNCTION growth.ia_actualiser(p_boutique text, p_machine text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = growth, pg_catalog AS $$
DECLARE
  v_bilan jsonb := growth.ia_bilan(p_boutique);
  v_mois  text := to_char(growth.ia_mois(now()), 'YYYY-MM');
  v_seuil numeric := coalesce((growth.ia_reglage(p_boutique, 'ia.seuil_alerte') #>> '{}')::numeric, 0.8);
  v_m     text;
  v_b     jsonb;
  v_cap   numeric;
  v_ratio numeric;
BEGIN
  FOREACH v_m IN ARRAY ARRAY['total', p_machine] LOOP
    v_b := v_bilan -> v_m;
    v_cap := (v_b ->> 'plafond_usd')::numeric;
    CONTINUE WHEN v_cap IS NULL OR v_cap <= 0;
    v_ratio := ((v_b ->> 'reel_usd')::numeric + (v_b ->> 'engage_usd')::numeric) / v_cap;
    PERFORM growth.ia_alerte(p_boutique, 'attention', format('ia.budget.alerte:%s:%s', v_m, v_mois),
      format('Budget IA %s de %s utilisé à %s %% : alerte avant l''arrêt à 100 %%.', v_m, v_mois, floor(v_ratio * 100)),
      v_ratio >= v_seuil);
    PERFORM growth.ia_alerte(p_boutique, 'critique', format('ia.budget.arret:%s:%s', v_m, v_mois),
      format('Budget IA %s de %s atteint : plus aucun appel jusqu''au mois suivant ou à un nouveau plafond.', v_m, v_mois),
      v_ratio >= 1);
  END LOOP;
  RETURN v_bilan;
END $$;

-- ─── Réservation avant appel : le seul passage vers un appel réel ─
CREATE OR REPLACE FUNCTION growth.ia_reserver(
  p_boutique text, p_engine text, p_task text, p_model text,
  p_input_tokens_est integer, p_max_tokens integer, p_estimate numeric, p_price jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path = growth, pg_catalog AS $$
DECLARE
  v_mois    date := growth.ia_mois(now());
  v_machine text := growth.ia_machine(p_engine);
  v_cap_m   numeric;
  v_cap_t   numeric;
  v_niveau  smallint;
  v_actif   boolean;
  v_moteur  boolean;
  v_used_m  numeric;
  v_used_t  numeric;
  v_reste   numeric;
  v_motif   text;
  v_id      bigint;
BEGIN
  -- Verrou : toutes les réservations de la boutique passent l'une après l'autre.
  PERFORM 1 FROM growth.ia_enveloppes WHERE boutique_id = p_boutique FOR UPDATE;
  SELECT plafond_usd INTO v_cap_m FROM growth.ia_enveloppes WHERE boutique_id = p_boutique AND machine = v_machine;
  SELECT plafond_usd INTO v_cap_t FROM growth.ia_enveloppes WHERE boutique_id = p_boutique AND machine = 'total';

  -- Réservations abandonnées depuis plus de 15 minutes : comptées au maximum estimé.
  UPDATE growth.ai_usage SET status = 'interrompu', cost_usd = estimate_usd, settled_at = now()
   WHERE boutique_id = p_boutique AND status = 'en_cours' AND created_at < now() - interval '15 minutes';

  SELECT level, enabled INTO v_niveau, v_actif FROM growth.engines WHERE boutique_id = p_boutique AND code = p_engine;
  v_moteur := FOUND;

  IF p_max_tokens IS NULL OR p_max_tokens <= 0 THEN
    v_motif := 'max_tokens_absent';
  ELSIF p_estimate IS NULL OR p_estimate <= 0 THEN
    v_motif := 'estimation_absente';
  ELSIF p_model IS NULL OR p_model !~ '^[a-z0-9.-]{1,80}$' THEN
    v_motif := 'modele_invalide';
  ELSIF coalesce(growth.ia_reglage(p_boutique, 'ia.actif'), 'false'::jsonb) <> 'true'::jsonb THEN
    v_motif := 'passerelle_inactive';
  ELSIF p_model ~ 'opus' AND coalesce(growth.ia_reglage(p_boutique, 'ia.opus_autorise'), 'false'::jsonb) <> 'true'::jsonb THEN
    v_motif := 'opus_non_autorise';
  ELSIF EXISTS (SELECT 1 FROM growth.kill_switches k
                 WHERE k.boutique_id = p_boutique AND k.active
                   AND (k.scope = 'global' OR k.scope = 'engine:' || p_engine
                        OR k.scope = 'action_type:ia' OR k.scope = 'action_type:ia.' || p_task)) THEN
    v_motif := 'arret';
  ELSIF v_machine = 'growth' AND NOT v_moteur THEN
    v_motif := 'moteur_inconnu';
  ELSIF v_moteur AND NOT v_actif THEN
    v_motif := 'moteur_inactif';
  -- Autonomie : un brouillon par IA est permis dès le niveau 2, jamais au niveau 1.
  ELSIF v_moteur AND v_niveau < 2 THEN
    v_motif := 'niveau_insuffisant';
  ELSIF coalesce(v_cap_m, 0) <= 0 OR coalesce(v_cap_t, 0) <= 0 THEN
    v_motif := 'plafond_nul';
  -- Cadence : une tâche qui boucle s'arrête d'elle-même, bien avant l'enveloppe.
  ELSIF (SELECT count(*) FROM growth.ai_usage u
          WHERE u.boutique_id = p_boutique AND u.task = p_task AND u.status <> 'refusé'
            AND u.created_at > now() - interval '1 hour')
        >= coalesce((growth.ia_reglage(p_boutique, 'ia.appels_max_heure') #>> '{}')::integer, 30) THEN
    v_motif := 'cadence_depassee';
  END IF;

  SELECT coalesce(sum(CASE WHEN status = 'en_cours' THEN estimate_usd ELSE cost_usd END)
                    FILTER (WHERE machine = v_machine AND status <> 'refusé'), 0),
         coalesce(sum(CASE WHEN status = 'en_cours' THEN estimate_usd ELSE cost_usd END)
                    FILTER (WHERE status <> 'refusé'), 0)
    INTO v_used_m, v_used_t
    FROM growth.ai_usage WHERE boutique_id = p_boutique AND mois = v_mois;
  v_reste := least(coalesce(v_cap_m, 0) - v_used_m, coalesce(v_cap_t, 0) - v_used_t);

  IF v_motif IS NULL THEN
    IF v_reste <= 0 THEN v_motif := 'plafond_atteint';
    ELSIF p_estimate > v_reste THEN v_motif := 'budget_insuffisant';
    END IF;
  END IF;

  IF v_motif IS NOT NULL THEN
    INSERT INTO growth.ai_usage (boutique_id, mois, machine, engine, task, model, status, reason,
                                 input_tokens_est, max_tokens, estimate_usd, price)
    VALUES (p_boutique, v_mois, v_machine, p_engine, p_task,
            CASE WHEN p_model ~ '^[a-z0-9.-]{1,80}$' THEN p_model END, 'refusé', v_motif,
            greatest(p_input_tokens_est, 0), CASE WHEN p_max_tokens > 0 THEN p_max_tokens END,
            greatest(coalesce(p_estimate, 0), 0), p_price)
    RETURNING id INTO v_id;
    PERFORM growth.ia_actualiser(p_boutique, v_machine);
    RETURN jsonb_build_object('ok', false, 'motif', v_motif, 'id', v_id, 'reste_usd', greatest(v_reste, 0));
  END IF;

  INSERT INTO growth.ai_usage (boutique_id, mois, machine, engine, task, model, status,
                               input_tokens_est, max_tokens, estimate_usd, price)
  VALUES (p_boutique, v_mois, v_machine, p_engine, p_task, p_model, 'en_cours',
          greatest(p_input_tokens_est, 0), p_max_tokens, p_estimate, p_price)
  RETURNING id INTO v_id;
  PERFORM growth.ia_actualiser(p_boutique, v_machine);
  RETURN jsonb_build_object('ok', true, 'id', v_id, 'reste_usd', v_reste - p_estimate);
END $$;

-- ─── Règlement après appel : coût réel journalisé ────────────────
CREATE OR REPLACE FUNCTION growth.ia_regler(
  p_id bigint, p_status text, p_input_tokens integer, p_output_tokens integer, p_cost numeric, p_duration_ms integer)
RETURNS jsonb LANGUAGE plpgsql SET search_path = growth, pg_catalog AS $$
DECLARE
  v_boutique text;
  v_machine  text;
BEGIN
  IF p_status NOT IN ('ok', 'invalide', 'erreur') THEN
    RAISE EXCEPTION 'Statut de règlement invalide : %', p_status;
  END IF;
  UPDATE growth.ai_usage
     SET status = p_status, input_tokens = greatest(coalesce(p_input_tokens, 0), 0),
         output_tokens = greatest(coalesce(p_output_tokens, 0), 0),
         cost_usd = round(greatest(coalesce(p_cost, 0), 0), 6), duration_ms = greatest(coalesce(p_duration_ms, 0), 0),
         settled_at = now()
   WHERE id = p_id AND status = 'en_cours'
   RETURNING boutique_id, machine INTO v_boutique, v_machine;
  IF v_boutique IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'motif', 'deja_reglee');
  END IF;
  RETURN jsonb_build_object('ok', true, 'bilan', growth.ia_actualiser(v_boutique, v_machine));
END $$;

-- ─── Refus décidé côté serveur avant toute réservation ───────────
-- (donnée personnelle, clé absente, tarif absent ou périmé, demande trop longue…)
CREATE OR REPLACE FUNCTION growth.ia_refuser(
  p_boutique text, p_engine text, p_task text, p_reason text, p_model text DEFAULT NULL)
RETURNS bigint LANGUAGE sql SET search_path = growth, pg_catalog AS $$
  INSERT INTO growth.ai_usage (boutique_id, machine, engine, task, model, status, reason)
  VALUES (p_boutique, growth.ia_machine(p_engine), p_engine, p_task,
          CASE WHEN p_model ~ '^[a-z0-9.-]{1,80}$' THEN p_model END, 'refusé', p_reason)
  RETURNING id
$$;

-- ─── Cache des sorties validées ──────────────────────────────────
-- Clé : empreinte SHA-256 (modèle, consignes, schéma envoyé, effort),
-- calculée par la passerelle. Ni texte envoyé ni identité : la sortie
-- validée seulement, gardée 90 jours au plus.
CREATE TABLE IF NOT EXISTS growth.ia_cache (
  boutique_id      text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  cle              text NOT NULL CHECK (cle ~ '^[0-9a-f]{64}$'),
  engine           text NOT NULL CHECK (engine ~ '^[A-Z]{3}$'),
  task             text NOT NULL CHECK (task ~ '^[a-z0-9_.]{1,60}$'),
  model            text NOT NULL CHECK (model ~ '^[a-z0-9.-]{1,80}$'),
  sortie           jsonb NOT NULL CHECK (pg_column_size(sortie) <= 200000),
  usage_id         bigint,  -- appel d'origine dans growth.ai_usage (sans clé étrangère : le journal reste seul maître de ses lignes)
  cree_le          timestamptz NOT NULL DEFAULT now(),
  expire_le        timestamptz NOT NULL,
  lectures         integer NOT NULL DEFAULT 0 CHECK (lectures >= 0),
  derniere_lecture timestamptz,
  PRIMARY KEY (boutique_id, cle),
  CHECK (expire_le > cree_le AND expire_le <= cree_le + interval '90 days')
);

-- Le moteur a-t-il droit à une sortie IA, hors budget ? Mêmes règles et
-- mêmes motifs que la réservation : passerelle active, aucun arrêt,
-- moteur connu (Growth), actif et au niveau 2 au moins. NULL = permis.
-- Contre-audit Conversion du 7/12 : le cache et l'appel identique en
-- cours ne doivent pas servir un moteur coupé ou au niveau 1.
CREATE OR REPLACE FUNCTION growth.ia_motif_moteur(p_boutique text, p_engine text, p_task text)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = growth, pg_catalog AS $$
DECLARE
  v_niveau smallint;
  v_actif  boolean;
  v_moteur boolean;
BEGIN
  SELECT level, enabled INTO v_niveau, v_actif FROM growth.engines WHERE boutique_id = p_boutique AND code = p_engine;
  v_moteur := FOUND;
  IF coalesce(growth.ia_reglage(p_boutique, 'ia.actif'), 'false'::jsonb) <> 'true'::jsonb THEN RETURN 'passerelle_inactive'; END IF;
  IF EXISTS (SELECT 1 FROM growth.kill_switches k
              WHERE k.boutique_id = p_boutique AND k.active
                AND (k.scope = 'global' OR k.scope = 'engine:' || p_engine
                     OR k.scope = 'action_type:ia' OR k.scope = 'action_type:ia.' || p_task)) THEN RETURN 'arret'; END IF;
  IF growth.ia_machine(p_engine) = 'growth' AND NOT v_moteur THEN RETURN 'moteur_inconnu'; END IF;
  IF v_moteur AND NOT v_actif THEN RETURN 'moteur_inactif'; END IF;
  IF v_moteur AND v_niveau < 2 THEN RETURN 'niveau_insuffisant'; END IF;
  RETURN NULL;
END $$;

-- Lecture : rien si le moteur n'a pas droit à l'IA (passerelle inactive,
-- arrêt, moteur coupé ou au niveau 1). Chaque lecture est comptée.
CREATE OR REPLACE FUNCTION growth.ia_cache_lire(p_boutique text, p_cle text, p_engine text, p_task text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = growth, pg_catalog AS $$
DECLARE
  v_sortie jsonb;
BEGIN
  IF growth.ia_motif_moteur(p_boutique, p_engine, p_task) IS NOT NULL THEN
    RETURN NULL;
  END IF;
  UPDATE growth.ia_cache SET lectures = lectures + 1, derniere_lecture = now()
   WHERE boutique_id = p_boutique AND cle = p_cle AND expire_le > now()
   RETURNING sortie INTO v_sortie;
  RETURN v_sortie;
END $$;

-- Écriture après un appel réglé « ok » ; les entrées périmées partent au passage.
CREATE OR REPLACE FUNCTION growth.ia_cache_ecrire(
  p_boutique text, p_cle text, p_engine text, p_task text, p_model text, p_sortie jsonb, p_usage_id bigint, p_jours integer)
RETURNS void LANGUAGE plpgsql SET search_path = growth, pg_catalog AS $$
BEGIN
  DELETE FROM growth.ia_cache WHERE boutique_id = p_boutique AND expire_le <= now();
  IF coalesce(p_jours, 0) <= 0 THEN RETURN; END IF;
  INSERT INTO growth.ia_cache (boutique_id, cle, engine, task, model, sortie, usage_id, expire_le)
  VALUES (p_boutique, p_cle, p_engine, p_task, p_model, p_sortie, p_usage_id, now() + make_interval(days => least(p_jours, 90)))
  ON CONFLICT (boutique_id, cle) DO UPDATE
    SET engine = EXCLUDED.engine, task = EXCLUDED.task, model = EXCLUDED.model, sortie = EXCLUDED.sortie,
        usage_id = EXCLUDED.usage_id, cree_le = now(), expire_le = EXCLUDED.expire_le, lectures = 0, derniere_lecture = NULL;
END $$;

-- ─── Sécurité : même régime que 100 ──────────────────────────────
ALTER TABLE growth.ia_enveloppes ENABLE ROW LEVEL SECURITY;
ALTER TABLE growth.ai_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE growth.ia_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON growth.ia_enveloppes, growth.ai_usage, growth.ia_cache FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON growth.ia_enveloppes TO service_role;
GRANT SELECT, INSERT, UPDATE ON growth.ai_usage TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON growth.ia_cache TO service_role;
REVOKE ALL ON FUNCTION growth.ia_mois(timestamptz), growth.ia_machine(text), growth.ia_journal_fige(),
  growth.ia_reglage(text, text), growth.ia_alerte(text, text, text, text, boolean), growth.ia_bilan(text),
  growth.ia_actualiser(text, text), growth.ia_reserver(text, text, text, text, integer, integer, numeric, jsonb),
  growth.ia_regler(bigint, text, integer, integer, numeric, integer), growth.ia_refuser(text, text, text, text, text),
  growth.ia_motif_moteur(text, text, text),
  growth.ia_cache_lire(text, text, text, text), growth.ia_cache_ecrire(text, text, text, text, text, jsonb, bigint, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION growth.ia_mois(timestamptz), growth.ia_machine(text),
  growth.ia_reglage(text, text), growth.ia_bilan(text), growth.ia_actualiser(text, text),
  growth.ia_reserver(text, text, text, text, integer, integer, numeric, jsonb),
  growth.ia_regler(bigint, text, integer, integer, numeric, integer), growth.ia_refuser(text, text, text, text, text),
  growth.ia_motif_moteur(text, text, text),
  growth.ia_cache_lire(text, text, text, text), growth.ia_cache_ecrire(text, text, text, text, text, jsonb, bigint, integer)
  TO service_role;

-- ─── Enveloppes décidées par le titulaire (mandat du 07/12/2026) ──
-- Elles n'autorisent aucune dépense à elles seules : sans clé et avec
-- ia.actif = false, aucun appel ne part.
INSERT INTO growth.ia_enveloppes (boutique_id, machine, plafond_usd, approuve_par, approuve_le) VALUES
  ('sc', 'total', 10, 'titulaire, mandat du 07/12/2026', '2026-12-07'),
  ('sc', 'growth', 7, 'titulaire, mandat du 07/12/2026', '2026-12-07'),
  ('sc', 'conversion', 1, 'titulaire, mandat du 07/12/2026', '2026-12-07'),
  ('sc', 'supply', 2, 'titulaire, mandat du 07/12/2026', '2026-12-07')
ON CONFLICT DO NOTHING;

-- ─── Réglages ia.* (aucune clé) ──────────────────────────────────
INSERT INTO growth.settings (boutique_id, key, value, comment) VALUES
  ('sc', 'ia.actif', 'false', 'Passerelle IA : aucun appel tant que ce réglage n''est pas vrai'),
  ('sc', 'ia.opus_autorise', 'false', 'Opus seulement sur accord du titulaire'),
  ('sc', 'ia.modeles', '{"haiku": "claude-haiku-5-5", "sonnet": "claude-sonnet-5-5", "opus": "claude-opus-5-5"}',
   'Modèle de chaque gamme'),
  ('sc', 'ia.tarifs', '{
     "claude-haiku-5-5": {"entree_usd_par_mtok": 0.10, "sortie_usd_par_mtok": 0.50, "verifie_le": "2026-12-07", "source": "référence Claude API (Haiku 5.5, requête de 100 000 jetons au plus)"},
     "claude-sonnet-5-5": {"entree_usd_par_mtok": 2, "sortie_usd_par_mtok": 10, "verifie_le": "2026-12-07", "source": "référence Claude API (Sonnet 5.5)"},
     "claude-opus-5-5": {"entree_usd_par_mtok": 4, "sortie_usd_par_mtok": 20, "verifie_le": "2026-12-07", "source": "référence Claude API (Opus 5.5)"}
   }', 'Prix en dollars par million de jetons ; à revérifier sur la page des tarifs Anthropic à l''activation'),
  ('sc', 'ia.max_tokens', '{"defaut": 2048, "plafond": 16000, "taches": {}}',
   'Jetons de sortie au plus par tâche (défaut, plafond absolu, surcharges par tâche) ; jamais sous la plus longue réponse permise par le schéma'),
  ('sc', 'ia.reserve_raisonnement', '1024', 'Jetons ajoutés au plancher tiré du schéma : le raisonnement compte dans max_tokens'),
  ('sc', 'ia.entree_max_jetons', '50000', 'Taille maximale d''une demande (au-delà, le tarif Haiku change de palier)'),
  ('sc', 'ia.marge_prudence', '0.2', 'Marge ajoutée à l''estimation avant chaque appel'),
  ('sc', 'ia.seuil_alerte', '0.8', 'Part de l''enveloppe qui déclenche l''alerte (arrêt dur à 100 %)'),
  ('sc', 'ia.tarif_validite_jours', '90', 'Un tarif non revérifié depuis ce nombre de jours bloque les appels du modèle'),
  ('sc', 'ia.delai_ms', '60000', 'Délai minimal accordé à un appel ; la passerelle l''allonge selon max_tokens (ia.ms_par_jeton), borné à 10 min'),
  ('sc', 'ia.ms_par_jeton', '30', 'Millisecondes accordées par jeton de sortie possible, en plus de 30 s'),
  ('sc', 'ia.effort', '"low"', 'Effort de raisonnement demandé (low, medium, high) ; null = valeur du modèle'),
  ('sc', 'ia.gamme_max', '"sonnet"', 'Gamme la plus chère qu''une tâche peut obtenir (haiku, sonnet, opus) ; au-delà, la demande descend à cette gamme'),
  ('sc', 'ia.gammes_taches', '{}', 'Gamme imposée par tâche, seulement vers le moins cher (ex. {"blg.plan": "haiku"})'),
  ('sc', 'ia.cache_jours', '7', 'Durée de vie d''une sortie validée en cache (0 = pas de cache, 90 au plus)'),
  ('sc', 'ia.appels_max_heure', '30', 'Appels réels au plus par tâche et par heure (arrêt d''une boucle)')
ON CONFLICT DO NOTHING;
