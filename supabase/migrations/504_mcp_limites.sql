-- ═══════════════════════════════════════════════════════════════════
-- MCP : limites de débit adaptées à un usage quotidien (correctif 8/12)
--
-- Avec 10 appels par minute et 60 par jour, comptés sur TOUTES les
-- requêtes (y compris la poignée de main que le client refait à chaque
-- conversation) et sur les appels refusés, l'assistant était bloqué
-- après quelques dizaines d'appels. Désormais :
--   - seuls les appels d'outils comptent (le serveur ne passe ici que
--     ceux-là ; le reste a un plafond large par minute) ;
--   - un appel refusé ne consomme rien ;
--   - la journée suit l'heure de Paris (remise à zéro à minuit) ;
--   - minute et journée sont vérifiées ensemble en un seul aller-retour,
--     et les compteurs sont rendus (le reste du jour sans requête de plus).
-- mcp.compter (autres garde-fous : OAuth, consentement, plafonds
-- d'outils) est inchangée.
--
-- Valeurs de départ : seules celles restées à la migration 500 sont
-- relevées (30 par minute, 300 par jour) ; un réglage changé depuis
-- l'écran n'est pas touché. Bornes de l'écran inchangées.
-- ═══════════════════════════════════════════════════════════════════
BEGIN;

CREATE FUNCTION mcp.consommer_appel(p_cle_minute text, p_limite_minute integer, p_cle_jour text, p_limite_jour integer)
RETURNS jsonb LANGUAGE plpgsql AS $$
DECLARE
  fm timestamptz := date_trunc('minute', now());
  fj timestamptz := date_trunc('day', now() AT TIME ZONE 'Europe/Paris') AT TIME ZONE 'Europe/Paris';
  nm integer;
  nj integer;
BEGIN
  IF p_cle_minute IS NULL OR p_limite_minute IS NULL OR p_limite_minute < 1
     OR (p_cle_jour IS NOT NULL AND (p_limite_jour IS NULL OR p_limite_jour < 1)) THEN
    RAISE EXCEPTION 'limite invalide';
  END IF;
  -- Verrou des lignes dans un ordre fixe (minute puis jour) : pas d'interblocage entre appels concurrents.
  INSERT INTO mcp.compteurs (cle, fenetre, n) VALUES (p_cle_minute, fm, 0) ON CONFLICT (cle, fenetre) DO NOTHING;
  SELECT n INTO nm FROM mcp.compteurs WHERE cle = p_cle_minute AND fenetre = fm FOR UPDATE;
  IF p_cle_jour IS NOT NULL THEN
    INSERT INTO mcp.compteurs (cle, fenetre, n) VALUES (p_cle_jour, fj, 0) ON CONFLICT (cle, fenetre) DO NOTHING;
    SELECT n INTO nj FROM mcp.compteurs WHERE cle = p_cle_jour AND fenetre = fj FOR UPDATE;
  END IF;
  IF nm >= p_limite_minute THEN
    RETURN jsonb_build_object('refus', 'minute', 'minute', nm, 'jour', nj);
  END IF;
  IF p_cle_jour IS NOT NULL AND nj >= p_limite_jour THEN
    RETURN jsonb_build_object('refus', 'jour', 'minute', nm, 'jour', nj);
  END IF;
  UPDATE mcp.compteurs SET n = n + 1 WHERE cle = p_cle_minute AND fenetre = fm;
  IF p_cle_jour IS NOT NULL THEN
    UPDATE mcp.compteurs SET n = n + 1 WHERE cle = p_cle_jour AND fenetre = fj;
    nj := nj + 1;
  END IF;
  IF random() < 0.01 THEN DELETE FROM mcp.compteurs WHERE fenetre < now() - interval '2 days'; END IF;
  RETURN jsonb_build_object('refus', NULL, 'minute', nm + 1, 'jour', nj);
END $$;

REVOKE ALL ON FUNCTION mcp.consommer_appel(text, integer, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION mcp.consommer_appel(text, integer, text, integer) TO service_role;

UPDATE mcp.reglages SET valeur = '30'::jsonb, modifie_par = 'migration 504', modifie_le = now()
 WHERE cle = 'limite.appels_minute' AND valeur = '10'::jsonb AND modifie_par = 'migration 500';

UPDATE mcp.reglages SET valeur = '300'::jsonb, modifie_par = 'migration 504', modifie_le = now()
 WHERE cle = 'limite.appels_jour' AND valeur = '60'::jsonb AND modifie_par = 'migration 500';

COMMIT;
