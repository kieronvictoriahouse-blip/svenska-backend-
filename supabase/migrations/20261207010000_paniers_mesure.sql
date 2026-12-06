-- ═══════════════════════════════════════════════════════════════
-- Paniers : mesure exemptée de consentement (7 décembre 2026)
--
-- Référence : PANIERS_VISIBILITE_RGPD.md, validé par le titulaire le
-- 6 décembre 2026. Trois compartiments strictement séparés :
--
-- C. Statistiques anonymes (mesure d'audience exemptée, lignes directrices
--    CNIL 2020-091 art. 5) — tous les visiteurs, sauf opposition :
--    - mesure_paniers_etat : état courant d'un panier sous un identifiant
--      aléatoire PROPRE AU PANIER (mid). Matière première jamais affichée,
--      jamais reliée à une commande, effacée au paiement, au vidage, à
--      l'opposition, et au plus tard 30 jours après la dernière activité.
--      Ni IP, ni navigateur, ni page, ni langue, ni e-mail.
--    - mesure_paniers_heure : compteurs anonymes par heure et par produit,
--      25 mois au plus (plafond CNIL de la mesure exemptée).
--    - mesure_paniers_jour : cumuls journaliers anonymes, 10 ans.
-- B. Transactionnel : vue paniers_commandes_jour_v1 sur orders (paiements
--    commencés, payés, abandonnés), base contractuelle, sans identité.
-- E. Détail panier par panier sous consentement : live_carts, inchangé
--    (7 jours), hors de cette migration.
--
-- Accès : rôle de service uniquement. Aucune colonne de commande,
-- d'e-mail ou de client dans ces tables (vérifié par les tests).
-- Les autres boutiques du backend partagé sont séparées par boutique_id.
-- ═══════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.mesure_paniers_etat (
  boutique_id text NOT NULL CHECK (boutique_id ~ '^[a-z]{2,8}$'),
  mid         uuid NOT NULL,
  lignes      jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(lignes) = 'object'),
  nb          integer NOT NULL DEFAULT 0 CHECK (nb BETWEEN 0 AND 6000),
  valeur      numeric(10,2) NOT NULL DEFAULT 0 CHECK (valeur >= 0),
  paiement    boolean NOT NULL DEFAULT false,
  cree_h      timestamptz NOT NULL,
  vu_5min     timestamptz NOT NULL,
  PRIMARY KEY (boutique_id, mid)
);
COMMENT ON TABLE public.mesure_paniers_etat IS
  'Mesure exemptée : état pseudonyme d''un panier (identifiant aléatoire propre au panier). Jamais affiché ni relié à une commande. Effacé au paiement, au vidage, à l''opposition, au plus tard 30 jours après la dernière activité.';
CREATE INDEX IF NOT EXISTS mesure_paniers_etat_vu ON public.mesure_paniers_etat (boutique_id, vu_5min);

CREATE TABLE IF NOT EXISTS public.mesure_paniers_heure (
  boutique_id       text NOT NULL CHECK (boutique_id ~ '^[a-z]{2,8}$'),
  heure             timestamptz NOT NULL CHECK (heure = date_trunc('hour', heure)),
  produit_id        text NOT NULL CHECK (produit_id = '' OR produit_id ~ '^[A-Za-z0-9-]{1,64}$'),
  ajouts            integer NOT NULL DEFAULT 0 CHECK (ajouts >= 0),
  retraits          integer NOT NULL DEFAULT 0 CHECK (retraits >= 0),
  valeur_ajoutee    numeric(12,2) NOT NULL DEFAULT 0 CHECK (valeur_ajoutee >= 0),
  valeur_retiree    numeric(12,2) NOT NULL DEFAULT 0 CHECK (valeur_retiree >= 0),
  demarres          integer NOT NULL DEFAULT 0 CHECK (demarres >= 0),
  au_paiement       integer NOT NULL DEFAULT 0 CHECK (au_paiement >= 0),
  payes             integer NOT NULL DEFAULT 0 CHECK (payes >= 0),
  valeur_payee      numeric(12,2) NOT NULL DEFAULT 0 CHECK (valeur_payee >= 0),
  vides             integer NOT NULL DEFAULT 0 CHECK (vides >= 0),
  abandonnes        integer NOT NULL DEFAULT 0 CHECK (abandonnes >= 0),
  valeur_abandonnee numeric(12,2) NOT NULL DEFAULT 0 CHECK (valeur_abandonnee >= 0),
  PRIMARY KEY (boutique_id, heure, produit_id)
);
COMMENT ON TABLE public.mesure_paniers_heure IS
  'Compteurs anonymes des paniers par heure (produit_id vide = ligne des paniers). Conservés 25 mois, puis seulement en cumuls journaliers.';

CREATE TABLE IF NOT EXISTS public.mesure_paniers_jour (
  boutique_id       text NOT NULL CHECK (boutique_id ~ '^[a-z]{2,8}$'),
  jour              date NOT NULL,
  produit_id        text NOT NULL CHECK (produit_id = '' OR produit_id ~ '^[A-Za-z0-9-]{1,64}$'),
  ajouts            integer NOT NULL DEFAULT 0 CHECK (ajouts >= 0),
  retraits          integer NOT NULL DEFAULT 0 CHECK (retraits >= 0),
  valeur_ajoutee    numeric(14,2) NOT NULL DEFAULT 0 CHECK (valeur_ajoutee >= 0),
  valeur_retiree    numeric(14,2) NOT NULL DEFAULT 0 CHECK (valeur_retiree >= 0),
  demarres          integer NOT NULL DEFAULT 0 CHECK (demarres >= 0),
  au_paiement       integer NOT NULL DEFAULT 0 CHECK (au_paiement >= 0),
  payes             integer NOT NULL DEFAULT 0 CHECK (payes >= 0),
  valeur_payee      numeric(14,2) NOT NULL DEFAULT 0 CHECK (valeur_payee >= 0),
  vides             integer NOT NULL DEFAULT 0 CHECK (vides >= 0),
  abandonnes        integer NOT NULL DEFAULT 0 CHECK (abandonnes >= 0),
  valeur_abandonnee numeric(14,2) NOT NULL DEFAULT 0 CHECK (valeur_abandonnee >= 0),
  PRIMARY KEY (boutique_id, jour, produit_id)
);
COMMENT ON TABLE public.mesure_paniers_jour IS
  'Cumuls journaliers anonymes des paniers (jour de Paris), conservés 10 ans.';

ALTER TABLE public.mesure_paniers_etat  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mesure_paniers_heure ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mesure_paniers_jour  ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mesure_paniers_etat, public.mesure_paniers_heure, public.mesure_paniers_jour FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.mesure_paniers_etat, public.mesure_paniers_heure, public.mesure_paniers_jour TO service_role;

-- Ajoute des compteurs à une heure (ligne panier '' ou ligne produit).
CREATE OR REPLACE FUNCTION public.paniers_mesure_ajouter_v1(
  p_boutique text, p_heure timestamptz, p_produit text, p_compteurs jsonb
) RETURNS void
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  INSERT INTO public.mesure_paniers_heure AS a (
    boutique_id, heure, produit_id, ajouts, retraits, valeur_ajoutee, valeur_retiree,
    demarres, au_paiement, payes, valeur_payee, vides, abandonnes, valeur_abandonnee)
  VALUES (p_boutique, date_trunc('hour', p_heure), p_produit,
    coalesce((p_compteurs->>'ajouts')::integer, 0), coalesce((p_compteurs->>'retraits')::integer, 0),
    coalesce((p_compteurs->>'valeur_ajoutee')::numeric, 0), coalesce((p_compteurs->>'valeur_retiree')::numeric, 0),
    coalesce((p_compteurs->>'demarres')::integer, 0), coalesce((p_compteurs->>'au_paiement')::integer, 0),
    coalesce((p_compteurs->>'payes')::integer, 0), coalesce((p_compteurs->>'valeur_payee')::numeric, 0),
    coalesce((p_compteurs->>'vides')::integer, 0), coalesce((p_compteurs->>'abandonnes')::integer, 0),
    coalesce((p_compteurs->>'valeur_abandonnee')::numeric, 0))
  ON CONFLICT (boutique_id, heure, produit_id) DO UPDATE SET
    ajouts = a.ajouts + excluded.ajouts,
    retraits = a.retraits + excluded.retraits,
    valeur_ajoutee = a.valeur_ajoutee + excluded.valeur_ajoutee,
    valeur_retiree = a.valeur_retiree + excluded.valeur_retiree,
    demarres = a.demarres + excluded.demarres,
    au_paiement = a.au_paiement + excluded.au_paiement,
    payes = a.payes + excluded.payes,
    valeur_payee = a.valeur_payee + excluded.valeur_payee,
    vides = a.vides + excluded.vides,
    abandonnes = a.abandonnes + excluded.abandonnes,
    valeur_abandonnee = a.valeur_abandonnee + excluded.valeur_abandonnee;
$$;

-- Paniers sans activité depuis 30 jours : comptés « abandonnés » à l'heure
-- de leur dernière activité, puis effacés. p_limite borne le travail d'un appel.
CREATE OR REPLACE FUNCTION public.paniers_mesure_expirer_v1(p_boutique text, p_limite integer DEFAULT 500)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  n integer := 0;
  r record;
BEGIN
  FOR r IN
    DELETE FROM public.mesure_paniers_etat e
    WHERE (e.boutique_id, e.mid) IN (
      SELECT x.boutique_id, x.mid FROM public.mesure_paniers_etat x
      WHERE (p_boutique IS NULL OR x.boutique_id = p_boutique) AND x.vu_5min < now() - interval '30 days'
      ORDER BY x.vu_5min LIMIT greatest(1, least(coalesce(p_limite, 500), 5000))
      FOR UPDATE SKIP LOCKED)
    RETURNING e.boutique_id, e.valeur, e.vu_5min
  LOOP
    PERFORM public.paniers_mesure_ajouter_v1(r.boutique_id, r.vu_5min, '',
      jsonb_build_object('abandonnes', 1, 'valeur_abandonnee', r.valeur));
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;

-- Une écriture de la vitrine.
-- p_action : 'etat' (instantané), 'paiement' (instantané au passage au
-- paiement), 'paye' (paiement abouti), 'effacer' (opposition : rien n'est compté).
-- p_lignes : {"<produit>": {"q": quantité, "p": prix unitaire catalogue}}, prix
-- calculés par le serveur, jamais repris du navigateur.
CREATE OR REPLACE FUNCTION public.paniers_mesurer_v1(
  p_boutique text, p_mid uuid, p_action text, p_lignes jsonb DEFAULT '{}'::jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  h timestamptz := date_trunc('hour', now());
  v5 timestamptz := date_bin('5 minutes', now(), timestamptz '2000-01-01 00:00:00+00');
  avant public.mesure_paniers_etat%ROWTYPE;
  nouveau boolean := false;
  v_lignes jsonb := '{}'::jsonb;
  d record;
  v_nb integer := 0;
  v_valeur numeric := 0;
BEGIN
  IF p_boutique IS NULL OR p_boutique !~ '^[a-z]{2,8}$' OR p_mid IS NULL
     OR p_action NOT IN ('etat', 'paiement', 'paye', 'effacer') THEN
    RETURN;
  END IF;

  PERFORM public.paniers_mesure_expirer_v1(p_boutique, 50);

  IF p_action = 'effacer' THEN
    DELETE FROM public.mesure_paniers_etat WHERE boutique_id = p_boutique AND mid = p_mid;
    RETURN;
  END IF;

  IF p_action = 'paye' THEN
    DELETE FROM public.mesure_paniers_etat WHERE boutique_id = p_boutique AND mid = p_mid
      RETURNING * INTO avant;
    IF FOUND THEN
      PERFORM public.paniers_mesure_ajouter_v1(p_boutique, h, '',
        jsonb_build_object('payes', 1, 'valeur_payee', avant.valeur));
    END IF;
    RETURN;
  END IF;

  -- Lignes nettoyées : produit valide, quantité 1..99, prix 0..10 000, 60 lignes au plus.
  IF jsonb_typeof(p_lignes) = 'object' THEN
    SELECT coalesce(jsonb_object_agg(k, jsonb_build_object('q', q, 'p', p)), '{}'::jsonb),
           coalesce(sum(q), 0), coalesce(sum(q * p), 0)
      INTO v_lignes, v_nb, v_valeur
    FROM (
      SELECT e.key AS k,
             least(greatest(floor((e.value->>'q')::numeric), 0), 99)::integer AS q,
             round(least(greatest((e.value->>'p')::numeric, 0), 10000), 2) AS p
      FROM jsonb_each(p_lignes) e
      WHERE e.key ~ '^[A-Za-z0-9-]{1,64}$' AND jsonb_typeof(e.value) = 'object'
        AND (e.value->>'q') ~ '^[0-9]{1,4}(\.[0-9]+)?$' AND (e.value->>'p') ~ '^[0-9]{1,6}(\.[0-9]{1,4})?$'
      LIMIT 60
    ) x WHERE q > 0;
  END IF;

  INSERT INTO public.mesure_paniers_etat (boutique_id, mid, cree_h, vu_5min)
  SELECT p_boutique, p_mid, h, v5 WHERE v_nb > 0
  ON CONFLICT (boutique_id, mid) DO NOTHING
  RETURNING true INTO nouveau;
  nouveau := coalesce(nouveau, false);

  SELECT * INTO avant FROM public.mesure_paniers_etat
  WHERE boutique_id = p_boutique AND mid = p_mid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;  -- panier vide jamais mesuré : rien à compter
  END IF;

  -- Ajouts et retraits par produit, valorisés au prix catalogue (retrait : prix mémorisé).
  FOR d IN
    SELECT coalesce(n.k, a.k) AS produit,
           coalesce((n.v->>'q')::integer, 0) - coalesce((a.v->>'q')::integer, 0) AS delta,
           coalesce((n.v->>'p')::numeric, (a.v->>'p')::numeric, 0) AS prix_ajout,
           coalesce((a.v->>'p')::numeric, (n.v->>'p')::numeric, 0) AS prix_retrait
    FROM (SELECT key AS k, value AS v FROM jsonb_each(v_lignes)) n
    FULL JOIN (SELECT key AS k, value AS v FROM jsonb_each(avant.lignes)) a ON a.k = n.k
  LOOP
    IF d.delta > 0 THEN
      PERFORM public.paniers_mesure_ajouter_v1(p_boutique, h, d.produit,
        jsonb_build_object('ajouts', d.delta, 'valeur_ajoutee', d.delta * d.prix_ajout));
    ELSIF d.delta < 0 THEN
      PERFORM public.paniers_mesure_ajouter_v1(p_boutique, h, d.produit,
        jsonb_build_object('retraits', -d.delta, 'valeur_retiree', -d.delta * d.prix_retrait));
    END IF;
  END LOOP;

  IF v_nb = 0 THEN
    DELETE FROM public.mesure_paniers_etat WHERE boutique_id = p_boutique AND mid = p_mid;
    PERFORM public.paniers_mesure_ajouter_v1(p_boutique, h, '', jsonb_build_object('vides', 1));
    RETURN;
  END IF;

  IF nouveau THEN
    PERFORM public.paniers_mesure_ajouter_v1(p_boutique, h, '', jsonb_build_object('demarres', 1));
  END IF;
  IF p_action = 'paiement' AND NOT avant.paiement THEN
    PERFORM public.paniers_mesure_ajouter_v1(p_boutique, h, '', jsonb_build_object('au_paiement', 1));
  END IF;

  UPDATE public.mesure_paniers_etat
     SET lignes = v_lignes, nb = v_nb, valeur = round(v_valeur, 2),
         paiement = avant.paiement OR p_action = 'paiement', vu_5min = v5
   WHERE boutique_id = p_boutique AND mid = p_mid;
END;
$$;

-- Compteurs envoyés par les pages encore en cache (format v2, sans identifiant).
CREATE OR REPLACE FUNCTION public.paniers_mesure_compteurs_v1(p_boutique text, p_demarres integer, p_lignes jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  h timestamptz := date_trunc('hour', now());
  l record;
BEGIN
  IF p_boutique IS NULL OR p_boutique !~ '^[a-z]{2,8}$' THEN RETURN; END IF;
  IF coalesce(p_demarres, 0) > 0 THEN
    PERFORM public.paniers_mesure_ajouter_v1(p_boutique, h, '', jsonb_build_object('demarres', 1));
  END IF;
  IF jsonb_typeof(p_lignes) = 'array' THEN
    FOR l IN
      SELECT x.id, least(greatest(coalesce(x.ajouts, 0), 0), 99) AS ajouts, least(greatest(coalesce(x.retraits, 0), 0), 99) AS retraits
      FROM (SELECT * FROM jsonb_to_recordset(p_lignes) AS r(id text, ajouts integer, retraits integer) LIMIT 60) x
      WHERE x.id ~ '^[A-Za-z0-9-]{1,64}$'
    LOOP
      IF l.ajouts + l.retraits > 0 THEN
        PERFORM public.paniers_mesure_ajouter_v1(p_boutique, h, l.id,
          jsonb_build_object('ajouts', l.ajouts, 'retraits', l.retraits));
      END IF;
    END LOOP;
  END IF;
END;
$$;

-- Entretien quotidien (orchestrateur) : expirations, cumuls journaliers,
-- rétentions. Idempotent : les cumuls des 40 derniers jours sont recalculés
-- (remplacés, pas additionnés) ; les plus anciens ne bougent plus.
CREATE OR REPLACE FUNCTION public.paniers_mesure_entretien_v1()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  expires integer;
  jours integer;
  heures_purgees integer;
  jours_purges integer;
  detail_purge integer;
BEGIN
  expires := public.paniers_mesure_expirer_v1(NULL, 5000);

  INSERT INTO public.mesure_paniers_jour AS j (
    boutique_id, jour, produit_id, ajouts, retraits, valeur_ajoutee, valeur_retiree,
    demarres, au_paiement, payes, valeur_payee, vides, abandonnes, valeur_abandonnee)
  SELECT boutique_id, (heure AT TIME ZONE 'Europe/Paris')::date, produit_id,
    sum(ajouts), sum(retraits), sum(valeur_ajoutee), sum(valeur_retiree),
    sum(demarres), sum(au_paiement), sum(payes), sum(valeur_payee), sum(vides), sum(abandonnes), sum(valeur_abandonnee)
  FROM public.mesure_paniers_heure
  -- Jours entiers seulement : un jour coupé par la borne serait remplacé par un cumul partiel.
  WHERE (heure AT TIME ZONE 'Europe/Paris')::date >= (now() AT TIME ZONE 'Europe/Paris')::date - 40
     OR NOT EXISTS (SELECT 1 FROM public.mesure_paniers_jour)
  GROUP BY 1, 2, 3
  ON CONFLICT (boutique_id, jour, produit_id) DO UPDATE SET
    ajouts = excluded.ajouts, retraits = excluded.retraits,
    valeur_ajoutee = excluded.valeur_ajoutee, valeur_retiree = excluded.valeur_retiree,
    demarres = excluded.demarres, au_paiement = excluded.au_paiement, payes = excluded.payes,
    valeur_payee = excluded.valeur_payee, vides = excluded.vides, abandonnes = excluded.abandonnes,
    valeur_abandonnee = excluded.valeur_abandonnee;
  GET DIAGNOSTICS jours = ROW_COUNT;

  DELETE FROM public.mesure_paniers_heure WHERE heure < now() - interval '25 months';
  GET DIAGNOSTICS heures_purgees = ROW_COUNT;
  DELETE FROM public.mesure_paniers_jour WHERE jour < (now() AT TIME ZONE 'Europe/Paris')::date - interval '10 years';
  GET DIAGNOSTICS jours_purges = ROW_COUNT;
  -- Détail sous consentement : 7 jours, même sans trafic.
  DELETE FROM public.live_carts WHERE updated_at < now() - interval '7 days';
  GET DIAGNOSTICS detail_purge = ROW_COUNT;

  RETURN jsonb_build_object('expires', expires, 'jours_recalcules', jours, 'heures_purgees', heures_purgees,
    'jours_purges', jours_purges, 'detail_consentement_purge', detail_purge);
END;
$$;

REVOKE ALL ON FUNCTION public.paniers_mesure_ajouter_v1(text, timestamptz, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.paniers_mesure_expirer_v1(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.paniers_mesurer_v1(text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.paniers_mesure_compteurs_v1(text, integer, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.paniers_mesure_entretien_v1() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.paniers_mesure_ajouter_v1(text, timestamptz, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.paniers_mesure_expirer_v1(text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.paniers_mesurer_v1(text, uuid, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.paniers_mesure_compteurs_v1(text, integer, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.paniers_mesure_entretien_v1() TO service_role;

-- Photographie anonyme des paniers ouverts : seuls des totaux sortent de la
-- base, jamais une ligne de mesure_paniers_etat. Tranches de valeur de moins
-- de 3 paniers masquées (null) pour qu'aucun panier isolé ne se lise.
CREATE OR REPLACE FUNCTION public.paniers_mesure_resume_v1(p_boutique text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH e AS (
    SELECT nb, valeur, paiement, lignes, vu_5min >= now() - interval '35 minutes' AS actif
    FROM public.mesure_paniers_etat
    WHERE boutique_id = p_boutique AND vu_5min >= now() - interval '30 days'
  ), t AS (
    SELECT CASE WHEN valeur < 20 THEN 'moins_20' WHEN valeur < 40 THEN '20_40' WHEN valeur < 60 THEN '40_60'
                WHEN valeur < 100 THEN '60_100' ELSE '100_plus' END AS tranche, count(*) AS n
    FROM e GROUP BY 1
  ), p AS (
    SELECT l.key AS produit_id, sum((l.value->>'q')::integer) AS quantite, count(*) AS paniers,
           sum((l.value->>'q')::integer) FILTER (WHERE e.actif) AS quantite_active
    FROM e, jsonb_each(e.lignes) l GROUP BY 1 ORDER BY 2 DESC, 1 LIMIT 15
  )
  SELECT jsonb_build_object(
    'actifs', (SELECT count(*) FROM e WHERE actif),
    'actifs_valeur', (SELECT coalesce(sum(valeur), 0) FROM e WHERE actif),
    'actifs_articles', (SELECT coalesce(sum(nb), 0) FROM e WHERE actif),
    'actifs_au_paiement', (SELECT count(*) FROM e WHERE actif AND paiement),
    'en_sommeil', (SELECT count(*) FROM e WHERE NOT actif),
    'en_sommeil_valeur', (SELECT coalesce(sum(valeur), 0) FROM e WHERE NOT actif),
    'en_sommeil_au_paiement', (SELECT count(*) FROM e WHERE NOT actif AND paiement),
    'tranches', (SELECT coalesce(jsonb_object_agg(tranche, CASE WHEN n >= 3 THEN n END), '{}'::jsonb) FROM t),
    'produits', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', produit_id, 'quantite', quantite,
                   'paniers', paniers, 'quantite_active', coalesce(quantite_active, 0))), '[]'::jsonb) FROM p)
  );
$$;
REVOKE ALL ON FUNCTION public.paniers_mesure_resume_v1(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.paniers_mesure_resume_v1(text) TO service_role;

-- Compteurs d'une période (au plus 25 mois : au-delà, mesure_paniers_jour).
-- Série par heure (p_par_heure) ou par jour de Paris.
CREATE OR REPLACE FUNCTION public.paniers_mesure_periode_v1(p_boutique text, p_depuis timestamptz, p_par_heure boolean)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH h AS (
    SELECT * FROM public.mesure_paniers_heure
    WHERE boutique_id = p_boutique AND heure >= date_trunc('hour', p_depuis)
  ), pr AS (
    SELECT produit_id, sum(ajouts) AS ajouts, sum(retraits) AS retraits,
           sum(valeur_ajoutee) AS valeur_ajoutee, sum(valeur_retiree) AS valeur_retiree
    FROM h WHERE produit_id <> '' GROUP BY 1
  ), s AS (
    SELECT CASE WHEN p_par_heure THEN to_char(heure AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD"T"HH24')
                ELSE to_char(heure AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') END AS t,
           sum(demarres) AS demarres, sum(ajouts) AS ajouts, sum(au_paiement) AS au_paiement,
           sum(payes) AS payes, sum(abandonnes) AS abandonnes
    FROM h GROUP BY 1
  )
  SELECT jsonb_build_object(
    'demarres', coalesce(sum(demarres), 0), 'au_paiement', coalesce(sum(au_paiement), 0),
    'payes', coalesce(sum(payes), 0), 'valeur_payee', coalesce(sum(valeur_payee), 0),
    'vides', coalesce(sum(vides), 0), 'abandonnes', coalesce(sum(abandonnes), 0),
    'valeur_abandonnee', coalesce(sum(valeur_abandonnee), 0),
    'ajouts', (SELECT coalesce(sum(ajouts), 0) FROM pr), 'retraits', (SELECT coalesce(sum(retraits), 0) FROM pr),
    'valeur_ajoutee', (SELECT coalesce(sum(valeur_ajoutee), 0) FROM pr),
    'valeur_retiree', (SELECT coalesce(sum(valeur_retiree), 0) FROM pr),
    'produits_ajoutes', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.ajouts DESC, x.produit_id), '[]'::jsonb)
      FROM (SELECT * FROM pr WHERE ajouts > 0 ORDER BY ajouts DESC, produit_id LIMIT 12) x),
    'produits_retires', (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.retraits DESC, x.produit_id), '[]'::jsonb)
      FROM (SELECT * FROM pr WHERE retraits > 0 ORDER BY retraits DESC, produit_id LIMIT 8) x),
    'serie', (SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.t), '[]'::jsonb) FROM s)
  )
  FROM h WHERE produit_id = '';
$$;
REVOKE ALL ON FUNCTION public.paniers_mesure_periode_v1(text, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.paniers_mesure_periode_v1(text, timestamptz, boolean) TO service_role;

-- B. Transactionnel, sans identité : paiements commencés, payés, abandonnés par jour de Paris.
-- Les brouillons annulés (doublons d'une même tentative) ne comptent pas comme paiements commencés.
CREATE OR REPLACE VIEW public.paniers_commandes_jour_v1
WITH (security_invoker = true) AS
SELECT o.boutique_id,
       (o.created_at AT TIME ZONE 'Europe/Paris')::date AS jour,
       count(*) FILTER (WHERE o.status <> 'cancelled') AS paiements_commences,
       count(*) FILTER (WHERE o.status IN ('paid', 'confirmed', 'preparing', 'partial', 'shipped', 'delivered', 'refunded')) AS payes,
       count(*) FILTER (WHERE o.status = 'abandoned') AS abandonnes,
       count(*) FILTER (WHERE o.status = 'pending') AS en_attente,
       coalesce(sum(coalesce(o.total_eur, CASE WHEN o.currency IS NULL OR o.currency = 'EUR' THEN o.total END))
         FILTER (WHERE o.status <> 'cancelled'), 0)::numeric(14,2) AS valeur_commencee,
       coalesce(sum(coalesce(o.total_eur, CASE WHEN o.currency IS NULL OR o.currency = 'EUR' THEN o.total END))
         FILTER (WHERE o.status IN ('paid', 'confirmed', 'preparing', 'partial', 'shipped', 'delivered', 'refunded')), 0)::numeric(14,2) AS valeur_payee
FROM public.orders o
WHERE o.is_test = false AND coalesce(o.exclude_from_stats, false) = false
GROUP BY 1, 2;
REVOKE ALL ON public.paniers_commandes_jour_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.paniers_commandes_jour_v1 TO service_role;

-- Reprise des compteurs v2 existants (sans valeur ni boutique : boutique par défaut).
INSERT INTO public.mesure_paniers_heure (boutique_id, heure, produit_id, ajouts, retraits, demarres)
SELECT 'sc', a.heure, a.produit_id, a.ajouts, a.retraits, a.demarres
FROM public.paniers_agregats a
WHERE a.produit_id = '' OR a.produit_id ~ '^[A-Za-z0-9-]{1,64}$'
ON CONFLICT (boutique_id, heure, produit_id) DO NOTHING;
