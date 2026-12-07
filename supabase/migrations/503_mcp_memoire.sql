-- ═══════════════════════════════════════════════════════════════════
-- MCP : mémoire opérationnelle partagée
--
-- Décisions prises, consignes durables, dossiers en cours et objectifs,
-- écrits par les assistants pour Kieron et Victoria, relus aux
-- conversations suivantes et par l'agent serveur.
--   · Une note s'écrit une fois. Elle ne se réécrit pas : on la clôt
--     (avec un motif) et on en écrit une autre. Jamais de suppression.
--   · Une note n'est JAMAIS une autorisation : seuls les réglages, les
--     profils et les autorisations permanentes autorisent une action.
--   · Les chiffres d'objectif ne sont pas recopiés : ils restent dans le
--     tableau de direction Supply.
-- ═══════════════════════════════════════════════════════════════════
BEGIN;

CREATE TABLE mcp.memoire (
  id             bigserial PRIMARY KEY,
  nature         text NOT NULL CHECK (nature IN ('decision', 'consigne', 'dossier', 'objectif')),
  sujet          text NOT NULL CHECK (length(sujet) BETWEEN 3 AND 120),
  contenu        text NOT NULL CHECK (length(contenu) BETWEEN 3 AND 2000),
  echeance       date,
  user_id        uuid NOT NULL,
  client_id      text CHECK (length(client_id) <= 120),
  assistant      text CHECK (length(assistant) <= 40),
  cree_le        timestamptz NOT NULL DEFAULT now(),
  clos_le        timestamptz,
  clos_par       uuid,
  motif_cloture  text CHECK (length(motif_cloture) <= 300),
  CHECK ((clos_le IS NULL) = (clos_par IS NULL))
);
CREATE INDEX memoire_ouvertes_idx ON mcp.memoire (nature, cree_le DESC) WHERE clos_le IS NULL;

-- Écrite une fois : seule la clôture change, une seule fois.
CREATE FUNCTION mcp.memoire_figee() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (NEW.id, NEW.nature, NEW.sujet, NEW.contenu, NEW.echeance, NEW.user_id, NEW.client_id, NEW.assistant, NEW.cree_le)
     IS DISTINCT FROM (OLD.id, OLD.nature, OLD.sujet, OLD.contenu, OLD.echeance, OLD.user_id, OLD.client_id, OLD.assistant, OLD.cree_le) THEN
    RAISE EXCEPTION 'mémoire MCP : une note ne se réécrit pas (la clore et en écrire une autre)';
  END IF;
  IF OLD.clos_le IS NOT NULL THEN
    RAISE EXCEPTION 'mémoire MCP : note déjà close';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER memoire_figee BEFORE UPDATE ON mcp.memoire FOR EACH ROW EXECUTE FUNCTION mcp.memoire_figee();

ALTER TABLE mcp.memoire ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mcp.memoire FROM PUBLIC, anon, authenticated;
REVOKE ALL ON SEQUENCE mcp.memoire_id_seq FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION mcp.memoire_figee() FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON mcp.memoire TO service_role;
GRANT USAGE ON SEQUENCE mcp.memoire_id_seq TO service_role;
REVOKE TRUNCATE, DELETE ON mcp.memoire FROM service_role;

INSERT INTO mcp.reglages (cle, valeur, modifie_par) VALUES
  ('memoire.max_jour', '20'::jsonb, 'migration 503')   -- notes écrites par personne et par 24 h
ON CONFLICT (cle) DO NOTHING;

COMMIT;
