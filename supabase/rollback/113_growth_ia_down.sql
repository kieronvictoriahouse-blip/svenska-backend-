-- Retour arrière de 113_growth_ia.sql (passerelle IA).
-- Le journal growth.ai_usage n'est supprimé que s'il est vide : une
-- consommation réelle reste une trace comptable à garder.
DO $$
BEGIN
  IF to_regclass('growth.ai_usage') IS NOT NULL AND EXISTS (SELECT 1 FROM growth.ai_usage WHERE status <> 'refusé') THEN
    RAISE EXCEPTION 'growth.ai_usage contient des appels réels : retour arrière refusé (exporter puis décider)';
  END IF;
END $$;
DROP FUNCTION IF EXISTS growth.ia_cache_ecrire(text, text, text, text, text, jsonb, bigint, integer);
DROP FUNCTION IF EXISTS growth.ia_cache_lire(text, text, text, text);
DROP TABLE IF EXISTS growth.ia_cache;
DROP FUNCTION IF EXISTS growth.ia_motif_moteur(text, text, text);
DROP FUNCTION IF EXISTS growth.ia_refuser(text, text, text, text, text);
DROP FUNCTION IF EXISTS growth.ia_regler(bigint, text, integer, integer, numeric, integer);
DROP FUNCTION IF EXISTS growth.ia_reserver(text, text, text, text, integer, integer, numeric, jsonb);
DROP FUNCTION IF EXISTS growth.ia_actualiser(text, text);
DROP FUNCTION IF EXISTS growth.ia_bilan(text);
DROP FUNCTION IF EXISTS growth.ia_alerte(text, text, text, text, boolean);
DROP FUNCTION IF EXISTS growth.ia_reglage(text, text);
DROP TABLE IF EXISTS growth.ai_usage;
DROP FUNCTION IF EXISTS growth.ia_journal_fige();
DROP TABLE IF EXISTS growth.ia_enveloppes;
DROP FUNCTION IF EXISTS growth.ia_machine(text);
DROP FUNCTION IF EXISTS growth.ia_mois(timestamptz);
DELETE FROM growth.settings WHERE key IN ('ia.actif', 'ia.opus_autorise', 'ia.modeles', 'ia.tarifs', 'ia.max_tokens',
  'ia.entree_max_jetons', 'ia.marge_prudence', 'ia.seuil_alerte', 'ia.tarif_validite_jours', 'ia.delai_ms', 'ia.effort',
  'ia.reserve_raisonnement', 'ia.ms_par_jeton', 'ia.gamme_max', 'ia.gammes_taches', 'ia.cache_jours', 'ia.appels_max_heure');
UPDATE growth.alerts SET resolved_at = now() WHERE source = 'ia' AND resolved_at IS NULL;
