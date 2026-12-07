-- Paniers en direct : voie opérationnelle côté serveur.
-- Dossier : PANIERS_OPERATIONNELS_ARCHITECTURE.md (7/12/2026).
--
-- Troisième voie, séparée de la mesure anonyme (mesure_paniers_*) et de
-- l'ancien détail sous accord (live_carts) : son propre identifiant aléatoire
-- de panier, sa propre table, ses propres durées. Contenu du panier seulement :
-- produits, quantités, prix relus au catalogue par le serveur, heures de
-- création, de modification et de passage au paiement, ajouts et retraits
-- calculés ici. Jamais d'adresse IP, de navigateur, de page, de langue,
-- d'appareil, d'e-mail ni de lien avec une commande.
--
-- Effacé : 7 jours après la dernière modification, au paiement, au vidage, au
-- retrait de l'accord (base « accord »), à l'opposition (base « sans_accord »,
-- mode « tous » seulement), et dès que sa base n'est plus autorisée par le mode
-- du serveur (PANIERS_OP_MODE). Réservé au rôle de service.
-- Ne touche aucune table existante (commandes, paiements, paniers en cours) ;
-- écrit seulement, en cas de refus « plafond », une ligne par heure dans
-- system_events. Lit les plafonds de P1 (mesure_paniers_plafonds) : au retour
-- arrière, défaire cette migration AVANT 20261207040000 puis 20261207010000.

CREATE TABLE IF NOT EXISTS public.paniers_operationnels (
  boutique_id  text NOT NULL CHECK (boutique_id ~ '^[a-z]{2,8}$'),
  panier_id    uuid NOT NULL,
  base         text NOT NULL CHECK (base IN ('accord', 'sans_accord')),
  lignes       jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(lignes) = 'object'),
  nb           integer NOT NULL DEFAULT 0 CHECK (nb >= 0),
  valeur       numeric(12,2) NOT NULL DEFAULT 0 CHECK (valeur >= 0),
  statut       text NOT NULL DEFAULT 'ouvert' CHECK (statut IN ('ouvert', 'paiement')),
  mouvements   jsonb NOT NULL DEFAULT '[]'::jsonb
               CHECK (jsonb_typeof(mouvements) = 'array' AND jsonb_array_length(mouvements) <= 50),
  cree_le      timestamptz NOT NULL DEFAULT now(),
  modifie_le   timestamptz NOT NULL DEFAULT now(),
  paiement_le  timestamptz,
  seq          bigint NOT NULL DEFAULT 0 CHECK (seq >= 0),
  PRIMARY KEY (boutique_id, panier_id)
);
-- Numéro du dernier envoi appliqué (compteur croissant de la vitrine, propre au
-- panier) : un état plus ancien est ignoré. Ajouté le 7/12 après le
-- contre-audit Conversion ; ALTER pour une base où la table existe déjà (recette).
ALTER TABLE public.paniers_operationnels ADD COLUMN IF NOT EXISTS seq bigint NOT NULL DEFAULT 0 CHECK (seq >= 0);
CREATE INDEX IF NOT EXISTS paniers_operationnels_modifie ON public.paniers_operationnels (boutique_id, modifie_le DESC);
CREATE INDEX IF NOT EXISTS paniers_operationnels_cree ON public.paniers_operationnels (boutique_id, cree_le);
COMMENT ON TABLE public.paniers_operationnels IS
  'Paniers en direct (voie opérationnelle) : contenu du panier sous identifiant aléatoire propre au panier, 7 jours, '
  'sans donnée de navigation ni lien commande. Jamais réutilisé pour statistiques, relances, IA ou moteurs.';

ALTER TABLE public.paniers_operationnels ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.paniers_operationnels FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.paniers_operationnels TO service_role;

-- Purge : 7 jours après la dernière modification, et toute ligne dont la base
-- n'est plus autorisée (p_bases vide = voie fermée = tout est effacé).
-- p_boutique NULL : toutes les boutiques (entretien quotidien).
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
  DELETE FROM public.paniers_operationnels
   WHERE (p_boutique IS NULL OR boutique_id = p_boutique)
     AND (modifie_le < now() - interval '7 days' OR NOT (base = ANY (coalesce(p_bases, ARRAY[]::text[]))));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;

-- Refus « plafond » (envois forgés possibles) : une ligne par boutique et par
-- heure dans system_events, avec le nombre de refus. L'entretien quotidien en
-- fait une alerte. Ne bloque jamais l'écriture : toute erreur est ignorée.
CREATE OR REPLACE FUNCTION public.paniers_op_noter_plafond_v1(p_boutique text)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_heure timestamptz := date_trunc('hour', now());
  v_empreinte text := 'paniers-op-plafond-' || p_boutique || '-'
                      || to_char(date_trunc('hour', now()) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24');
BEGIN
  UPDATE public.system_events
     SET context = jsonb_set(context, '{refus}', to_jsonb(coalesce((context->>'refus')::integer, 0) + 1))
   WHERE source = 'paniers-op' AND fingerprint = v_empreinte;
  IF NOT FOUND THEN
    INSERT INTO public.system_events (level, source, message, context, fingerprint)
    VALUES ('warn', 'paniers-op', 'Paniers en direct : envois refusés par les plafonds (envois forgés possibles)',
            jsonb_build_object('boutique', p_boutique, 'heure', v_heure, 'refus', 1), v_empreinte);
  END IF;
EXCEPTION WHEN OTHERS THEN
  RETURN;
END;
$$;

-- Une écriture de la vitrine (via /api/paniers/live, prix déjà relus au catalogue).
--   etat     : état complet du panier ; vide = panier effacé ;
--   paiement : état complet + passage au paiement ;
--   paye     : panier effacé (la commande existe, ce panier n'a plus d'objet) ;
--   effacer  : retrait de l'accord, opposition (mode « tous ») ou vidage : panier effacé.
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
DROP FUNCTION IF EXISTS public.paniers_op_enregistrer_v1(text, uuid, text, text, jsonb, text[]);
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

  IF p_action IN ('paye', 'effacer') THEN
    DELETE FROM public.paniers_operationnels WHERE boutique_id = p_boutique AND panier_id = p_panier;
    GET DIAGNOSTICS n = ROW_COUNT;
    RETURN jsonb_build_object('ok', true, 'etat', 'efface', 'efface', n);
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

    -- État plus ancien que l'état gardé : ignoré, rien n'est modifié.
    IF trouve AND v_seq > 0 AND v_seq <= avant.seq THEN
      RETURN jsonb_build_object('ok', true, 'etat', 'ancien');
    END IF;

    -- Panier vide : rien à montrer, rien à garder.
    IF v_nb = 0 THEN
      IF trouve THEN
        DELETE FROM public.paniers_operationnels WHERE boutique_id = p_boutique AND panier_id = p_panier;
      END IF;
      RETURN jsonb_build_object('ok', true, 'etat', 'efface', 'efface', CASE WHEN trouve THEN 1 ELSE 0 END);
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

REVOKE ALL ON FUNCTION public.paniers_op_purger_v1(text, text[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.paniers_op_noter_plafond_v1(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.paniers_op_enregistrer_v1(text, uuid, text, text, jsonb, text[], bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.paniers_op_purger_v1(text, text[]) TO service_role;
GRANT EXECUTE ON FUNCTION public.paniers_op_noter_plafond_v1(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.paniers_op_enregistrer_v1(text, uuid, text, text, jsonb, text[], bigint) TO service_role;
