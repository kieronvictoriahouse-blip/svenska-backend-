-- Retour arrière de 20261207010000_paniers_mesure.sql (P1).
-- Ordre conseillé : remettre d'abord le back-office et la vitrine précédents
-- (ils n'appellent pas ces objets), puis ce script.
-- Effet : la mesure exemptée disparaît avec ses compteurs (statistiques
-- anonymes, aucune donnée personnelle). paniers_agregats, live_carts et
-- orders ne sont pas touchés : les compteurs v2 d'avant la migration y sont
-- toujours.
-- Ordre imposé si elles sont en place : 20261207050000 (voie opérationnelle,
-- qui lit mesure_paniers_plafonds), puis 20261207040000 (historique), puis ce
-- script. Il refuse de tourner avant : sinon chaque écriture de la voie
-- opérationnelle échouerait sans bruit (contre-audit Conversion du 7/12).
DO $$
BEGIN
  IF to_regclass('public.paniers_operationnels') IS NOT NULL
     OR to_regprocedure('public.paniers_op_purger_v1(text, text[])') IS NOT NULL THEN
    RAISE EXCEPTION 'Retour arrière P1 : défaire d''abord 20261207050000_paniers_operationnels';
  END IF;
  IF to_regclass('public.mesure_paniers_imports') IS NOT NULL THEN
    RAISE EXCEPTION 'Retour arrière P1 : défaire d''abord 20261207040000_paniers_historique';
  END IF;
  IF to_regclass('growth.jobs') IS NOT NULL THEN
    DELETE FROM growth.jobs WHERE boutique_id = 'sc' AND code = 'orc.paniers_entretien';
  END IF;
END $$;
DROP VIEW IF EXISTS public.paniers_commandes_jour_v1;
DROP FUNCTION IF EXISTS public.paniers_mesure_periode_v1(text, timestamptz, boolean);
DROP FUNCTION IF EXISTS public.paniers_mesure_resume_v1(text);
DROP FUNCTION IF EXISTS public.paniers_mesure_entretien_v1();
DROP FUNCTION IF EXISTS public.paniers_mesure_compteurs_v1(text, integer, jsonb);
DROP FUNCTION IF EXISTS public.paniers_mesurer_v1(text, uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.paniers_mesure_expirer_v1(text, integer);
DROP FUNCTION IF EXISTS public.paniers_mesure_ajouter_v1(text, timestamptz, text, jsonb);
DROP TABLE IF EXISTS public.mesure_paniers_plafonds;
DROP TABLE IF EXISTS public.mesure_paniers_jour;
DROP TABLE IF EXISTS public.mesure_paniers_heure;
DROP TABLE IF EXISTS public.mesure_paniers_etat;
