-- Retour arrière de 105_growth_retention.sql (G05). À n'exécuter qu'après
-- avoir coupé CONVERSION_COMMERCIAL_RECOVERY_ENABLED : sans les deux RPC,
-- la relance commerciale de Conversion se ferme (aucun envoi).
DROP FUNCTION IF EXISTS public.growth_reserver_sollicitation_v1(text, text, timestamptz, text);
DROP FUNCTION IF EXISTS public.growth_confirmer_sollicitation_v1(uuid, text);
DROP FUNCTION IF EXISTS growth.peut_contacter(text, text, timestamptz);
DROP FUNCTION IF EXISTS growth.c12_evaluer(text, text, timestamptz);
DROP FUNCTION IF EXISTS growth.reglage(text, text);
DROP VIEW IF EXISTS growth.v_replenishment_profiles;
DROP VIEW IF EXISTS growth.v_customer_rfm;
DROP TABLE IF EXISTS growth.email_daily, growth.touchpoints, growth.contact_reservations,
  growth.contact_oppositions, growth.contact_consents;
DELETE FROM growth.jobs WHERE code IN ('ret.sync_contacts', 'ret.analyse');
DELETE FROM growth.settings WHERE key IN ('contact.politiques', 'contact.preuves');