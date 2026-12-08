-- Retour arrière de 316 : decide_par revient à 'titulaire' et 'moteur' seulement.
-- Refusé tant qu'une décision « mcp:… » existe : elle ne passerait plus la
-- contrainte, et la ramener à 'titulaire' effacerait qui l'a demandée.
-- Les exporter, puis les traiter à la main, avant de l'exécuter.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM supply.decisions_opportunites WHERE decide_par LIKE 'mcp:%') THEN
    RAISE EXCEPTION 'Des décisions demandées par un assistant MCP (mcp:…) existent : les exporter avant le retour arrière';
  END IF;
END $$;

DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT con.conname
      FROM pg_constraint con
     WHERE con.conrelid = 'supply.decisions_opportunites'::regclass
       AND con.contype = 'c'
       AND pg_get_constraintdef(con.oid) LIKE '%decide_par%'
  LOOP
    EXECUTE format('ALTER TABLE supply.decisions_opportunites DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE supply.decisions_opportunites
  ADD CONSTRAINT decisions_opportunites_decide_par_check
  CHECK (decide_par IN ('titulaire', 'moteur'));
