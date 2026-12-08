-- ═══════════════════════════════════════════════════════════════════
-- MCP, lot 3 : agent opérationnel permanent (orchestrateur serveur)
--
-- L'agent tourne dans le passage quotidien de Growth (aucun cron ni
-- service en plus), comme un moteur « AGT » :
--   · il observe (mêmes lectures que les outils MCP, sans finance) ;
--   · il garde en mémoire chaque signal (apparu, toujours là, résolu) ;
--   · il prend les initiatives couvertes par une autorisation permanente
--     donnée à « Agent serveur » (lot 2), rien d'autre ;
--   · il écrit le rapport quotidien et l'envoie aux administrateurs MCP.
--
-- TOUT EST ÉTEINT : moteur AGT désactivé et en simulation, tâche
-- désactivée. En simulation, l'agent calcule et enregistre le rapport
-- (« ce qu'il aurait fait ») sans rien envoyer ni exécuter.
-- ═══════════════════════════════════════════════════════════════════
BEGIN;

-- Mémoire : un signal par clé stable (ex. commande_non_expediee:SD-0240).
CREATE TABLE mcp.agent_signaux (
  cle          text PRIMARY KEY CHECK (length(cle) BETWEEN 3 AND 200),
  type         text NOT NULL CHECK (type ~ '^[a-z][a-z0-9_]{1,40}$'),
  gravite      smallint NOT NULL CHECK (gravite BETWEEN 0 AND 4),
  libelle      text NOT NULL CHECK (length(libelle) <= 300),
  source       text NOT NULL CHECK (length(source) <= 80),
  vu_premiere  timestamptz NOT NULL DEFAULT now(),
  vu_derniere  timestamptz NOT NULL DEFAULT now(),
  resolu_le    timestamptz
);
CREATE INDEX agent_signaux_ouverts_idx ON mcp.agent_signaux (gravite, vu_premiere) WHERE resolu_le IS NULL;

-- Rapport quotidien : un par jour (heure de Paris), contenu figé une fois envoyé.
CREATE TABLE mcp.agent_rapports (
  jour         date PRIMARY KEY,
  mode         text NOT NULL CHECK (mode IN ('simulation', 'reel')),
  contenu      jsonb NOT NULL,
  cree_le      timestamptz NOT NULL DEFAULT now(),
  envoye_le    timestamptz,
  destinataires smallint NOT NULL DEFAULT 0 CHECK (destinataires BETWEEN 0 AND 10)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['agent_signaux', 'agent_rapports'] LOOP
    EXECUTE format('ALTER TABLE mcp.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON mcp.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON mcp.%I TO service_role', t);
    EXECUTE format('REVOKE TRUNCATE, DELETE ON mcp.%I FROM service_role', t);
  END LOOP;
END $$;

INSERT INTO mcp.reglages (cle, valeur, modifie_par) VALUES
  ('agent.retard_jours_ouvres', '2'::jsonb, 'migration 502'),   -- jours ouvrés, fériés français exclus (Supply)
  ('agent.envois_max_cycle', '10'::jsonb,   'migration 502'),
  ('agent.rapport_email',    'true'::jsonb, 'migration 502')
ON CONFLICT (cle) DO NOTHING;

-- Moteur AGT et sa tâche dans l'orchestrateur Growth : éteints.
-- Priorité 950 : après tous les moteurs (l'agent lit leurs résultats du jour).
INSERT INTO growth.engines (boutique_id, code, label, level, max_level, enabled, simulation, paused_reason)
VALUES ('sc', 'AGT', 'Agent opérationnel (MCP)', 1, 2, false, true, 'En attente de la validation du titulaire')
ON CONFLICT DO NOTHING;

INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority, enabled) VALUES
  ('sc', 'mcp.agent_cycle', 'AGT', 'daily', 950, false)
ON CONFLICT DO NOTHING;

COMMIT;
