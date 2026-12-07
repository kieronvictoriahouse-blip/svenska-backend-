-- Retour arrière de 20261207050000_paniers_operationnels.sql.
-- À passer AVANT 20261207040000 puis 20261207010000 (P1) : la voie lit les
-- plafonds de P1. Supprime la voie opérationnelle et ses paniers (données de
-- 7 jours au plus, sans valeur au-delà). Ne touche ni aux commandes, ni aux
-- paiements, ni à la mesure anonyme, ni aux paniers sous accord (live_carts).
-- Les lignes « paniers-op » de system_events (refus comptés) restent : ce sont
-- des compteurs horaires sans donnée de panier.
DROP FUNCTION IF EXISTS public.paniers_op_enregistrer_v1(text, uuid, text, text, jsonb, text[], bigint);
DROP FUNCTION IF EXISTS public.paniers_op_enregistrer_v1(text, uuid, text, text, jsonb, text[]);
DROP FUNCTION IF EXISTS public.paniers_op_noter_plafond_v1(text);
DROP FUNCTION IF EXISTS public.paniers_op_purger_v1(text, text[]);
DROP TABLE IF EXISTS public.paniers_operationnels;
