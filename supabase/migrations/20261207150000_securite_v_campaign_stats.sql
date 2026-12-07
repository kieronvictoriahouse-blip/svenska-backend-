-- ═══════════════════════════════════════════════════════════════
-- Sécurité : public.v_campaign_stats fermée à l'API publique
--
-- Trouvé le 07/12/2026 par le contrôle orc.sante_infra (contre-audit
-- Conversion) : cette vue d'origine (install/schema.sql) appartient à
-- postgres, sans security_invoker, et anon comme authenticated y ont
-- TOUS les droits (GRANT ALL par défaut du schéma public). Elle lit
-- public.marketing_campaigns en contournant sa RLS, et elle est
-- modifiable automatiquement (id, name, content… : is_updatable = YES) :
-- avec la clé publique du site, n'importe qui pouvait lire, modifier ou
-- supprimer les campagnes marketing. Aucune trace d'abus : dernière
-- modification des 3 campagnes le 16/11, par le back-office.
--
-- Aucun code ne lit cette vue (ni le back, qui passe par la clé de
-- service, ni la vitrine). On retire donc les droits publics et la vue
-- applique désormais la RLS de la table lue. Aucune donnée touchée.
--
-- Ré-exécutable. Retour arrière : supabase/rollback/20261207150000_securite_v_campaign_stats_down.sql.
-- ═══════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF to_regclass('public.v_campaign_stats') IS NOT NULL THEN
    REVOKE ALL ON public.v_campaign_stats FROM PUBLIC, anon, authenticated;
    ALTER VIEW public.v_campaign_stats SET (security_invoker = true);
  END IF;
END $$;
