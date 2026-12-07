-- Retour de 20261207170000_conversion_interrupteurs.sql.
-- Sans la table, drapeauActif() répond « éteint » pour toute fonction :
-- le retour coupe donc tout ce qui avait été allumé depuis le back-office.
-- Le journal est supprimé avec elle : en garder une copie avant si besoin.
BEGIN;
DROP TRIGGER IF EXISTS conversion_interrupteurs_journal_sans_vidage ON public.conversion_interrupteurs_journal;
DROP TRIGGER IF EXISTS conversion_interrupteurs_sans_vidage ON public.conversion_interrupteurs;
DROP TRIGGER IF EXISTS conversion_interrupteurs_journal_immuable ON public.conversion_interrupteurs_journal;
DROP TRIGGER IF EXISTS conversion_interrupteurs_sans_effacement ON public.conversion_interrupteurs;
DROP TRIGGER IF EXISTS conversion_interrupteurs_journal ON public.conversion_interrupteurs;
DROP TABLE IF EXISTS public.conversion_interrupteurs_journal;
DROP TABLE IF EXISTS public.conversion_interrupteurs;
DROP FUNCTION IF EXISTS public.conversion_interrupteurs_journaliser();
DROP FUNCTION IF EXISTS public.conversion_interrupteurs_immuable();
COMMIT;
