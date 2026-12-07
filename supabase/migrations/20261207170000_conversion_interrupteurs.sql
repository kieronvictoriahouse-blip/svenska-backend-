-- 20261207170000_conversion_interrupteurs.sql — Conversion Engine, double clé
-- (CONVERSION_FEATURE_FLAGS.md, « Activation progressive depuis le back-office »).
--
-- Clé 1, technique : la variable d'environnement posée par Growth (inchangée).
-- Clé 2, commerciale : l'interrupteur ci-dessous, posé depuis le back-office,
-- journalisé (auteur, date, motif). Une fonction n'est active que si les deux
-- clés le sont ; table absente, ligne absente ou erreur de lecture = éteint.
--
-- Aucune donnée personnelle : l'auteur est l'identifiant (uuid) du compte
-- administrateur, jamais son adresse e-mail (le journal ne s'efface pas).
-- Aucune fonction n'est allumée par cette migration : la table naît vide.
--
-- Droits (contre-audit Supply du 07/12/2026) : Supabase donne par défaut
-- TOUS les droits sur chaque nouvelle table de public à anon, authenticated
-- ET service_role (ALTER DEFAULT PRIVILEGES). On les retire donc aussi à
-- service_role avant de rendre le strict nécessaire, et TRUNCATE (qui ne
-- déclenche aucun déclencheur par ligne) est refusé par un déclencheur
-- d'instruction, même pour le propriétaire.
BEGIN;

CREATE TABLE IF NOT EXISTS public.conversion_interrupteurs (
  boutique_id  text        NOT NULL CHECK (boutique_id ~ '^[a-z]{2,8}$'),
  -- Codes du registre (src/lib/conversion/drapeaux.ts), sans « recette »
  -- (interdite) ni les fonctions déjà en service (paniers conformes) :
  -- un test garde cette liste alignée sur le registre.
  code         text        NOT NULL CHECK (code IN ('achat_direct', 'tentatives_checkout', 'file_paiement',
                                                    'recu_durable', 'racheter', 'mesure_recu', 'enregistrement_panier',
                                                    'reprise_relances', 'offres', 'offres_livraison', 'lecture_growth')),
  actif        boolean     NOT NULL DEFAULT false,
  motif        text        CHECK (motif IS NULL OR char_length(motif) <= 500),
  -- Décision du registre au moment d'allumer : si elle change ensuite,
  -- l'interrupteur reste sans effet tant qu'on ne le rallume pas.
  decision     text        CHECK (decision IS NULL OR decision IN ('go', 'go_conditions')),
  modifie_par  text        NOT NULL CHECK (char_length(modifie_par) BETWEEN 1 AND 200),
  modifie_le   timestamptz NOT NULL DEFAULT now(),
  -- Allumer exige un motif écrit et une décision GO ; éteindre, jamais.
  CONSTRAINT conversion_interrupteurs_motif_requis CHECK (NOT actif OR char_length(btrim(coalesce(motif, ''))) >= 10),
  CONSTRAINT conversion_interrupteurs_decision_requise CHECK (NOT actif OR decision IS NOT NULL),
  PRIMARY KEY (boutique_id, code)
);
ALTER TABLE public.conversion_interrupteurs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.conversion_interrupteurs FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.conversion_interrupteurs TO service_role;

-- Journal : une ligne par changement, jamais modifiée ni effacée.
CREATE TABLE IF NOT EXISTS public.conversion_interrupteurs_journal (
  id           bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id  text        NOT NULL,
  code         text        NOT NULL,
  actif        boolean     NOT NULL,
  avant        boolean,
  motif        text,
  decision     text,
  par          text        NOT NULL,
  le           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS conversion_interrupteurs_journal_code_le
  ON public.conversion_interrupteurs_journal (boutique_id, code, le DESC);
ALTER TABLE public.conversion_interrupteurs_journal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.conversion_interrupteurs_journal FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.conversion_interrupteurs_journal TO service_role;

CREATE OR REPLACE FUNCTION public.conversion_interrupteurs_journaliser()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.actif IS NOT DISTINCT FROM OLD.actif AND NEW.motif IS NOT DISTINCT FROM OLD.motif
     AND NEW.decision IS NOT DISTINCT FROM OLD.decision THEN
    RETURN NEW;
  END IF;
  INSERT INTO public.conversion_interrupteurs_journal (boutique_id, code, actif, avant, motif, decision, par, le)
  VALUES (NEW.boutique_id, NEW.code, NEW.actif, CASE WHEN TG_OP = 'UPDATE' THEN OLD.actif END, NEW.motif, NEW.decision, NEW.modifie_par, NEW.modifie_le);
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.conversion_interrupteurs_journaliser() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS conversion_interrupteurs_journal ON public.conversion_interrupteurs;
CREATE TRIGGER conversion_interrupteurs_journal
  AFTER INSERT OR UPDATE ON public.conversion_interrupteurs
  FOR EACH ROW EXECUTE FUNCTION public.conversion_interrupteurs_journaliser();

-- L'heure vient de la base, jamais de l'application : une écriture ne peut
-- pas être antidatée, ni sur l'interrupteur ni dans le journal (contre-audit
-- Supply n° 2 du 07/12/2026).
CREATE OR REPLACE FUNCTION public.conversion_interrupteurs_horodater()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.modifie_le := now();
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.conversion_interrupteurs_horodater() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS conversion_interrupteurs_horodatage ON public.conversion_interrupteurs;
CREATE TRIGGER conversion_interrupteurs_horodatage
  BEFORE INSERT OR UPDATE ON public.conversion_interrupteurs
  FOR EACH ROW EXECUTE FUNCTION public.conversion_interrupteurs_horodater();

-- Un interrupteur ne s'efface pas : on l'éteint (le journal garde l'historique).
CREATE OR REPLACE FUNCTION public.conversion_interrupteurs_immuable()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'conversion : % interdit sur %', TG_OP, TG_TABLE_NAME USING ERRCODE = '42501';
END $$;
REVOKE ALL ON FUNCTION public.conversion_interrupteurs_immuable() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS conversion_interrupteurs_sans_effacement ON public.conversion_interrupteurs;
CREATE TRIGGER conversion_interrupteurs_sans_effacement
  BEFORE DELETE ON public.conversion_interrupteurs
  FOR EACH ROW EXECUTE FUNCTION public.conversion_interrupteurs_immuable();

DROP TRIGGER IF EXISTS conversion_interrupteurs_journal_immuable ON public.conversion_interrupteurs_journal;
CREATE TRIGGER conversion_interrupteurs_journal_immuable
  BEFORE UPDATE OR DELETE ON public.conversion_interrupteurs_journal
  FOR EACH ROW EXECUTE FUNCTION public.conversion_interrupteurs_immuable();

-- TRUNCATE vide une table sans passer par les déclencheurs par ligne.
DROP TRIGGER IF EXISTS conversion_interrupteurs_sans_vidage ON public.conversion_interrupteurs;
CREATE TRIGGER conversion_interrupteurs_sans_vidage
  BEFORE TRUNCATE ON public.conversion_interrupteurs
  FOR EACH STATEMENT EXECUTE FUNCTION public.conversion_interrupteurs_immuable();
DROP TRIGGER IF EXISTS conversion_interrupteurs_journal_sans_vidage ON public.conversion_interrupteurs_journal;
CREATE TRIGGER conversion_interrupteurs_journal_sans_vidage
  BEFORE TRUNCATE ON public.conversion_interrupteurs_journal
  FOR EACH STATEMENT EXECUTE FUNCTION public.conversion_interrupteurs_immuable();

COMMIT;
