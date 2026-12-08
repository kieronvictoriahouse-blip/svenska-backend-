-- Paniers en cours : chaque panier de la voie opérationnelle, montré un par un
-- sans identifiant (fiche du titulaire du 8/12/2026, « Paniers en cours »).
--
-- 1. Deux étapes gardées au lieu d'un effacement :
--    - « vide » : le visiteur a vidé son panier (la vitrine envoie un état sans
--      article). Les lignes partent, les retraits restent dans les mouvements.
--    - « converti » : la vitrine signale le paiement (action « paye »). Le
--      contenu reste celui du dernier envoi. Aucune donnée de commande n'est
--      lue ni gardée : ni numéro, ni montant payé, ni lien.
--    Une étape « vide » ou « converti » est finale : un envoi ultérieur sous le
--    même identifiant est ignoré (la vitrine l'oublie à ce moment-là).
--    L'opposition, le retrait de l'accord et la fermeture de la voie effacent
--    toujours la ligne, comme avant.
-- 2. Durée de conservation réglable par boutique (paniers_op_reglages), 7 jours
--    par défaut, bornée de 1 à 7 jours : la politique de confidentialité annonce
--    7 jours au plus. Elle s'applique à chaque écriture et à l'entretien
--    quotidien (orc.paniers_entretien), qui journalise chaque passage.
--
-- Ne touche aucune autre table (commandes, paiements, mesure anonyme et ses
-- cumuls). Retour arrière : supabase/rollback/20261208200000_paniers_en_cours_down.sql,
-- à passer AVANT celui de 20261207050000.

ALTER TABLE public.paniers_operationnels DROP CONSTRAINT IF EXISTS paniers_operationnels_statut_check;
ALTER TABLE public.paniers_operationnels ADD CONSTRAINT paniers_operationnels_statut_check
  CHECK (statut IN ('ouvert', 'paiement', 'vide', 'converti'));
CREATE INDEX IF NOT EXISTS paniers_operationnels_cree_seul ON public.paniers_operationnels (boutique_id, cree_le, modifie_le);

CREATE TABLE IF NOT EXISTS public.paniers_op_reglages (
  boutique_id        text PRIMARY KEY CHECK (boutique_id ~ '^[a-z]{2,8}$'),
  conservation_jours integer NOT NULL DEFAULT 7 CHECK (conservation_jours BETWEEN 1 AND 7),
  modifie_le         timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.paniers_op_reglages IS
  'Paniers en cours : durée de conservation du détail, en jours après la dernière activité (1 à 7, 7 par défaut).';
ALTER TABLE public.paniers_op_reglages ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.paniers_op_reglages FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.paniers_op_reglages TO service_role;
INSERT INTO public.paniers_op_reglages (boutique_id, conservation_jours) VALUES ('sc', 7) ON CONFLICT (boutique_id) DO NOTHING;

-- Durée en vigueur pour une boutique : le réglage, borné, sinon 7 jours.
CREATE OR REPLACE FUNCTION public.paniers_op_conservation_v1(p_boutique text)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce((SELECT least(greatest(r.conservation_jours, 1), 7)
                     FROM public.paniers_op_reglages r WHERE r.boutique_id = p_boutique), 7);
$$;

-- Purge : au-delà de la durée de la boutique après la dernière activité, et
-- toute ligne dont la base n'est plus autorisée (p_bases vide = voie fermée =
-- tout est effacé). p_boutique NULL : toutes les boutiques (entretien quotidien).
CREATE OR REPLACE FUNCTION public.paniers_op_purger_v1(p_boutique text, p_bases text[])
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  n integer;
BEGIN
  IF p_boutique IS NOT NULL AND p_boutique !~ '^[a-z]{2,8}$' THEN
    RETURN 0;
  END IF;
  DELETE FROM public.paniers_operationnels t
   WHERE (p_boutique IS NULL OR t.boutique_id = p_boutique)
     AND (t.modifie_le < now() - make_interval(days => public.paniers_op_conservation_v1(t.boutique_id))
          OR NOT (t.base = ANY (coalesce(p_bases, ARRAY[]::text[]))));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

-- Une écriture de la vitrine (via /api/paniers/live, prix déjà relus au catalogue).
--   etat     : état complet du panier ; vide = étape « vide » si le panier existe ;
--   paiement : état complet + passage au paiement ;
--   paye     : étape « converti » (contenu inchangé, aucune donnée de commande) ;
--   effacer  : retrait de l'accord, opposition (mode « tous ») ou fermeture : panier effacé.
-- L'effacement est toujours accepté, même voie fermée. Un état n'est gardé que
-- si sa base figure dans p_bases (mode du serveur) ; sinon la ligne existante
-- de ce panier est effacée. Les ajouts et retraits sont calculés ici, par
-- différence avec l'état gardé. p_seq est le numéro d'envoi de la vitrine,
-- croissant pour un même panier : un état dont le numéro n'est pas plus grand
-- que celui de l'état gardé (rejoué, arrivé en retard, autre onglet) est
-- ignoré ; un envoi perdu est rattrapé par le suivant, qui porte l'état complet.
-- Sans numéro (p_seq NULL ou hors bornes), l'état est appliqué tel quel.
-- Deux premiers envois simultanés : le second s'applique comme une mise à jour.
-- Un état identique au précédent ne change rien (pas de trace de navigation).
-- Les étapes « vide » et « converti » sont finales.
CREATE OR REPLACE FUNCTION public.paniers_op_enregistrer_v1(
  p_boutique text, p_panier uuid, p_base text, p_action text,
  p_lignes jsonb DEFAULT '{}'::jsonb, p_bases text[] DEFAULT ARRAY[]::text[], p_seq bigint DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  avant public.paniers_operationnels%ROWTYPE;
  trouve boolean;
  v_lignes jsonb := '{}'::jsonb;
  v_nb integer := 0;
  v_valeur numeric := 0;
  v_nouveaux jsonb;
  v_mouvements jsonb;
  v_t text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
  v_statut text;
  v_seq bigint := CASE WHEN p_seq BETWEEN 1 AND 2147483647 THEN p_seq ELSE 0 END;
  n integer;
  pl record;
  tentative integer;
BEGIN
  IF p_boutique IS NULL OR p_boutique !~ '^[a-z]{2,8}$' OR p_panier IS NULL
     OR p_action IS NULL OR p_action NOT IN ('etat', 'paiement', 'paye', 'effacer') THEN
    RETURN jsonb_build_object('ok', false, 'raison', 'requete');
  END IF;

  IF p_action = 'effacer' THEN
    DELETE FROM public.paniers_operationnels WHERE boutique_id = p_boutique AND panier_id = p_panier;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN jsonb_build_object('ok', true, 'etat', 'efface', 'efface', n);
  END IF;

  IF p_action = 'paye' THEN
    -- Paiement signalé par la vitrine : « converti » si la base du panier est
    -- toujours autorisée ; sinon effacé. Rien n'est lu des commandes.
    UPDATE public.paniers_operationnels SET statut = 'converti', modifie_le = now()
     WHERE boutique_id = p_boutique AND panier_id = p_panier AND statut IN ('ouvert', 'paiement')
       AND base = ANY (coalesce(p_bases, ARRAY[]::text[]));
    GET DIAGNOSTICS n = ROW_COUNT;
    IF n = 1 THEN
      RETURN jsonb_build_object('ok', true, 'etat', 'converti');
    END IF;
    DELETE FROM public.paniers_operationnels
     WHERE boutique_id = p_boutique AND panier_id = p_panier
       AND NOT (base = ANY (coalesce(p_bases, ARRAY[]::text[])));
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN jsonb_build_object('ok', true, 'etat', CASE WHEN n > 0 THEN 'efface' ELSE 'inchange' END, 'efface', n);
  END IF;

  IF p_base IS NULL OR p_base NOT IN ('accord', 'sans_accord')
     OR NOT (p_base = ANY (coalesce(p_bases, ARRAY[]::text[]))) THEN
    DELETE FROM public.paniers_operationnels WHERE boutique_id = p_boutique AND panier_id = p_panier;
    RETURN jsonb_build_object('ok', false, 'raison', 'base');
  END IF;

  PERFORM public.paniers_op_purger_v1(p_boutique, p_bases);

  -- Plafonds partagés avec la mesure P1 (envois forgés).
  SELECT coalesce(x.nouveaux_par_heure, 200) AS nouveaux_par_heure, coalesce(x.paniers_max, 20000) AS paniers_max,
         coalesce(x.articles_par_envoi, 200) AS articles_par_envoi
    INTO pl
  FROM (SELECT 1) u LEFT JOIN public.mesure_paniers_plafonds x ON x.boutique_id = p_boutique;

  -- Lignes nettoyées : produit valide, quantité 1..99, prix 0..10 000, 60 lignes au plus.
  IF jsonb_typeof(p_lignes) = 'object' THEN
    SELECT coalesce(jsonb_object_agg(k, jsonb_build_object('q', q, 'p', p)), '{}'::jsonb),
           coalesce(sum(q), 0), coalesce(sum(q * p), 0)
      INTO v_lignes, v_nb, v_valeur
    FROM (
      SELECT * FROM (
        SELECT e.key AS k,
               least(greatest(floor((e.value->>'q')::numeric), 0), 99)::integer AS q,
               round(least(greatest((e.value->>'p')::numeric, 0), 10000), 2) AS p
        FROM jsonb_each(p_lignes) e
        WHERE e.key ~ '^[A-Za-z0-9-]{1,64}$' AND jsonb_typeof(e.value) = 'object'
          AND (e.value->>'q') ~ '^[0-9]{1,4}(\.[0-9]+)?$' AND (e.value->>'p') ~ '^[0-9]{1,6}(\.[0-9]{1,4})?$'
      ) y WHERE q > 0 ORDER BY k LIMIT 60
    ) x;
  END IF;
  IF v_nb > pl.articles_par_envoi THEN
    PERFORM public.paniers_op_noter_plafond_v1(p_boutique);
    RETURN jsonb_build_object('ok', false, 'raison', 'plafond');
  END IF;

  -- Deux passages au plus : le second seulement si un envoi simultané a créé
  -- ce panier entre la lecture et l'insertion.
  FOR tentative IN 1..2 LOOP
    SELECT * INTO avant FROM public.paniers_operationnels
     WHERE boutique_id = p_boutique AND panier_id = p_panier FOR UPDATE;
    trouve := FOUND;

    -- Étape finale (« vide » ou « converti ») : plus rien ne s'applique.
    IF trouve AND avant.statut IN ('vide', 'converti') THEN
      RETURN jsonb_build_object('ok', true, 'etat', 'termine');
    END IF;

    -- État plus ancien que l'état gardé : ignoré, rien n'est modifié.
    IF trouve AND v_seq > 0 AND v_seq <= avant.seq THEN
      RETURN jsonb_build_object('ok', true, 'etat', 'ancien');
    END IF;

    -- Panier vidé : étape « vide », lignes retirées, retraits tracés. Jamais créé vide.
    IF v_nb = 0 THEN
      IF NOT trouve THEN
        RETURN jsonb_build_object('ok', true, 'etat', 'efface', 'efface', 0);
      END IF;
      SELECT coalesce(jsonb_agg(jsonb_build_object('t', v_t, 'p', av.key, 'd', -((av.value->>'q')::integer)) ORDER BY av.key), '[]'::jsonb)
        INTO v_nouveaux
      FROM jsonb_each(avant.lignes) av WHERE coalesce((av.value->>'q')::integer, 0) > 0;
      SELECT coalesce(jsonb_agg(e ORDER BY i), '[]'::jsonb) INTO v_mouvements
      FROM (SELECT e, i FROM jsonb_array_elements(avant.mouvements || v_nouveaux) WITH ORDINALITY AS z(e, i)
            ORDER BY i DESC LIMIT 50) w;
      UPDATE public.paniers_operationnels SET
        base = p_base, lignes = '{}'::jsonb, nb = 0, valeur = 0, statut = 'vide',
        mouvements = v_mouvements, modifie_le = now(), seq = greatest(avant.seq, v_seq)
      WHERE boutique_id = p_boutique AND panier_id = p_panier;
      RETURN jsonb_build_object('ok', true, 'etat', 'vide');
    END IF;

    IF NOT trouve AND (
         (SELECT count(*) FROM public.paniers_operationnels
           WHERE boutique_id = p_boutique AND cree_le >= now() - interval '1 hour') >= pl.nouveaux_par_heure
      OR (SELECT count(*) FROM public.paniers_operationnels WHERE boutique_id = p_boutique) >= pl.paniers_max) THEN
      PERFORM public.paniers_op_noter_plafond_v1(p_boutique);
      RETURN jsonb_build_object('ok', false, 'raison', 'plafond');
    END IF;

    -- Ajouts (d > 0) et retraits (d < 0) depuis l'état gardé.
    SELECT coalesce(jsonb_agg(jsonb_build_object('t', v_t, 'p', k, 'd', d) ORDER BY k), '[]'::jsonb)
      INTO v_nouveaux
    FROM (
      SELECT coalesce(nv.key, av.key) AS k,
             coalesce((nv.value->>'q')::integer, 0) - coalesce((av.value->>'q')::integer, 0) AS d
      FROM jsonb_each(v_lignes) nv
      FULL JOIN jsonb_each(CASE WHEN trouve THEN avant.lignes ELSE '{}'::jsonb END) av ON av.key = nv.key
    ) x WHERE d <> 0;

    IF NOT trouve THEN
      INSERT INTO public.paniers_operationnels AS t
        (boutique_id, panier_id, base, lignes, nb, valeur, statut, mouvements, cree_le, modifie_le, paiement_le, seq)
      VALUES (p_boutique, p_panier, p_base, v_lignes, v_nb, round(v_valeur, 2),
              CASE WHEN p_action = 'paiement' THEN 'paiement' ELSE 'ouvert' END,
              (SELECT coalesce(jsonb_agg(e ORDER BY i), '[]'::jsonb)
                 FROM (SELECT e, i FROM jsonb_array_elements(v_nouveaux) WITH ORDINALITY AS z(e, i)
                       ORDER BY i DESC LIMIT 50) w),
              now(), now(), CASE WHEN p_action = 'paiement' THEN now() END, v_seq)
      ON CONFLICT (boutique_id, panier_id) DO NOTHING;
      GET DIAGNOSTICS n = ROW_COUNT;
      IF n = 1 THEN
        RETURN jsonb_build_object('ok', true, 'etat', 'cree');
      END IF;
      CONTINUE;  -- créé entre-temps par un envoi simultané : relu, puis appliqué comme une mise à jour
    END IF;

    -- Statut : « paiement » au clic sur Payer ; un panier modifié ensuite redevient
    -- « ouvert » (l'heure du dernier passage au paiement reste) ; un état inchangé
    -- (retour du paiement sans payer, nouvelle page) garde le statut.
    v_statut := CASE WHEN p_action = 'paiement' THEN 'paiement'
                     WHEN jsonb_array_length(v_nouveaux) > 0 THEN 'ouvert'
                     ELSE avant.statut END;

    IF jsonb_array_length(v_nouveaux) = 0 AND v_statut = avant.statut AND p_action <> 'paiement' THEN
      -- Ni contenu ni heure modifiés : seuls la base et le numéro d'envoi suivent.
      IF avant.base <> p_base OR v_seq > avant.seq THEN
        UPDATE public.paniers_operationnels SET base = p_base, seq = greatest(avant.seq, v_seq)
         WHERE boutique_id = p_boutique AND panier_id = p_panier;
      END IF;
      RETURN jsonb_build_object('ok', true, 'etat', 'inchange');
    END IF;

    -- 50 derniers mouvements, du plus ancien au plus récent.
    SELECT coalesce(jsonb_agg(e ORDER BY i), '[]'::jsonb) INTO v_mouvements
    FROM (SELECT e, i FROM jsonb_array_elements(avant.mouvements || v_nouveaux) WITH ORDINALITY AS z(e, i)
          ORDER BY i DESC LIMIT 50) w;

    UPDATE public.paniers_operationnels SET
      base = p_base, lignes = v_lignes, nb = v_nb, valeur = round(v_valeur, 2), statut = v_statut,
      mouvements = v_mouvements, modifie_le = now(), seq = greatest(avant.seq, v_seq),
      paiement_le = CASE WHEN p_action = 'paiement' THEN now() ELSE avant.paiement_le END
    WHERE boutique_id = p_boutique AND panier_id = p_panier;
    RETURN jsonb_build_object('ok', true, 'etat', 'modifie');
  END LOOP;
  RETURN jsonb_build_object('ok', false, 'raison', 'concurrence');
END;
$$;

REVOKE ALL ON FUNCTION public.paniers_op_conservation_v1(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.paniers_op_purger_v1(text, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.paniers_op_enregistrer_v1(text, uuid, text, text, jsonb, text[], bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.paniers_op_conservation_v1(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.paniers_op_purger_v1(text, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.paniers_op_enregistrer_v1(text, uuid, text, text, jsonb, text[], bigint) TO service_role;
