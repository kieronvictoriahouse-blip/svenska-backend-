-- Retour arrière de 20261207150000_securite_v_campaign_stats.sql :
-- rend à la vue ses droits d'origine (install/schema.sql). À n'utiliser
-- que si un usage légitime de la vue par la clé publique apparaît : il
-- rouvre la lecture et l'écriture des campagnes à tout visiteur.
DO $$
BEGIN
  IF to_regclass('public.v_campaign_stats') IS NOT NULL THEN
    ALTER VIEW public.v_campaign_stats RESET (security_invoker);
    GRANT ALL ON public.v_campaign_stats TO anon, authenticated;
  END IF;
END $$;
