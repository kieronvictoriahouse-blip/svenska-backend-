-- ═══════════════════════════════════════════════════════════════
-- Supply & Financial Engine dans l'orchestrateur Growth (moteur SUP)
--
-- Déclare le moteur SUP et ses 10 tâches (lignesJobsGrowth() de
-- lib/supply/interfaces/orchestrateur.ts), TOUT DÉSACTIVÉ :
-- · moteur SUP : enabled = false, simulation = true ;
-- · tâches : enabled = false.
-- Rien ne tourne tant que le titulaire n'a pas validé le déploiement de
-- Supply. L'activation se fait ensuite dans l'ordre : moteur en
-- simulation (calcul sans écriture), puis tâches, puis simulation coupée.
--
-- Priorités 400–490 : après PIE (300–330), avant l'indexation Google
-- (850) et l'exécution des opportunités (900). Le budget de temps du
-- passage quotidien est partagé : voir le rapport Growth du 7/12.
-- Prérequis à l'exécution (pas à cette migration) : schéma supply
-- (migrations 300–309, et 312 pour la banque et la comptabilité importées)
-- appliqué et exposé à l'API. Sans 312, rapprochement_compta et la
-- trésorerie lisent « vide » sans échouer.
-- ═══════════════════════════════════════════════════════════════

INSERT INTO growth.engines (boutique_id, code, label, level, max_level, enabled, simulation, paused_reason)
VALUES ('sc', 'SUP', 'Supply & Finance', 1, 2, false, true, 'En attente de la validation du titulaire')
ON CONFLICT DO NOTHING;

INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority, enabled) VALUES
  ('sc', 'supply.stripe_lecture',      'SUP', 'daily',    400, false),
  ('sc', 'supply.prix_fournisseurs',   'SUP', 'daily',    405, false),
  ('sc', 'supply.disponibilite',       'SUP', 'daily',    410, false),
  ('sc', 'supply.scenarios_demande',   'SUP', 'daily',    420, false),
  ('sc', 'supply.economie_lignes',     'SUP', 'daily',    425, false),
  ('sc', 'supply.faits_et_anomalies',  'SUP', 'daily',    430, false),
  ('sc', 'supply.rapprochement_compta', 'SUP', 'daily',   435, false),
  ('sc', 'supply.tresorerie',          'SUP', 'daily',    440, false),
  ('sc', 'supply.erreurs_prevision',   'SUP', 'weekly:1', 450, false),
  ('sc', 'supply.bloc_rapport_matin',  'SUP', 'daily',    490, false)
ON CONFLICT DO NOTHING;
