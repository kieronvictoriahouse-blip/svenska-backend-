-- ═══════════════════════════════════════════════════════════════════
-- MCP, lot 2 : autorisations permanentes (délégation D2)
--
-- Une autorisation laisse un type d'action précis s'exécuter sans
-- confirmation unitaire, au nom de la personne qui l'a donnée, dans ses
-- bornes : catégories, assistants, plafond par jour, montant maximal,
-- date d'expiration. Elle se révoque d'un clic et ne se « dé-révoque »
-- jamais (on en crée une nouvelle). Les mêmes coupe-circuits que les
-- confirmations s'appliquent (arrêt d'urgence, execution.active).
--
-- Rien n'est créé ici : aucune autorisation n'existe tant que le
-- titulaire n'en donne pas une depuis le back-office.
-- ═══════════════════════════════════════════════════════════════════
BEGIN;

-- Les actions exécutées sous autorisation portent le canal « politique ».
ALTER TABLE mcp.actions DROP CONSTRAINT IF EXISTS actions_canal_check;
ALTER TABLE mcp.actions ADD CONSTRAINT actions_canal_check
  CHECK (canal IS NULL OR canal IN ('back_office', 'conversation', 'politique'));

CREATE TABLE mcp.politiques (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type_action       text NOT NULL CHECK (type_action ~ '^[a-z][a-z0-9_.]{2,63}$'),
  categories        text[] NOT NULL DEFAULT '{}' CHECK (cardinality(categories) <= 20),
  user_id           uuid NOT NULL REFERENCES mcp.profils(user_id) ON DELETE CASCADE,
  assistants        text[] NOT NULL CHECK (cardinality(assistants) BETWEEN 1 AND 4
                    AND assistants <@ ARRAY['claude', 'chatgpt', 'serveur', 'autre']::text[]),
  canal             text NOT NULL CHECK (canal IN ('operationnel', 'commercial')),
  plafond_jour      integer NOT NULL CHECK (plafond_jour BETWEEN 1 AND 200),
  montant_max_minor bigint CHECK (montant_max_minor IS NULL OR montant_max_minor >= 0),
  expire_le         timestamptz NOT NULL,
  note              text CHECK (note IS NULL OR length(note) <= 300),
  cree_le           timestamptz NOT NULL DEFAULT now(),
  cree_par          text NOT NULL CHECK (length(cree_par) <= 120),
  revoque_le        timestamptz,
  revoque_par       text CHECK (revoque_par IS NULL OR length(revoque_par) <= 120),
  CHECK (expire_le > cree_le AND expire_le <= cree_le + interval '366 days')
);
CREATE INDEX politiques_lecture_idx ON mcp.politiques (user_id, type_action) WHERE revoque_le IS NULL;

-- Une autorisation ne change jamais : seule sa révocation (une fois) est permise.
CREATE FUNCTION mcp.politiques_figees() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.revoque_le IS NOT NULL THEN
    RAISE EXCEPTION 'autorisation révoquée : définitive';
  END IF;
  IF (to_jsonb(NEW) - 'revoque_le' - 'revoque_par') IS DISTINCT FROM (to_jsonb(OLD) - 'revoque_le' - 'revoque_par') THEN
    RAISE EXCEPTION 'autorisation figée : la révoquer et en donner une nouvelle';
  END IF;
  IF NEW.revoque_le IS NULL THEN
    RAISE EXCEPTION 'seule la révocation est permise';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER politiques_figees BEFORE UPDATE ON mcp.politiques FOR EACH ROW EXECUTE FUNCTION mcp.politiques_figees();

ALTER TABLE mcp.politiques ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON mcp.politiques FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON mcp.politiques TO service_role;
REVOKE TRUNCATE, DELETE ON mcp.politiques FROM service_role;
REVOKE ALL ON FUNCTION mcp.politiques_figees() FROM PUBLIC, anon, authenticated;

-- Interrupteur général des autorisations (en plus de execution.active).
-- Il naît COUPÉ (MCP-01) : un administrateur l'allume dans /admin/mcp.
INSERT INTO mcp.reglages (cle, valeur, modifie_par) VALUES
  ('politiques.actives', 'false'::jsonb, 'migration 501')
ON CONFLICT (cle) DO NOTHING;

COMMIT;
