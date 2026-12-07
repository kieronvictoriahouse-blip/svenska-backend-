-- Retour arrière de 20261207050000_paniers_operationnels.sql.
-- Supprime la voie opérationnelle et ses paniers (données de 7 jours au plus,
-- sans valeur au-delà). Ne touche ni aux commandes, ni aux paiements, ni à la
-- mesure anonyme, ni aux paniers sous accord (live_carts).
DROP FUNCTION IF EXISTS public.paniers_op_enregistrer_v1(text, uuid, text, text, jsonb, text[]);
DROP FUNCTION IF EXISTS public.paniers_op_purger_v1(text, text[]);
DROP TABLE IF EXISTS public.paniers_operationnels;
