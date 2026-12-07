-- 20261207220000_conversion_mie_synthese.sql — MIE : synthèse hebdomadaire
-- des propositions ouvertes (src/lib/growth/marche/synthese.ts, tâche
-- mie.synthese, le lundi après mie.detection).
--
-- Une ligne par boutique et par semaine (lundi). Le texte calculé y est
-- toujours écrit ; « ia » seulement quand la passerelle IA commune a
-- rédigé et que la sortie a passé le contrôle des chiffres.
-- Aucune donnée personnelle, aucun prix, coût ni marge : nature de la
-- proposition, sujet public, niveaux de demande et de confiance, sources.
--
-- Droits : retirés à tous, service_role compris (droits par défaut de
-- Supabase), puis lecture et écriture seulement ; pas d'effacement (le
-- retour arrière supprime la table entière).
--
-- Tâche créée désactivée, comme les autres tâches MIE (107, 116, 118) :
-- activation après un premier passage manuel vérifié. L'IA ne sert que si
-- le titulaire l'a activée (ia.actif) et que MIE est au niveau 2.
BEGIN;

CREATE TABLE IF NOT EXISTS growth.mie_syntheses (
  boutique_id text          NOT NULL DEFAULT 'sc' REFERENCES public.boutiques(code),
  semaine     date          NOT NULL CHECK (extract(isodow FROM semaine) = 1),
  genere_le   timestamptz   NOT NULL DEFAULT now(),
  source      text          NOT NULL CHECK (source IN ('ia', 'modele')),
  modele      text          CHECK (modele IS NULL OR char_length(modele) BETWEEN 1 AND 80),
  cout_usd    numeric(10,6) NOT NULL DEFAULT 0 CHECK (cout_usd >= 0),
  usage_id    bigint,
  motif       text          CHECK (motif IS NULL OR char_length(motif) <= 300),
  texte       text          NOT NULL CHECK (char_length(texte) BETWEEN 1 AND 8000),
  priorites   jsonb         NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(priorites) = 'array'),
  faits       jsonb         NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(faits) = 'object'),
  PRIMARY KEY (boutique_id, semaine),
  -- Une synthèse de l'IA porte son modèle ; une synthèse calculée n'en a pas.
  CONSTRAINT mie_syntheses_modele_si_ia CHECK ((source = 'ia') = (modele IS NOT NULL))
);
ALTER TABLE growth.mie_syntheses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON growth.mie_syntheses FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON growth.mie_syntheses TO service_role;

INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority, enabled) VALUES
  ('sc', 'mie.synthese', 'MIE', 'weekly:1', 398, false)
ON CONFLICT DO NOTHING;

COMMIT;
