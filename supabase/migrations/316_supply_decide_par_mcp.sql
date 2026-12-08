-- 316 : supply.decisions_opportunites.decide_par accepte l'auteur MCP « mcp:<libellé> ».
--
-- Depuis dc574df, POST /api/supply/opportunites enregistre l'auteur que rend
-- garde() : « titulaire » depuis le back-office, « mcp:<libellé> » quand la
-- requête vient du pont MCP (app_metadata.provider = 'mcp'). La 309 ne
-- permettait que 'titulaire' et 'moteur' : la décision demandée par un
-- assistant violait la contrainte et la route répondait 500 (contre-audit
-- Growth du 8/12).
--
-- Règle : 'titulaire', 'moteur', ou « mcp: » suivi d'au moins un caractère,
-- 60 caractères au plus (auteurDecision coupe à 60 ; libellé vide :
-- « mcp:inconnu »).
--
-- Rejouable : toute contrainte CHECK qui porte sur decide_par est remplacée
-- par celle-ci, quel que soit son nom. Les lignes existantes ('titulaire',
-- 'moteur') la respectent : aucune donnée n'est modifiée.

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
  CHECK (decide_par IN ('titulaire', 'moteur')
         OR (decide_par LIKE 'mcp:%' AND char_length(decide_par) BETWEEN 5 AND 60));
