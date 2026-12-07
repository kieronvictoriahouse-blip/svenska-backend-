-- Retour arrière de 20261207005900_system_events.sql.
-- La table n'est retirée que si elle est vide : un journal déjà rempli est
-- gardé (il ne gêne aucune version du code, qui y écrit sans en dépendre).
-- À passer après le retour arrière de 20261207010000_paniers_mesure.sql.
DO $$
BEGIN
  IF to_regclass('public.system_events') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.system_events) THEN
    DROP TABLE public.system_events;
  END IF;
END $$;
