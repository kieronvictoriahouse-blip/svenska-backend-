-- ═══════════════════════════════════════════════════════════════
-- Paniers : import d'un historique reconstitué dans la mesure anonyme (P1)
-- (7 décembre 2026)
--
-- Objet : verser dans mesure_paniers_heure des compteurs ANONYMES déjà
-- agrégés hors production (par heure et par produit, au format de P1), pour
-- une période antérieure à la mesure en place. Exemple : les paniers de
-- live_carts purgés au passage au lot 2 (6/12/2026), reconstitués depuis
-- l'export fait juste avant la purge.
--
-- Garde-fous :
--   · aucune donnée individuelle : chaque ligne n'accepte que les clés des
--     compteurs P1 (heure, produit_id et compteurs). Toute autre clé
--     (identifiant de panier, commande, e-mail, page…) fait refuser l'import ;
--   · une seule fois par identifiant d'import (registre
--     mesure_paniers_imports) ; l'empreinte SHA-256 des lignes est vérifiée ;
--   · aucun mélange avec la mesure en place : refus si une heure de la
--     fenêtre importée existe déjà pour la boutique (pas de doublon avec les
--     nouveaux paniers) ;
--   · retrait exact possible (paniers_mesure_retirer_import_v1) : les lignes
--     importées sont gardées au registre et soustraites.
-- Les cumuls journaliers des jours touchés sont recalculés depuis les heures,
-- comme l'entretien quotidien.
-- Accès : rôle de service uniquement. Ne touche ni aux commandes, ni aux
-- paiements, ni aux paniers en cours (live_carts, mesure_paniers_etat).
-- Prérequis : 20261207010000_paniers_mesure.
-- ═══════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF to_regclass('public.mesure_paniers_heure') IS NULL THEN
    RAISE EXCEPTION '20261207040000_paniers_historique : appliquer 20261207010000_paniers_mesure d''abord';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.mesure_paniers_imports (
  boutique_id text NOT NULL CHECK (boutique_id ~ '^[a-z]{2,8}$'),
  import_id   text NOT NULL CHECK (import_id ~ '^[a-z0-9][a-z0-9-]{2,63}$'),
  source      text NOT NULL CHECK (length(source) BETWEEN 3 AND 300),
  debut       timestamptz NOT NULL,
  fin         timestamptz NOT NULL,
  lignes      jsonb NOT NULL CHECK (jsonb_typeof(lignes) = 'array'),
  empreinte   text NOT NULL CHECK (empreinte ~ '^[0-9a-f]{64}$'),
  totaux      jsonb NOT NULL,
  importe_le  timestamptz NOT NULL DEFAULT now(),
  retire_le   timestamptz,
  PRIMARY KEY (boutique_id, import_id),
  CHECK (fin >= debut)
);
COMMENT ON TABLE public.mesure_paniers_imports IS
  'Registre des historiques anonymes versés dans mesure_paniers_heure (une fois par import, retrait exact possible). Aucune donnée individuelle.';
ALTER TABLE public.mesure_paniers_imports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mesure_paniers_imports FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.mesure_paniers_imports TO service_role;

-- Recalcule les cumuls journaliers (jour de Paris) des jours donnés depuis les heures.
CREATE OR REPLACE FUNCTION public.paniers_mesure_recalculer_jours_v1(p_boutique text, p_jours date[])
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  n integer;
BEGIN
  DELETE FROM public.mesure_paniers_jour WHERE boutique_id = p_boutique AND jour = ANY (p_jours);
  INSERT INTO public.mesure_paniers_jour (
    boutique_id, jour, produit_id, ajouts, retraits, valeur_ajoutee, valeur_retiree,
    demarres, au_paiement, payes, valeur_payee, vides, abandonnes, valeur_abandonnee)
  SELECT boutique_id, (heure AT TIME ZONE 'Europe/Paris')::date, produit_id,
    sum(ajouts), sum(retraits), sum(valeur_ajoutee), sum(valeur_retiree),
    sum(demarres), sum(au_paiement), sum(payes), sum(valeur_payee), sum(vides), sum(abandonnes), sum(valeur_abandonnee)
  FROM public.mesure_paniers_heure
  WHERE boutique_id = p_boutique AND (heure AT TIME ZONE 'Europe/Paris')::date = ANY (p_jours)
  GROUP BY 1, 2, 3;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.paniers_mesure_recalculer_jours_v1(text, date[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.paniers_mesure_recalculer_jours_v1(text, date[]) TO service_role;

CREATE OR REPLACE FUNCTION public.paniers_mesure_importer_v1(
  p_boutique text, p_import_id text, p_source text, p_lignes jsonb, p_empreinte text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  cles_permises constant text[] := ARRAY['heure', 'produit_id', 'ajouts', 'retraits', 'valeur_ajoutee', 'valeur_retiree',
    'demarres', 'au_paiement', 'payes', 'valeur_payee', 'vides', 'abandonnes', 'valeur_abandonnee'];
  v_debut timestamptz;
  v_fin timestamptz;
  v_n integer;
  v_jours date[];
  v_totaux jsonb;
  v_empreinte text;
BEGIN
  IF p_boutique IS NULL OR p_boutique !~ '^[a-z]{2,8}$' THEN
    RAISE EXCEPTION 'Import refusé : boutique invalide' USING ERRCODE = '22023';
  END IF;
  IF p_import_id IS NULL OR p_import_id !~ '^[a-z0-9][a-z0-9-]{2,63}$' THEN
    RAISE EXCEPTION 'Import refusé : identifiant invalide' USING ERRCODE = '22023';
  END IF;
  IF p_lignes IS NULL OR jsonb_typeof(p_lignes) <> 'array' OR jsonb_array_length(p_lignes) NOT BETWEEN 1 AND 50000 THEN
    RAISE EXCEPTION 'Import refusé : lignes attendues (tableau de 1 à 50 000)' USING ERRCODE = '22023';
  END IF;
  v_empreinte := encode(pg_catalog.sha256(convert_to(p_lignes::text, 'UTF8')), 'hex');
  IF p_empreinte IS DISTINCT FROM v_empreinte THEN
    RAISE EXCEPTION 'Import refusé : empreinte différente (lignes modifiées en route ?)' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.mesure_paniers_imports WHERE boutique_id = p_boutique AND import_id = p_import_id) THEN
    RAISE EXCEPTION 'Import refusé : % déjà passé (une seule fois par identifiant)', p_import_id USING ERRCODE = '23505';
  END IF;

  -- Chaque ligne : un objet, seulement les clés des compteurs, valeurs bornées.
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_lignes) e
    WHERE jsonb_typeof(e) <> 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(e) k WHERE k <> ALL (cles_permises))
       OR NOT (e ? 'heure') OR NOT (e ? 'produit_id')
       OR jsonb_typeof(e->'produit_id') <> 'string'
       OR NOT ((e->>'produit_id') = '' OR (e->>'produit_id') ~ '^[A-Za-z0-9-]{1,64}$')
       OR (e->>'heure') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:00:00(\.0+)?(Z|[+-]\d{2}:?\d{2})$'
       OR EXISTS (SELECT 1 FROM jsonb_each(e) c
                  WHERE c.key NOT IN ('heure', 'produit_id')
                    AND (jsonb_typeof(c.value) <> 'number' OR (c.value)::text !~ '^[0-9]{1,8}(\.[0-9]{1,2})?$'))
  ) THEN
    RAISE EXCEPTION 'Import refusé : ligne non conforme (clé inconnue, heure non ronde, produit ou compteur invalide)' USING ERRCODE = '22023';
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS _import_lignes (LIKE public.mesure_paniers_heure) ON COMMIT DROP;
  DELETE FROM _import_lignes;
  INSERT INTO _import_lignes
  SELECT p_boutique, (e->>'heure')::timestamptz, e->>'produit_id',
    coalesce((e->>'ajouts')::integer, 0), coalesce((e->>'retraits')::integer, 0),
    coalesce((e->>'valeur_ajoutee')::numeric, 0), coalesce((e->>'valeur_retiree')::numeric, 0),
    coalesce((e->>'demarres')::integer, 0), coalesce((e->>'au_paiement')::integer, 0),
    coalesce((e->>'payes')::integer, 0), coalesce((e->>'valeur_payee')::numeric, 0),
    coalesce((e->>'vides')::integer, 0), coalesce((e->>'abandonnes')::integer, 0),
    coalesce((e->>'valeur_abandonnee')::numeric, 0)
  FROM jsonb_array_elements(p_lignes) e;

  IF EXISTS (SELECT 1 FROM _import_lignes GROUP BY heure, produit_id HAVING count(*) > 1) THEN
    RAISE EXCEPTION 'Import refusé : ligne en double (même heure, même produit)' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM _import_lignes WHERE produit_id <> '' AND (demarres + au_paiement + payes + vides + abandonnes) > 0)
     OR EXISTS (SELECT 1 FROM _import_lignes WHERE produit_id = '' AND (ajouts + retraits) > 0) THEN
    RAISE EXCEPTION 'Import refusé : compteurs de panier sur une ligne produit, ou l''inverse' USING ERRCODE = '22023';
  END IF;

  SELECT min(heure), max(heure) INTO v_debut, v_fin FROM _import_lignes;
  IF v_fin >= date_trunc('hour', now()) THEN
    RAISE EXCEPTION 'Import refusé : heure en cours ou future (%)', v_fin USING ERRCODE = '22023';
  END IF;
  -- Aucun mélange avec la mesure en place ni avec un autre import : fenêtre vide exigée.
  IF EXISTS (SELECT 1 FROM public.mesure_paniers_heure
             WHERE boutique_id = p_boutique AND heure BETWEEN v_debut AND v_fin) THEN
    RAISE EXCEPTION 'Import refusé : la mesure contient déjà des heures entre % et % (doublon possible)', v_debut, v_fin
      USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.mesure_paniers_heure SELECT * FROM _import_lignes;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  SELECT array_agg(DISTINCT (heure AT TIME ZONE 'Europe/Paris')::date) INTO v_jours FROM _import_lignes;
  PERFORM public.paniers_mesure_recalculer_jours_v1(p_boutique, v_jours);

  SELECT jsonb_build_object(
    'lignes', count(*), 'produits', count(DISTINCT produit_id) FILTER (WHERE produit_id <> ''),
    'demarres', sum(demarres), 'au_paiement', sum(au_paiement), 'payes', sum(payes), 'valeur_payee', sum(valeur_payee),
    'abandonnes', sum(abandonnes), 'valeur_abandonnee', sum(valeur_abandonnee),
    'ajouts', sum(ajouts), 'valeur_ajoutee', sum(valeur_ajoutee), 'jours', cardinality(v_jours))
  INTO v_totaux FROM _import_lignes;

  INSERT INTO public.mesure_paniers_imports (boutique_id, import_id, source, debut, fin, lignes, empreinte, totaux)
  VALUES (p_boutique, p_import_id, p_source, v_debut, v_fin, p_lignes, v_empreinte, v_totaux);

  IF to_regclass('public.system_events') IS NOT NULL THEN
    INSERT INTO public.system_events (level, source, message, context)
    VALUES ('info', 'paniers-mesure', 'Historique anonyme importé : ' || p_import_id,
            jsonb_build_object('boutique', p_boutique, 'debut', v_debut, 'fin', v_fin, 'totaux', v_totaux));
  END IF;

  RETURN jsonb_build_object('import_id', p_import_id, 'debut', v_debut, 'fin', v_fin, 'inserees', v_n, 'totaux', v_totaux);
END;
$$;
REVOKE ALL ON FUNCTION public.paniers_mesure_importer_v1(text, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.paniers_mesure_importer_v1(text, text, text, jsonb, text) TO service_role;

-- Retrait exact : soustrait les lignes importées (gardées au registre), efface
-- les heures revenues à zéro, recalcule les jours touchés.
CREATE OR REPLACE FUNCTION public.paniers_mesure_retirer_import_v1(p_boutique text, p_import_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  imp public.mesure_paniers_imports%ROWTYPE;
  v_jours date[];
  v_n integer;
BEGIN
  SELECT * INTO imp FROM public.mesure_paniers_imports
   WHERE boutique_id = p_boutique AND import_id = p_import_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Retrait refusé : import % inconnu', p_import_id USING ERRCODE = '22023';
  END IF;
  IF imp.retire_le IS NOT NULL THEN
    RETURN jsonb_build_object('import_id', p_import_id, 'deja_retire_le', imp.retire_le);
  END IF;

  WITH l AS (
    SELECT (e->>'heure')::timestamptz AS heure, e->>'produit_id' AS produit_id,
      coalesce((e->>'ajouts')::integer, 0) ajouts, coalesce((e->>'retraits')::integer, 0) retraits,
      coalesce((e->>'valeur_ajoutee')::numeric, 0) valeur_ajoutee, coalesce((e->>'valeur_retiree')::numeric, 0) valeur_retiree,
      coalesce((e->>'demarres')::integer, 0) demarres, coalesce((e->>'au_paiement')::integer, 0) au_paiement,
      coalesce((e->>'payes')::integer, 0) payes, coalesce((e->>'valeur_payee')::numeric, 0) valeur_payee,
      coalesce((e->>'vides')::integer, 0) vides, coalesce((e->>'abandonnes')::integer, 0) abandonnes,
      coalesce((e->>'valeur_abandonnee')::numeric, 0) valeur_abandonnee
    FROM jsonb_array_elements(imp.lignes) e)
  UPDATE public.mesure_paniers_heure h SET
    ajouts = greatest(h.ajouts - l.ajouts, 0), retraits = greatest(h.retraits - l.retraits, 0),
    valeur_ajoutee = greatest(h.valeur_ajoutee - l.valeur_ajoutee, 0), valeur_retiree = greatest(h.valeur_retiree - l.valeur_retiree, 0),
    demarres = greatest(h.demarres - l.demarres, 0), au_paiement = greatest(h.au_paiement - l.au_paiement, 0),
    payes = greatest(h.payes - l.payes, 0), valeur_payee = greatest(h.valeur_payee - l.valeur_payee, 0),
    vides = greatest(h.vides - l.vides, 0), abandonnes = greatest(h.abandonnes - l.abandonnes, 0),
    valeur_abandonnee = greatest(h.valeur_abandonnee - l.valeur_abandonnee, 0)
  FROM l WHERE h.boutique_id = p_boutique AND h.heure = l.heure AND h.produit_id = l.produit_id;
  GET DIAGNOSTICS v_n = ROW_COUNT;

  DELETE FROM public.mesure_paniers_heure
   WHERE boutique_id = p_boutique AND heure BETWEEN imp.debut AND imp.fin
     AND ajouts = 0 AND retraits = 0 AND valeur_ajoutee = 0 AND valeur_retiree = 0 AND demarres = 0
     AND au_paiement = 0 AND payes = 0 AND valeur_payee = 0 AND vides = 0 AND abandonnes = 0 AND valeur_abandonnee = 0;

  SELECT array_agg(DISTINCT ((e->>'heure')::timestamptz AT TIME ZONE 'Europe/Paris')::date) INTO v_jours
    FROM jsonb_array_elements(imp.lignes) e;
  PERFORM public.paniers_mesure_recalculer_jours_v1(p_boutique, v_jours);

  UPDATE public.mesure_paniers_imports SET retire_le = now()
   WHERE boutique_id = p_boutique AND import_id = p_import_id;

  IF to_regclass('public.system_events') IS NOT NULL THEN
    INSERT INTO public.system_events (level, source, message, context)
    VALUES ('info', 'paniers-mesure', 'Historique anonyme retiré : ' || p_import_id,
            jsonb_build_object('boutique', p_boutique, 'lignes_soustraites', v_n));
  END IF;
  RETURN jsonb_build_object('import_id', p_import_id, 'lignes_soustraites', v_n, 'jours_recalcules', cardinality(v_jours));
END;
$$;
REVOKE ALL ON FUNCTION public.paniers_mesure_retirer_import_v1(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.paniers_mesure_retirer_import_v1(text, text) TO service_role;

-- Lecture pour l'écran Paniers : imports actifs, période et totaux seulement
-- (jamais leurs lignes), pour signaler la part d'historique reconstitué.
CREATE OR REPLACE FUNCTION public.paniers_mesure_imports_v1(p_boutique text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('import_id', import_id, 'source', source, 'debut', debut, 'fin', fin,
           'totaux', totaux, 'importe_le', importe_le) ORDER BY debut), '[]'::jsonb)
  FROM public.mesure_paniers_imports
  WHERE boutique_id = p_boutique AND retire_le IS NULL;
$$;
REVOKE ALL ON FUNCTION public.paniers_mesure_imports_v1(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.paniers_mesure_imports_v1(text) TO service_role;
