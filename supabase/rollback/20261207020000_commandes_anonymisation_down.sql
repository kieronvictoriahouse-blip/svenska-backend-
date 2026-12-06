-- Retour arrière de 20261207020000_commandes_anonymisation.sql (P3).
-- Retire la fonction : plus aucun passage, simulé ou réel, n'est possible.
-- Une anonymisation déjà exécutée ne se défait pas (voir la sauvegarde
-- faite juste avant) ; son journal, sans donnée personnelle, est donc
-- gardé s'il contient des lignes, pour retrouver les commandes concernées.
DROP FUNCTION IF EXISTS public.commandes_anonymiser_v1(boolean, text, integer, interval);
DROP FUNCTION IF EXISTS public.commandes_anonymisation_motifs_v1(uuid);
DO $$
BEGIN
  IF to_regclass('public.commandes_anonymisation_journal') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.commandes_anonymisation_journal) THEN
    DROP TABLE public.commandes_anonymisation_journal;
  END IF;
END $$;
