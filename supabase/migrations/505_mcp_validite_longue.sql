-- 505 — MCP, point 2 (consigne du titulaire du 8/12) : validité des actions préparées.
-- Les actions sensibles gardent une validité courte (actions.validite_minutes, 2–60 min).
-- Les brouillons et propositions commerciales (types déclarés « validite: longue » dans le code,
-- dont l'exécuteur revérifie toutes les données à la confirmation) restent disponibles plusieurs
-- jours : nouveau réglage actions.validite_longue_heures, 72 h par défaut, 1–168 h (contrôle à l'écran).
-- Aucune table, aucun droit, aucune fonction : une seule ligne de réglage, jamais écrasée si elle existe.
BEGIN;

INSERT INTO mcp.reglages (cle, valeur, modifie_par) VALUES
  ('actions.validite_longue_heures', '72'::jsonb, 'migration 505')
ON CONFLICT (cle) DO NOTHING;

COMMIT;
