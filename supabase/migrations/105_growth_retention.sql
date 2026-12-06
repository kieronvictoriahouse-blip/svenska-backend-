-- ═══════════════════════════════════════════════════════════════
-- Migration 105 — Growth Machine : Rétention v1 (G05)
--
-- Contrats C09 (finalités) et C12 (plafond commun des sollicitations
-- commerciales) partagés avec le Conversion Engine.
--
-- · Registre des preuves par finalité, oppositions, réservations et
--   points de contact historiques, tous indexés par un pseudonyme
--   HMAC-SHA-256 calculé côté serveur (CONVERSION_GROWTH_CONTACT_KEY_SECRET).
--   Aucune adresse e-mail, ni identifiant de panier, tentative,
--   commande ou paiement dans le schéma growth (C01).
-- · public.growth_reserver_sollicitation_v1 : verrou par personne,
--   contrôles (finalité, base, opposition, horloge, plage horaire,
--   dimanche, écart, plafonds 7 jours glissants et mois civil de
--   Paris) et réservation idempotente sur request_ref, en une seule
--   transaction. Un refus ne consomme rien et ne grille pas request_ref.
-- · public.growth_confirmer_sollicitation_v1 : reserved → sent |
--   released | review ; review → sent | released.
-- · Vues RFM et profils de réapprovisionnement (agrégats, service seul).
--
-- Rien n'est exposé : schéma growth privé, fonctions publiques
-- exécutables par service_role seul. Valeurs de politique et de
-- plafond dans growth.settings, réglables au back-office.
-- Ré-exécutable. Retour arrière : supabase/rollback/105_growth_retention_down.sql
-- ═══════════════════════════════════════════════════════════════

-- ─── Preuves par finalité (C09) ─────────────────────────────────
CREATE TABLE IF NOT EXISTS growth.contact_consents (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id    text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  contact_key    text NOT NULL CHECK (contact_key ~ '^[0-9a-f]{64}$'),
  consentement   text NOT NULL CHECK (consentement ~ '^[a-z0-9_.]+$'),
  base           text NOT NULL CHECK (base IN ('opt_in', 'client_produits_analogues')),
  preuve_ref     text NOT NULL CHECK (length(preuve_ref) BETWEEN 8 AND 200),
  notice_version text NOT NULL,
  source         text NOT NULL CHECK (source ~ '^[a-z0-9_.:-]{1,60}$'),
  granted_at     timestamptz NOT NULL,
  expires_at     timestamptz,
  withdrawn_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (boutique_id, contact_key, consentement, preuve_ref)
);
CREATE INDEX IF NOT EXISTS contact_consents_cle ON growth.contact_consents (contact_key, consentement);

-- ─── Oppositions (désinscriptions), communes à tous les flux ─────
CREATE TABLE IF NOT EXISTS growth.contact_oppositions (
  contact_key text PRIMARY KEY CHECK (contact_key ~ '^[0-9a-f]{64}$'),
  source      text NOT NULL CHECK (source ~ '^[a-z0-9_.:-]{1,60}$'),
  opposed_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- ─── Réservations communes (C12) ────────────────────────────────
CREATE TABLE IF NOT EXISTS growth.contact_reservations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id  text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  contact_key  text NOT NULL CHECK (contact_key ~ '^[0-9a-f]{64}$'),
  finalite     text NOT NULL CHECK (finalite ~ '^[a-z0-9_.]+$'),
  request_ref  text NOT NULL UNIQUE CHECK (request_ref ~ '^[0-9a-f]{64}$'),
  etat         text NOT NULL DEFAULT 'reserved' CHECK (etat IN ('reserved', 'sent', 'released', 'review')),
  attempted_at timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS contact_reservations_actives
  ON growth.contact_reservations (contact_key, attempted_at) WHERE etat <> 'released';

-- ─── Points de contact antérieurs ou extérieurs aux réservations ─
-- (relances R1/R2 parties avant G05, envois Growth). request_ref suit
-- la même dérivation que la réservation : une ligne déjà réservée
-- n'est jamais comptée deux fois.
CREATE TABLE IF NOT EXISTS growth.touchpoints (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  boutique_id text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  contact_key text NOT NULL CHECK (contact_key ~ '^[0-9a-f]{64}$'),
  finalite    text NOT NULL CHECK (finalite ~ '^[a-z0-9_.]+$'),
  request_ref text UNIQUE CHECK (request_ref IS NULL OR request_ref ~ '^[0-9a-f]{64}$'),
  sent_at     timestamptz NOT NULL,
  source      text NOT NULL CHECK (source ~ '^[a-z0-9_.:-]{1,60}$'),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS touchpoints_cle ON growth.touchpoints (contact_key, sent_at);

-- ─── Envois quotidiens agrégés (aucun destinataire) ─────────────
CREATE TABLE IF NOT EXISTS growth.email_daily (
  boutique_id text NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  jour        date NOT NULL,
  finalite    text NOT NULL CHECK (finalite ~ '^[a-z0-9_.]+$'),
  reserves    integer NOT NULL DEFAULT 0,
  envoyes     integer NOT NULL DEFAULT 0,
  liberes     integer NOT NULL DEFAULT 0,
  a_rapprocher integer NOT NULL DEFAULT 0,
  refus       jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (boutique_id, jour, finalite)
);

-- ─── Politique par finalité ─────────────────────────────────────
-- R1/R2 : notice + opposition (choix du propriétaire du 7 octobre
-- 2026, relances déjà en service). Finalités Growth : opt-in qualifié,
-- inactives. Toute modification passe par le back-office (journalisée).
INSERT INTO growth.settings (boutique_id, key, value, comment) VALUES
  ('sc', 'contact.politiques', '{
     "relance_panier_r1": {"actif": true,  "base": "opposition", "notice": "relance-panier-2026-10", "cadence": "relance_panier"},
     "relance_panier_r2": {"actif": true,  "base": "opposition", "notice": "relance-panier-2026-10", "cadence": "relance_panier", "suit": "relance_panier_r1"},
     "ret.rappel_reassort": {"actif": false, "base": "opt_in", "consentement": "email_commercial", "notice": null},
     "ret.reactivation":    {"actif": false, "base": "opt_in", "consentement": "email_commercial", "notice": null}
   }', 'Finalités commerciales C12 : base légale, notice et activation'),
  ('sc', 'contact.preuves', '{"accepter_historique": false, "newsletter_compte": false}',
   'Preuves d''inscription antérieures à G05 non qualifiées par défaut ; newsletter hors plafond')
ON CONFLICT DO NOTHING;

-- ─── Lecture du réglage en vigueur ──────────────────────────────
CREATE OR REPLACE FUNCTION growth.reglage(p_boutique text, p_cle text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = growth, pg_catalog AS $$
  SELECT value FROM growth.settings
  WHERE boutique_id = p_boutique AND key = p_cle AND valid_from <= now()
  ORDER BY version DESC LIMIT 1
$$;

-- ─── Évaluation commune (sans écriture) ─────────────────────────
-- Rend NULL si la sollicitation est permise, sinon le code de refus.
CREATE OR REPLACE FUNCTION growth.c12_evaluer(p_cle text, p_finalite text, p_at timestamptz)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = growth, pg_catalog AS $$
DECLARE
  pol jsonb; regle jsonb; plaf jsonb; preuves jsonb;
  local_at timestamp; h integer;
  n_semaine integer; n_mois integer;
  dernier_at timestamptz; dernier_fin text;
BEGIN
  IF p_cle IS NULL OR p_cle !~ '^[0-9a-f]{64}$' OR p_finalite IS NULL OR p_at IS NULL THEN
    RETURN 'refuse_entree';
  END IF;
  pol := growth.reglage('sc', 'contact.politiques');
  regle := pol -> p_finalite;
  IF regle IS NULL OR jsonb_typeof(regle) <> 'object' THEN RETURN 'refuse_finalite'; END IF;
  IF coalesce((regle ->> 'actif')::boolean, false) IS NOT TRUE THEN RETURN 'refuse_politique'; END IF;
  IF coalesce(regle ->> 'notice', '') = '' THEN RETURN 'refuse_politique'; END IF;

  IF EXISTS (SELECT 1 FROM growth.contact_oppositions o WHERE o.contact_key = p_cle) THEN
    RETURN 'refuse_opposition';
  END IF;

  IF regle ->> 'base' = 'opt_in' THEN
    preuves := coalesce(growth.reglage('sc', 'contact.preuves'), '{}'::jsonb);
    IF NOT EXISTS (
      SELECT 1 FROM growth.contact_consents c
      WHERE c.contact_key = p_cle AND c.consentement = regle ->> 'consentement'
        AND c.base = 'opt_in' AND c.withdrawn_at IS NULL
        AND c.granted_at <= p_at AND (c.expires_at IS NULL OR c.expires_at > p_at)
        AND (c.notice_version <> 'historique' OR coalesce((preuves ->> 'accepter_historique')::boolean, false))
    ) THEN
      RETURN 'refuse_base';
    END IF;
  ELSIF regle ->> 'base' IS DISTINCT FROM 'opposition' THEN
    RETURN 'refuse_politique';
  END IF;

  plaf := coalesce(growth.reglage('sc', 'contact.plafonds'), '{}'::jsonb);
  local_at := p_at AT TIME ZONE 'Europe/Paris';
  IF extract(isodow FROM local_at) = 7 AND NOT coalesce((plaf ->> 'dimanche')::boolean, false) THEN
    RETURN 'refuse_dimanche';
  END IF;
  h := extract(hour FROM local_at)::integer;
  IF h < coalesce((plaf ->> 'heure_min')::integer, 8) OR h >= coalesce((plaf ->> 'heure_max')::integer, 20) THEN
    RETURN 'refuse_horaire';
  END IF;

  -- Sollicitations comptées : réservations non libérées et points de
  -- contact qui ne doublonnent pas une réservation.
  WITH s AS (
    SELECT r.attempted_at AS t, r.finalite FROM growth.contact_reservations r
    WHERE r.contact_key = p_cle AND r.etat <> 'released'
    UNION ALL
    SELECT tp.sent_at, tp.finalite FROM growth.touchpoints tp
    WHERE tp.contact_key = p_cle
      AND (tp.request_ref IS NULL OR NOT EXISTS (
        SELECT 1 FROM growth.contact_reservations r2 WHERE r2.request_ref = tp.request_ref))
  )
  SELECT
    count(*) FILTER (WHERE t > p_at - interval '7 days' AND t <= p_at),
    count(*) FILTER (WHERE date_trunc('month', t AT TIME ZONE 'Europe/Paris') = date_trunc('month', local_at)),
    max(t) FILTER (WHERE t <= p_at)
  INTO n_semaine, n_mois, dernier_at FROM s;

  IF n_semaine >= coalesce((plaf ->> 'par_semaine')::integer, 2) THEN RETURN 'refuse_plafond_semaine'; END IF;
  IF n_mois >= coalesce((plaf ->> 'par_mois')::integer, 6) THEN RETURN 'refuse_plafond_mois'; END IF;

  IF dernier_at IS NOT NULL AND p_at - dernier_at < make_interval(hours => coalesce((plaf ->> 'ecart_heures')::integer, 48)) THEN
    SELECT x.finalite INTO dernier_fin FROM (
      SELECT r.attempted_at AS t, r.finalite FROM growth.contact_reservations r
      WHERE r.contact_key = p_cle AND r.etat <> 'released'
      UNION ALL
      SELECT tp.sent_at, tp.finalite FROM growth.touchpoints tp WHERE tp.contact_key = p_cle
    ) x WHERE x.t = dernier_at ORDER BY x.finalite LIMIT 1;
    -- Seule la cadence approuvée R1 → R2 échappe à l'écart minimal.
    IF NOT (regle ? 'suit' AND dernier_fin = regle ->> 'suit') THEN
      RETURN 'refuse_ecart';
    END IF;
  END IF;
  RETURN NULL;
END $$;

-- ─── RPC : réservation (C12) ────────────────────────────────────
CREATE OR REPLACE FUNCTION public.growth_reserver_sollicitation_v1(
  contact_key text, finalite text, attempted_at timestamptz, request_ref text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = growth, pg_catalog AS $$
#variable_conflict use_column
DECLARE
  v_cle text := growth_reserver_sollicitation_v1.contact_key;
  v_fin text := growth_reserver_sollicitation_v1.finalite;
  v_at  timestamptz := growth_reserver_sollicitation_v1.attempted_at;
  v_ref text := growth_reserver_sollicitation_v1.request_ref;
  existant growth.contact_reservations%ROWTYPE;
  v_refus text;
  nouvel_id uuid;
BEGIN
  IF v_cle IS NULL OR v_cle !~ '^[0-9a-f]{64}$' OR v_ref IS NULL OR v_ref !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('etat', 'refuse_entree', 'acquired', false, 'reservation_id', NULL);
  END IF;
  -- Horloge du serveur appelant : pas d'antidatage autour de la plage horaire.
  IF v_at IS NULL OR abs(extract(epoch FROM (v_at - now()))) > 300 THEN
    RETURN jsonb_build_object('etat', 'refuse_horloge', 'acquired', false, 'reservation_id', NULL);
  END IF;
  -- Un verrou par personne : deux flux concurrents ne prennent jamais
  -- la même dernière place. Pas de dimension boutique (plafonds communs).
  PERFORM pg_advisory_xact_lock(hashtextextended('growth.c12:' || v_cle, 0));

  SELECT * INTO existant FROM growth.contact_reservations r WHERE r.request_ref = v_ref;
  IF FOUND THEN
    RETURN jsonb_build_object('etat', existant.etat, 'acquired', false, 'reservation_id', NULL);
  END IF;

  v_refus := growth.c12_evaluer(v_cle, v_fin, v_at);
  IF v_refus IS NOT NULL THEN
    INSERT INTO growth.email_daily (boutique_id, jour, finalite, refus)
    VALUES ('sc', (now() AT TIME ZONE 'Europe/Paris')::date, CASE WHEN v_fin ~ '^[a-z0-9_.]{1,60}$' THEN v_fin ELSE 'inconnue' END, jsonb_build_object(v_refus, 1))
    ON CONFLICT ON CONSTRAINT email_daily_pkey DO UPDATE
      SET refus = growth.email_daily.refus || jsonb_build_object(v_refus, coalesce((growth.email_daily.refus ->> v_refus)::integer, 0) + 1);
    RETURN jsonb_build_object('etat', v_refus, 'acquired', false, 'reservation_id', NULL);
  END IF;

  INSERT INTO growth.contact_reservations (contact_key, finalite, request_ref, attempted_at)
  VALUES (v_cle, v_fin, v_ref, v_at)
  RETURNING id INTO nouvel_id;
  INSERT INTO growth.email_daily (boutique_id, jour, finalite, reserves)
  VALUES ('sc', (v_at AT TIME ZONE 'Europe/Paris')::date, v_fin, 1)
  ON CONFLICT ON CONSTRAINT email_daily_pkey DO UPDATE SET reserves = growth.email_daily.reserves + 1;
  RETURN jsonb_build_object('etat', 'reserved', 'acquired', true, 'reservation_id', nouvel_id);
END $$;

-- ─── RPC : confirmation (C12) ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.growth_confirmer_sollicitation_v1(reservation_id uuid, etat text)
RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = growth, pg_catalog AS $$
#variable_conflict use_column
DECLARE
  v_id  uuid := growth_confirmer_sollicitation_v1.reservation_id;
  v_cib text := growth_confirmer_sollicitation_v1.etat;
  r growth.contact_reservations%ROWTYPE;
  col text;
BEGIN
  IF v_id IS NULL OR v_cib IS NULL OR v_cib NOT IN ('sent', 'released', 'review') THEN RETURN false; END IF;
  SELECT * INTO r FROM growth.contact_reservations x WHERE x.id = v_id FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF r.etat = v_cib THEN RETURN true; END IF;
  IF NOT ((r.etat = 'reserved' AND v_cib IN ('sent', 'released', 'review'))
       OR (r.etat = 'review' AND v_cib IN ('sent', 'released'))) THEN
    RETURN false;
  END IF;
  UPDATE growth.contact_reservations x SET etat = v_cib, updated_at = now() WHERE x.id = v_id;
  col := CASE v_cib WHEN 'sent' THEN 'envoyes' WHEN 'released' THEN 'liberes' ELSE 'a_rapprocher' END;
  EXECUTE format('INSERT INTO growth.email_daily (boutique_id, jour, finalite, %1$I) VALUES ($1, $2, $3, 1)
                  ON CONFLICT ON CONSTRAINT email_daily_pkey DO UPDATE SET %1$I = growth.email_daily.%1$I + 1', col)
    USING r.boutique_id, (r.attempted_at AT TIME ZONE 'Europe/Paris')::date, r.finalite;
  RETURN true;
END $$;

-- ─── Consultation (lecture seule) ───────────────────────────────
CREATE OR REPLACE FUNCTION growth.peut_contacter(p_cle text, p_finalite text, p_at timestamptz DEFAULT now())
RETURNS jsonb LANGUAGE sql STABLE SET search_path = growth, pg_catalog AS $$
  SELECT jsonb_build_object('permis', r IS NULL, 'motif', r)
  FROM (SELECT growth.c12_evaluer(p_cle, p_finalite, p_at) AS r) x
$$;

-- ─── RFM et réapprovisionnement (agrégats, depuis v_paid_orders) ─
CREATE OR REPLACE VIEW growth.v_customer_rfm WITH (security_invoker = true) AS
WITH c AS (
  SELECT boutique_id, client_hash,
         count(*) AS commandes,
         min(created_at) AS premiere, max(created_at) AS derniere,
         sum(total) AS montant
  FROM growth.v_paid_orders
  WHERE client_hash IS NOT NULL AND canal = 'web'
  GROUP BY boutique_id, client_hash
)
SELECT boutique_id, client_hash, commandes, premiere, derniere, montant,
       (now()::date - derniere::date) AS recence_jours,
       ntile(5) OVER (PARTITION BY boutique_id ORDER BY derniere) AS r,
       ntile(5) OVER (PARTITION BY boutique_id ORDER BY commandes) AS f,
       ntile(5) OVER (PARTITION BY boutique_id ORDER BY montant) AS m
FROM c;

CREATE OR REPLACE VIEW growth.v_replenishment_profiles WITH (security_invoker = true) AS
WITH achats AS (
  SELECT DISTINCT ol.boutique_id, ol.client_hash, ol.product_id, ol.jour
  FROM growth.v_order_lines ol
  WHERE ol.client_hash IS NOT NULL AND ol.canal = 'web' AND ol.product_id IS NOT NULL
), ecarts AS (
  SELECT boutique_id, product_id,
         jour - lag(jour) OVER (PARTITION BY boutique_id, client_hash, product_id ORDER BY jour) AS jours
  FROM achats
)
SELECT boutique_id, product_id,
       count(jours) AS reachats,
       percentile_cont(0.5) WITHIN GROUP (ORDER BY jours) AS intervalle_median_jours
FROM ecarts WHERE jours IS NOT NULL AND jours > 0
GROUP BY boutique_id, product_id;

-- ─── Tâches de l'orchestrateur ──────────────────────────────────
INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority) VALUES
  ('sc', 'ret.sync_contacts', 'RET', 'daily', 150),
  ('sc', 'ret.analyse', 'RET', 'weekly:1', 160)
ON CONFLICT DO NOTHING;

-- ─── Droits : rien pour le public, service seul ─────────────────
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['contact_consents', 'contact_oppositions', 'contact_reservations', 'touchpoints', 'email_daily'] LOOP
    EXECUTE format('ALTER TABLE growth.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON growth.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON growth.%I TO service_role', t);
  END LOOP;
END $$;
REVOKE ALL ON growth.v_customer_rfm, growth.v_replenishment_profiles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_customer_rfm, growth.v_replenishment_profiles TO service_role;
REVOKE ALL ON FUNCTION growth.reglage(text, text), growth.c12_evaluer(text, text, timestamptz),
  growth.peut_contacter(text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION growth.reglage(text, text), growth.c12_evaluer(text, text, timestamptz),
  growth.peut_contacter(text, text, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.growth_reserver_sollicitation_v1(text, text, timestamptz, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.growth_confirmer_sollicitation_v1(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.growth_reserver_sollicitation_v1(text, text, timestamptz, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.growth_confirmer_sollicitation_v1(uuid, text) TO service_role;
