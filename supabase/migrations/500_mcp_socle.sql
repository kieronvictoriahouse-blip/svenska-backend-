-- ═══════════════════════════════════════════════════════════════════
-- 500 — MCP « AI Control Center » : socle d'accès des assistants IA
--
-- Schéma privé « mcp » : clé de service seulement (comme growth et
-- supply). anon et authenticated n'y ont aucun droit, RLS active sans
-- politique. Aucune donnée métier ici : seulement qui peut appeler quel
-- outil, les jetons (hachés), le journal et les actions à confirmer.
--
-- Rien n'est ouvert par défaut : aucun profil n'existe, l'exécution est
-- coupée (execution.active = false) et le serveur ne répond que si
-- MCP_ACTIF=1 est posé sur le déploiement.
-- Retour arrière : supabase/rollback/500_mcp_socle_down.sql
-- ═══════════════════════════════════════════════════════════════════
BEGIN;

CREATE SCHEMA IF NOT EXISTS mcp;
REVOKE ALL ON SCHEMA mcp FROM PUBLIC;
REVOKE ALL ON SCHEMA mcp FROM anon, authenticated;
GRANT USAGE ON SCHEMA mcp TO service_role;

-- ── Réglages (arrêt d'urgence, limites, exécution) ──────────────────
CREATE TABLE mcp.reglages (
  cle         text PRIMARY KEY CHECK (cle ~ '^[a-z][a-z0-9_.]{1,79}$'),
  valeur      jsonb NOT NULL,
  modifie_par text,
  modifie_le  timestamptz NOT NULL DEFAULT now()
);
INSERT INTO mcp.reglages (cle, valeur, modifie_par) VALUES
  ('arret_urgence',             'false'::jsonb, 'migration 500'),
  ('execution.active',          'false'::jsonb, 'migration 500'),
  ('limite.appels_minute',      '10'::jsonb,    'migration 500'),
  ('limite.appels_jour',        '60'::jsonb,    'migration 500'),
  ('limite.octets_reponse',     '40000'::jsonb, 'migration 500'),
  ('actions.validite_minutes',  '15'::jsonb,    'migration 500'),
  ('journal.conservation_jours','400'::jsonb,   'migration 500');

-- ── Profils : un compte admin Supabase = une personne ───────────────
CREATE TABLE mcp.profils (
  user_id          uuid PRIMARY KEY,
  libelle          text NOT NULL CHECK (length(libelle) BETWEEN 1 AND 40),
  email_masque     text,
  niveau_max       smallint NOT NULL DEFAULT 1 CHECK (niveau_max BETWEEN 0 AND 4),
  domaines         text[] NOT NULL DEFAULT ARRAY['direction','commandes','catalogue','stocks','achats','croissance','marche','conversion','infra','actions']::text[],  -- 'finance' jamais par défaut : ajouté à la main, profil par profil
  outils_interdits text[] NOT NULL DEFAULT '{}'::text[],
  actif            boolean NOT NULL DEFAULT false,
  cree_le          timestamptz NOT NULL DEFAULT now(),
  modifie_le       timestamptz NOT NULL DEFAULT now(),
  modifie_par      text
);

-- ── Clients OAuth (Claude, ChatGPT, jetons personnels) ──────────────
CREATE TABLE mcp.clients (
  client_id      text PRIMARY KEY CHECK (length(client_id) BETWEEN 8 AND 300),
  type           text NOT NULL CHECK (type IN ('dcr', 'cimd', 'jeton_personnel')),
  nom            text NOT NULL CHECK (length(nom) BETWEEN 1 AND 120),
  assistant      text NOT NULL DEFAULT 'autre' CHECK (assistant IN ('claude', 'chatgpt', 'autre')),
  redirect_uris  text[] NOT NULL DEFAULT '{}'::text[],
  niveau_max     smallint NOT NULL DEFAULT 4 CHECK (niveau_max BETWEEN 0 AND 4),
  secret_empreinte text CHECK (secret_empreinte IS NULL OR secret_empreinte ~ '^[0-9a-f]{64}$'),
  revoque_le     timestamptz,
  cree_le        timestamptz NOT NULL DEFAULT now(),
  dernier_usage_le timestamptz
);

-- ── Demandes d'autorisation en cours (écran de consentement) ───────
CREATE TABLE mcp.demandes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id       text NOT NULL REFERENCES mcp.clients(client_id) ON DELETE CASCADE,
  redirect_uri    text NOT NULL,
  code_challenge  text NOT NULL CHECK (code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  scope           text NOT NULL,
  state           text CHECK (state IS NULL OR length(state) <= 500),
  resource        text NOT NULL,
  expire_le       timestamptz NOT NULL,
  traitee_le      timestamptz,
  cree_le         timestamptz NOT NULL DEFAULT now()
);

-- ── Codes d'autorisation (usage unique, hachés) ─────────────────────
CREATE TABLE mcp.codes (
  empreinte       text PRIMARY KEY CHECK (empreinte ~ '^[0-9a-f]{64}$'),
  client_id       text NOT NULL REFERENCES mcp.clients(client_id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES mcp.profils(user_id) ON DELETE CASCADE,
  redirect_uri    text NOT NULL,
  code_challenge  text NOT NULL,
  scope           text NOT NULL,
  resource        text NOT NULL,
  expire_le       timestamptz NOT NULL,
  utilise_le      timestamptz,
  famille         uuid,                  -- jetons nés de ce code (révoqués si le code est rejoué)
  cree_le         timestamptz NOT NULL DEFAULT now()
);

-- ── Jetons (accès, rafraîchissement, personnel), hachés ─────────────
CREATE TABLE mcp.jetons (
  empreinte       text PRIMARY KEY CHECK (empreinte ~ '^[0-9a-f]{64}$'),
  famille         uuid NOT NULL,
  nature          text NOT NULL CHECK (nature IN ('acces', 'rafraichissement', 'personnel')),
  client_id       text NOT NULL REFERENCES mcp.clients(client_id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES mcp.profils(user_id) ON DELETE CASCADE,
  scope           text NOT NULL,
  resource        text NOT NULL,
  expire_le       timestamptz NOT NULL,
  revoque_le      timestamptz,
  revoque_motif   text,
  utilise_le      timestamptz,           -- rafraîchissement : consommé (rotation)
  dernier_usage_le timestamptz,
  cree_le         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jetons_famille_idx ON mcp.jetons (famille);
CREATE INDEX jetons_user_idx ON mcp.jetons (user_id, client_id);

-- ── Outils désactivés à chaud ───────────────────────────────────────
CREATE TABLE mcp.outils (
  nom         text PRIMARY KEY CHECK (nom ~ '^[a-z][a-z0-9_]{2,63}$'),
  actif       boolean NOT NULL DEFAULT true,
  motif       text,
  modifie_par text,
  modifie_le  timestamptz NOT NULL DEFAULT now()
);

-- ── Journal des appels (ajout seul) ─────────────────────────────────
CREATE TABLE mcp.journal (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  le          timestamptz NOT NULL DEFAULT now(),
  user_id     uuid,
  client_id   text,
  methode     text NOT NULL CHECK (length(methode) <= 60),
  outil       text CHECK (outil IS NULL OR length(outil) <= 64),
  niveau      smallint,
  resultat    text NOT NULL CHECK (resultat IN ('ok', 'refuse', 'erreur', 'limite', 'arret', 'invalide')),
  duree_ms    integer,
  octets      integer,
  detail      text CHECK (detail IS NULL OR length(detail) <= 300),
  action_id   uuid
);
CREATE INDEX journal_le_idx ON mcp.journal (le DESC);
CREATE INDEX journal_user_idx ON mcp.journal (user_id, le DESC);

CREATE FUNCTION mcp.journal_ajout_seul() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Seule la purge de conservation peut supprimer (variable de session posée par mcp.purger_journal).
  IF TG_OP = 'DELETE' AND current_setting('mcp.purge', true) = 'oui' THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'mcp.journal est en ajout seul';
END $$;
CREATE TRIGGER journal_ajout_seul BEFORE UPDATE OR DELETE ON mcp.journal
  FOR EACH ROW EXECUTE FUNCTION mcp.journal_ajout_seul();
CREATE TRIGGER journal_sans_troncature BEFORE TRUNCATE ON mcp.journal
  FOR EACH STATEMENT EXECUTE FUNCTION mcp.journal_ajout_seul();

-- Purge de conservation (appelée à la main ou par une tâche existante ; aucune nouvelle tâche planifiée).
CREATE FUNCTION mcp.purger_journal(p_jours integer) RETURNS integer LANGUAGE plpgsql
SECURITY DEFINER SET search_path = mcp, pg_temp AS $$
DECLARE n integer;
BEGIN
  IF p_jours IS NULL OR p_jours < 90 THEN RAISE EXCEPTION 'conservation minimale : 90 jours'; END IF;
  PERFORM set_config('mcp.purge', 'oui', true);
  DELETE FROM mcp.journal WHERE le < now() - make_interval(days => p_jours);
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('mcp.purge', 'non', true);
  RETURN n;
END $$;

-- ── Actions préparées, à confirmer (deux étapes) ────────────────────
CREATE TABLE mcp.actions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type            text NOT NULL CHECK (type ~ '^[a-z][a-z0-9_.]{2,63}$'),
  niveau          smallint NOT NULL CHECK (niveau BETWEEN 3 AND 4),
  params          jsonb NOT NULL,
  empreinte       text NOT NULL CHECK (empreinte ~ '^[0-9a-f]{64}$'),
  resume          text NOT NULL CHECK (length(resume) <= 1000),
  consequences    jsonb NOT NULL DEFAULT '[]'::jsonb,
  montant_minor   bigint,
  devise          text,
  version_objet   text,
  user_id         uuid NOT NULL REFERENCES mcp.profils(user_id) ON DELETE CASCADE,
  client_id       text NOT NULL,
  statut          text NOT NULL DEFAULT 'en_attente'
                  CHECK (statut IN ('en_attente', 'en_cours', 'executee', 'echec', 'annulee', 'expiree')),
  cree_le         timestamptz NOT NULL DEFAULT now(),
  expire_le       timestamptz NOT NULL,
  confirme_le     timestamptz,
  confirme_par    uuid,
  canal           text CHECK (canal IS NULL OR canal IN ('back_office', 'conversation')),
  execute_le      timestamptz,
  resultat        jsonb,
  erreur          text CHECK (erreur IS NULL OR length(erreur) <= 500),
  cle_idempotence text UNIQUE CHECK (cle_idempotence IS NULL OR length(cle_idempotence) BETWEEN 8 AND 120)
);
CREATE INDEX actions_statut_idx ON mcp.actions (statut, cree_le DESC);

-- Une action confirmée ou terminée ne change plus de paramètres.
CREATE FUNCTION mcp.actions_figees() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.params IS DISTINCT FROM OLD.params OR NEW.empreinte IS DISTINCT FROM OLD.empreinte
     OR NEW.type IS DISTINCT FROM OLD.type OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.montant_minor IS DISTINCT FROM OLD.montant_minor OR NEW.cree_le IS DISTINCT FROM OLD.cree_le
     OR NEW.expire_le IS DISTINCT FROM OLD.expire_le THEN
    RAISE EXCEPTION 'action figée : paramètres non modifiables';
  END IF;
  IF OLD.statut IN ('executee', 'echec', 'annulee', 'expiree') THEN
    RAISE EXCEPTION 'action terminée : statut définitif';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER actions_figees BEFORE UPDATE ON mcp.actions FOR EACH ROW EXECUTE FUNCTION mcp.actions_figees();

CREATE INDEX actions_empreinte_idx ON mcp.actions (empreinte, statut);

-- Prise de l'action pour exécution : une seule fois, par la bonne personne, avant expiration.
-- Jamais deux fois la même action réelle (I5) : sous un verrou sur l'empreinte, la prise est refusée
-- (zéro ligne) si une AUTRE action de même empreinte est en cours, ou exécutée depuis moins de 60 minutes,
-- quel que soit l'assistant ou la clé d'idempotence qui l'a préparée. Une action restée « en cours »
-- après un arrêt brutal (délai dépassé, redéploiement) ne bloque ses jumelles que 15 minutes ; elle-même
-- n'est jamais reprise.
CREATE FUNCTION mcp.prendre_action(p_id uuid, p_empreinte text, p_par uuid, p_canal text)
RETURNS SETOF mcp.actions LANGUAGE plpgsql AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(p_empreinte, 0));
  IF EXISTS (
    SELECT 1 FROM mcp.actions
     WHERE empreinte = p_empreinte AND id <> p_id
       AND ((statut = 'en_cours' AND confirme_le > now() - interval '15 minutes')
            OR (statut = 'executee' AND execute_le > now() - interval '60 minutes'))
  ) THEN
    RETURN;
  END IF;
  RETURN QUERY
    UPDATE mcp.actions
       SET statut = 'en_cours', confirme_le = now(), confirme_par = p_par, canal = p_canal
     WHERE id = p_id AND statut = 'en_attente' AND empreinte = p_empreinte AND expire_le > now()
    RETURNING *;
END $$;

-- ── Propositions (niveau 2 : brouillons internes, jamais publiés) ───
CREATE TABLE mcp.propositions (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type       text NOT NULL CHECK (type ~ '^[a-z][a-z0-9_.]{2,63}$'),
  titre      text NOT NULL CHECK (length(titre) BETWEEN 1 AND 200),
  contenu    jsonb NOT NULL,
  user_id    uuid NOT NULL REFERENCES mcp.profils(user_id) ON DELETE CASCADE,
  client_id  text NOT NULL,
  statut     text NOT NULL DEFAULT 'proposee' CHECK (statut IN ('proposee', 'retenue', 'ecartee')),
  cree_le    timestamptz NOT NULL DEFAULT now(),
  decide_le  timestamptz
);
CREATE INDEX propositions_cree_idx ON mcp.propositions (cree_le DESC);

-- ── Compteurs de limitation (fenêtres glissantes simples) ───────────
CREATE TABLE mcp.compteurs (
  cle      text NOT NULL CHECK (length(cle) <= 120),
  fenetre  timestamptz NOT NULL,
  n        integer NOT NULL DEFAULT 0,
  PRIMARY KEY (cle, fenetre)
);
CREATE INDEX compteurs_fenetre_idx ON mcp.compteurs (fenetre);

-- Compte un appel et dit s'il reste sous la limite (atomique).
CREATE FUNCTION mcp.compter(p_cle text, p_secondes integer, p_limite integer) RETURNS boolean LANGUAGE plpgsql AS $$
DECLARE f timestamptz; total integer;
BEGIN
  IF p_secondes < 1 OR p_limite < 1 THEN RAISE EXCEPTION 'limite invalide'; END IF;
  f := to_timestamp(floor(extract(epoch FROM now()) / p_secondes) * p_secondes);
  INSERT INTO mcp.compteurs AS c (cle, fenetre, n) VALUES (p_cle, f, 1)
    ON CONFLICT (cle, fenetre) DO UPDATE SET n = c.n + 1
    RETURNING n INTO total;
  IF random() < 0.01 THEN DELETE FROM mcp.compteurs WHERE fenetre < now() - interval '2 days'; END IF;
  RETURN total <= p_limite;
END $$;

-- ── Droits : clé de service seulement ───────────────────────────────
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'mcp' LOOP
    EXECUTE format('ALTER TABLE mcp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON mcp.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON mcp.%I TO service_role', t);
  END LOOP;
END $$;
-- Suppression permise seulement là où elle a un sens (jamais sur le journal ni les actions).
GRANT DELETE ON mcp.demandes, mcp.codes, mcp.compteurs, mcp.outils TO service_role;
REVOKE UPDATE ON mcp.journal FROM service_role;
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA mcp FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON ALL FUNCTIONS IN SCHEMA mcp FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION mcp.compter(text, integer, integer), mcp.prendre_action(uuid, text, uuid, text),
  mcp.purger_journal(integer) TO service_role;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA mcp TO service_role;

COMMIT;
