-- ═══════════════════════════════════════════════════════════════
-- Paniers : mesure exemptée de consentement (7 décembre 2026)
--
-- Référence : PANIERS_VISIBILITE_RGPD.md, validé par le titulaire le
-- 6 décembre 2026. Trois compartiments strictement séparés :
--
-- C. Mesure d'audience exemptée (lignes directrices CNIL 2020-091 art. 5),
--    tous les visiteurs, sauf opposition :
--    - mesure_paniers_etat : état courant d'un panier sous un identifiant
--      aléatoire PROPRE AU PANIER (mid). Donnée PSEUDONYME (pas anonyme) :
--      matière première jamais affichée, jamais lue avec une commande, le
--      détail sous consentement ou une tentative de paiement (test statique),
--      effacée au paiement, au vidage, à l'opposition, et au plus tard
--      30 jours après la dernière activité. Ni IP, ni navigateur, ni page,
--      ni langue, ni e-mail.
--    - mesure_paniers_heure : compteurs par heure et par produit, 25 mois au
--      plus (plafond CNIL de la mesure exemptée).
--    - mesure_paniers_jour : cumuls journaliers, 10 ans.
--    Sorties (statistiques anonymes) : aucune valeur ni aucun produit sous
--    3 paniers, aucun détail par produit sur moins de 24 heures.
--    Plafonds en base (mesure_paniers_plafonds) : nouveaux paniers par heure,
--    paniers suivis, articles par envoi ; heures anormales signalées.
-- B. Transactionnel : vue paniers_commandes_jour_v1 sur orders (paiements
--    commencés, payés, abandonnés), base contractuelle, sans identité.
-- E. Détail panier par panier sous consentement : live_carts, inchangé
--    (7 jours), hors de cette migration.
--
-- Accès : rôle de service uniquement. Aucune colonne de commande,
-- d'e-mail ou de client dans ces tables (vérifié par les tests).
-- Les autres boutiques du backend partagé sont séparées par boutique_id.
-- Prérequis : public.system_events (20261207005900, rattrapage de 048).
-- ═══════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF to_regclass('public.system_events') IS NULL THEN
    RAISE EXCEPTION '20261207010000_paniers_mesure : appliquer 20261207005900_system_events d''abord';
  END IF;
END $$;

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

-- Plafonds contre le gonflement des compteurs par des envois forgés (l'en-tête
-- Origin ne prouve rien hors navigateur). Réglables par boutique.
CREATE TABLE IF NOT EXISTS public.mesure_paniers_plafonds (
  boutique_id         text PRIMARY KEY CHECK (boutique_id ~ '^[a-z]{2,8}$'),
  nouveaux_par_heure  integer NOT NULL DEFAULT 200 CHECK (nouveaux_par_heure BETWEEN 1 AND 100000),
  paniers_max         integer NOT NULL DEFAULT 20000 CHECK (paniers_max BETWEEN 1 AND 1000000),
  articles_par_envoi  integer NOT NULL DEFAULT 200 CHECK (articles_par_envoi BETWEEN 1 AND 6000),
  mouvements_par_heure integer NOT NULL DEFAULT 3000 CHECK (mouvements_par_heure BETWEEN 1 AND 1000000)
);
COMMENT ON TABLE public.mesure_paniers_plafonds IS
  'Plafonds de la mesure des paniers : nouveaux paniers par heure, paniers suivis, articles par envoi, ajouts + retraits comptés par heure. Sans ligne : valeurs par défaut.';
INSERT INTO public.mesure_paniers_plafonds (boutique_id) VALUES ('sc') ON CONFLICT DO NOTHING;

ALTER TABLE public.mesure_paniers_etat  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mesure_paniers_heure ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mesure_paniers_jour  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mesure_paniers_plafonds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.mesure_paniers_etat, public.mesure_paniers_heure, public.mesure_paniers_jour, public.mesure_paniers_plafonds
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.mesure_paniers_etat, public.mesure_paniers_heure, public.mesure_paniers_jour TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.mesure_paniers_plafonds TO service_role;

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
  pl record;
BEGIN
  IF p_boutique IS NULL OR p_boutique !~ '^[a-z]{2,8}$' OR p_mid IS NULL
     OR p_action NOT IN ('etat', 'paiement', 'paye', 'effacer') THEN
    RETURN;
  END IF;
  SELECT coalesce(x.nouveaux_par_heure, 200) AS nouveaux_par_heure, coalesce(x.paniers_max, 20000) AS paniers_max,
         coalesce(x.articles_par_envoi, 200) AS articles_par_envoi, coalesce(x.mouvements_par_heure, 3000) AS mouvements_par_heure
    INTO pl
  FROM (SELECT 1) u LEFT JOIN public.mesure_paniers_plafonds x ON x.boutique_id = p_boutique;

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

  -- Lignes nettoyées : produit valide, quantité 1..99, prix 0..10 000, 60 lignes non vides au plus.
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
  -- Envoi au-delà du plafond d'articles : ignoré en entier (aucun vrai panier n'y arrive).
  IF v_nb > pl.articles_par_envoi THEN
    RETURN;
  END IF;

  -- Nouveau panier seulement sous les plafonds de l'heure et du nombre de paniers suivis.
  IF v_nb > 0 AND NOT EXISTS (SELECT 1 FROM public.mesure_paniers_etat WHERE boutique_id = p_boutique AND mid = p_mid) THEN
    IF coalesce((SELECT demarres FROM public.mesure_paniers_heure
                 WHERE boutique_id = p_boutique AND heure = h AND produit_id = ''), 0) >= pl.nouveaux_par_heure
       OR (SELECT count(*) FROM public.mesure_paniers_etat WHERE boutique_id = p_boutique) >= pl.paniers_max THEN
      RETURN;
    END IF;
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
  -- Au-delà du plafond horaire de mouvements, l'état suit mais rien n'est plus compté
  -- (un même identifiant qui oscille ne gonfle pas les ajouts).
  IF coalesce((SELECT sum(ajouts + retraits) FROM public.mesure_paniers_heure
               WHERE boutique_id = p_boutique AND heure = h AND produit_id <> ''), 0) < pl.mouvements_par_heure THEN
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
  END IF;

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
  v_max_heure integer := coalesce((SELECT nouveaux_par_heure FROM public.mesure_paniers_plafonds WHERE boutique_id = p_boutique), 200);
  v_max_envoi integer := coalesce((SELECT articles_par_envoi FROM public.mesure_paniers_plafonds WHERE boutique_id = p_boutique), 200);
  v_max_mvt integer := coalesce((SELECT mouvements_par_heure FROM public.mesure_paniers_plafonds WHERE boutique_id = p_boutique), 3000);
BEGIN
  IF p_boutique IS NULL OR p_boutique !~ '^[a-z]{2,8}$' THEN RETURN; END IF;
  -- Mêmes plafonds horaires que la voie v3 ; envoi au-delà du plafond d'articles ignoré.
  IF coalesce((SELECT demarres FROM public.mesure_paniers_heure
               WHERE boutique_id = p_boutique AND heure = h AND produit_id = ''), 0) >= v_max_heure
     OR coalesce((SELECT sum(ajouts + retraits) FROM public.mesure_paniers_heure
                  WHERE boutique_id = p_boutique AND heure = h AND produit_id <> ''), 0) >= v_max_mvt THEN
    RETURN;
  END IF;
  IF jsonb_typeof(p_lignes) = 'array' AND (
       SELECT coalesce(sum(least(greatest(coalesce(r.ajouts, 0), 0), 99) + least(greatest(coalesce(r.retraits, 0), 0), 99)), 0)
       FROM (SELECT * FROM jsonb_to_recordset(p_lignes) AS x(id text, ajouts integer, retraits integer) LIMIT 60) r) > v_max_envoi THEN
    RETURN;
  END IF;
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
  anormales jsonb;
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

  -- Heures anormales des dernières 24 heures entières (méthode statistique, sans IA) :
  -- paniers démarrés ou mouvements au-delà de max(plancher, 4 × moyenne horaire des
  -- 28 jours précédents + marge). Signalées dans system_events, une fois par jour.
  WITH base AS (
    SELECT boutique_id,
           sum(demarres) FILTER (WHERE produit_id = '')::numeric / (28 * 24) AS demarres_moy,
           sum(ajouts + retraits) FILTER (WHERE produit_id <> '')::numeric / (28 * 24) AS mouvements_moy
    FROM public.mesure_paniers_heure
    WHERE heure >= date_trunc('hour', now()) - interval '29 days' AND heure < date_trunc('hour', now()) - interval '24 hours'
    GROUP BY 1
  ), recent AS (
    SELECT boutique_id, heure,
           sum(demarres) FILTER (WHERE produit_id = '') AS demarres,
           sum(ajouts + retraits) FILTER (WHERE produit_id <> '') AS mouvements
    FROM public.mesure_paniers_heure
    WHERE heure >= date_trunc('hour', now()) - interval '24 hours' AND heure < date_trunc('hour', now())
    GROUP BY 1, 2
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('boutique', r.boutique_id, 'heure', r.heure,
           'demarres', coalesce(r.demarres, 0), 'mouvements', coalesce(r.mouvements, 0)) ORDER BY r.heure), '[]'::jsonb)
    INTO anormales
  FROM recent r LEFT JOIN base b USING (boutique_id)
  WHERE coalesce(r.demarres, 0) > greatest(20, 4 * coalesce(b.demarres_moy, 0) + 10)
     OR coalesce(r.mouvements, 0) > greatest(200, 4 * coalesce(b.mouvements_moy, 0) + 50);
  IF jsonb_array_length(anormales) > 0 AND NOT EXISTS (
       SELECT 1 FROM public.system_events
       WHERE fingerprint = 'paniers-mesure-anomalie-' || to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD')) THEN
    INSERT INTO public.system_events (level, source, message, context, fingerprint)
    VALUES ('warn', 'paniers-mesure', 'Heures anormales dans la mesure des paniers (envois forgés possibles)',
            jsonb_build_object('heures', anormales),
            'paniers-mesure-anomalie-' || to_char(now() AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD'));
  END IF;

  RETURN jsonb_build_object('expires', expires, 'jours_recalcules', jours, 'heures_purgees', heures_purgees,
    'jours_purges', jours_purges, 'detail_consentement_purge', detail_purge, 'heures_anormales', anormales);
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

-- Photographie des paniers ouverts, en statistiques anonymes : seuls des
-- totaux sortent de la base, jamais une ligne de mesure_paniers_etat.
-- Sous 3 paniers, aucune valeur, aucun nombre d'articles ni de passages au
-- paiement (null) ; un produit n'apparaît que s'il est dans 3 paniers au
-- moins ; une tranche de valeur de moins de 3 paniers est masquée.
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
  ), g AS (
    SELECT actif, count(*) AS n, sum(valeur) AS valeur, sum(nb) AS articles, count(*) FILTER (WHERE paiement) AS au_paiement
    FROM e GROUP BY 1
  ), t AS (
    SELECT CASE WHEN valeur < 20 THEN 'moins_20' WHEN valeur < 40 THEN '20_40' WHEN valeur < 60 THEN '40_60'
                WHEN valeur < 100 THEN '60_100' ELSE '100_plus' END AS tranche, count(*) AS n
    FROM e GROUP BY 1
  ), p AS (
    SELECT l.key AS produit_id, sum((l.value->>'q')::integer) AS quantite, count(*) AS paniers,
           count(*) FILTER (WHERE e.actif) AS paniers_actifs
    FROM e, jsonb_each(e.lignes) l GROUP BY 1 HAVING count(*) >= 3 ORDER BY 2 DESC, 1 LIMIT 15
  )
  SELECT jsonb_build_object(
    'seuil', 3,
    'actifs', coalesce((SELECT n FROM g WHERE actif), 0),
    'actifs_valeur', (SELECT valeur FROM g WHERE actif AND n >= 3),
    'actifs_articles', (SELECT articles FROM g WHERE actif AND n >= 3),
    'actifs_au_paiement', (SELECT au_paiement FROM g WHERE actif AND n >= 3),
    'en_sommeil', coalesce((SELECT n FROM g WHERE NOT actif), 0),
    'en_sommeil_valeur', (SELECT valeur FROM g WHERE NOT actif AND n >= 3),
    'en_sommeil_au_paiement', (SELECT au_paiement FROM g WHERE NOT actif AND n >= 3),
    'tranches', (SELECT coalesce(jsonb_object_agg(tranche, CASE WHEN n >= 3 THEN n END), '{}'::jsonb) FROM t),
    'produits', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', produit_id, 'quantite', quantite,
                   'paniers', paniers) ORDER BY quantite DESC, produit_id), '[]'::jsonb) FROM p)
  );
$$;
REVOKE ALL ON FUNCTION public.paniers_mesure_resume_v1(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.paniers_mesure_resume_v1(text) TO service_role;

-- Compteurs d'une période (au plus 25 mois : au-delà, mesure_paniers_jour).
-- Série par heure (p_par_heure) ou par jour de Paris, en nombres seulement.
-- Statistiques anonymes : période d'au moins 24 heures (une plus courte est
-- élargie) ; détail par produit et montants masqués sous 3 paniers démarrés ;
-- un produit n'est cité qu'à partir de 3 ajouts (ou retraits) ; chaque point
-- de la série sous 3 paniers démarrés ne garde que ce nombre, et si ces points
-- masqués totalisent moins de 3 paniers, le plus petit point visible l'est aussi
-- (sinon leur somme se déduirait des totaux).
CREATE OR REPLACE FUNCTION public.paniers_mesure_periode_v1(p_boutique text, p_depuis timestamptz, p_par_heure boolean)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH b AS (
    SELECT least(coalesce(p_depuis, now() - interval '24 hours'), now() - interval '24 hours') AS depuis
  ), h AS (
    SELECT m.* FROM public.mesure_paniers_heure m, b
    WHERE m.boutique_id = p_boutique AND m.heure >= date_trunc('hour', b.depuis)
  ), ok AS (
    SELECT coalesce(sum(demarres), 0) >= 3 AS assez FROM h WHERE produit_id = ''
  ), pr AS (
    SELECT produit_id, sum(ajouts) AS ajouts, sum(retraits) AS retraits,
           sum(valeur_ajoutee) AS valeur_ajoutee, sum(valeur_retiree) AS valeur_retiree
    FROM h WHERE produit_id <> '' GROUP BY 1
  ), s0 AS (
    SELECT CASE WHEN p_par_heure THEN to_char(heure AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD"T"HH24')
                ELSE to_char(heure AT TIME ZONE 'Europe/Paris', 'YYYY-MM-DD') END AS t,
           sum(demarres) AS demarres, sum(ajouts) AS ajouts, sum(au_paiement) AS au_paiement,
           sum(payes) AS payes, sum(abandonnes) AS abandonnes
    FROM h GROUP BY 1
  ), s1 AS (
    -- Chaque point de la série est masqué lui aussi sous 3 paniers démarrés : un point
    -- d'un seul panier se rapprocherait de l'heure d'une commande (contre-audit Conversion).
    SELECT s0.*, s0.demarres < 3 AS cache FROM s0
  ), sec AS (
    -- Suppression secondaire (second contre-audit Conversion) : les totaux de la période
    -- moins les points visibles donnent la somme des points masqués. Si ces points
    -- totalisent moins de 3 paniers démarrés (0 compris : un panier démarré plus tôt peut
    -- payer dans une heure masquée), on masque aussi le plus petit point visible ; le
    -- groupe masqué compte alors au moins 3 paniers démarrés.
    SELECT v.t FROM s1 v
    WHERE NOT v.cache
      AND EXISTS (SELECT 1 FROM s1 c WHERE c.cache)
      AND (SELECT coalesce(sum(c.demarres), 0) FROM s1 c WHERE c.cache) < 3
    ORDER BY v.demarres, v.t
    LIMIT 1
  ), s AS (
    SELECT s1.t, s1.demarres,
           CASE WHEN NOT s1.cache AND sec.t IS NULL THEN s1.ajouts END AS ajouts,
           CASE WHEN NOT s1.cache AND sec.t IS NULL THEN s1.au_paiement END AS au_paiement,
           CASE WHEN NOT s1.cache AND sec.t IS NULL THEN s1.payes END AS payes,
           CASE WHEN NOT s1.cache AND sec.t IS NULL THEN s1.abandonnes END AS abandonnes
    FROM s1 LEFT JOIN sec ON sec.t = s1.t
  )
  SELECT jsonb_build_object(
    'depuis', (SELECT depuis FROM b), 'seuil', 3, 'masque', NOT (SELECT assez FROM ok),
    'demarres', coalesce(sum(demarres), 0), 'au_paiement', coalesce(sum(au_paiement), 0),
    'payes', coalesce(sum(payes), 0),
    'valeur_payee', CASE WHEN (SELECT assez FROM ok) THEN coalesce(sum(valeur_payee), 0) END,
    'vides', coalesce(sum(vides), 0), 'abandonnes', coalesce(sum(abandonnes), 0),
    'valeur_abandonnee', CASE WHEN (SELECT assez FROM ok) THEN coalesce(sum(valeur_abandonnee), 0) END,
    'ajouts', (SELECT coalesce(sum(ajouts), 0) FROM pr), 'retraits', (SELECT coalesce(sum(retraits), 0) FROM pr),
    'valeur_ajoutee', CASE WHEN (SELECT assez FROM ok) THEN (SELECT coalesce(sum(valeur_ajoutee), 0) FROM pr) END,
    'valeur_retiree', CASE WHEN (SELECT assez FROM ok) THEN (SELECT coalesce(sum(valeur_retiree), 0) FROM pr) END,
    'produits_ajoutes', CASE WHEN (SELECT assez FROM ok) THEN
      (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.ajouts DESC, x.produit_id), '[]'::jsonb)
       FROM (SELECT * FROM pr WHERE ajouts >= 3 ORDER BY ajouts DESC, produit_id LIMIT 12) x) END,
    'produits_retires', CASE WHEN (SELECT assez FROM ok) THEN
      (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.retraits DESC, x.produit_id), '[]'::jsonb)
       FROM (SELECT * FROM pr WHERE retraits >= 3 ORDER BY retraits DESC, produit_id LIMIT 8) x) END,
    'serie', (SELECT coalesce(jsonb_agg(to_jsonb(s) ORDER BY s.t), '[]'::jsonb) FROM s)
  )
  FROM h WHERE produit_id = '';
$$;
REVOKE ALL ON FUNCTION public.paniers_mesure_periode_v1(text, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.paniers_mesure_periode_v1(text, timestamptz, boolean) TO service_role;

-- B. Transactionnel, sans identité : paiements commencés, payés, abandonnés par
-- jour de Paris et par canal. Canal : règle de Conversion (synthese-commandes.ts,
-- canalHistorique) — tentative Conversion ou jeton Snipcart → web ; marqueur de
-- caisse → market ; les deux → unknown (conflit) ; aucun → unknown. Les écrans
-- de paniers excluent market (la caisse ne passe jamais par « Payer »).
-- Valeur : total TTC ACTUEL de la commande (remboursements déduits quand ils ont
-- réécrit total, comme totalCommandeActuelTtc de Conversion), en euros ; hors
-- euro, total_eur (converti au paiement) faute de mieux.
-- Les brouillons annulés (doublons d'une même tentative) ne comptent pas comme paiements commencés.
CREATE OR REPLACE VIEW public.paniers_commandes_jour_v1
WITH (security_invoker = true) AS
SELECT x.boutique_id, x.jour, x.canal,
       count(*) FILTER (WHERE x.status <> 'cancelled') AS paiements_commences,
       count(*) FILTER (WHERE x.paye) AS payes,
       count(*) FILTER (WHERE x.status = 'abandoned') AS abandonnes,
       count(*) FILTER (WHERE x.status = 'pending') AS en_attente,
       coalesce(sum(x.valeur) FILTER (WHERE x.status <> 'cancelled'), 0)::numeric(14,2) AS valeur_commencee,
       coalesce(sum(x.valeur) FILTER (WHERE x.paye), 0)::numeric(14,2) AS valeur_payee
FROM (
  SELECT o.boutique_id, o.status,
         (o.created_at AT TIME ZONE 'Europe/Paris')::date AS jour,
         o.status IN ('paid', 'confirmed', 'preparing', 'partial', 'shipped', 'delivered', 'refunded') AS paye,
         CASE WHEN o.currency IS NULL OR o.currency = 'EUR' THEN o.total ELSE o.total_eur END AS valeur,
         CASE
           WHEN (o.conversion_attempt_id IS NOT NULL OR o.snipcart_token IS NOT NULL)
                AND coalesce(o.notes, '') ~ '^\[CAISSE\] (QR code|Carte sans contact \(Tap to Pay\))( · |$)' THEN 'unknown'
           WHEN o.conversion_attempt_id IS NOT NULL OR o.snipcart_token IS NOT NULL THEN 'web'
           WHEN coalesce(o.notes, '') ~ '^\[CAISSE\] (QR code|Carte sans contact \(Tap to Pay\))( · |$)' THEN 'market'
           ELSE 'unknown'
         END AS canal
  FROM public.orders o
  WHERE o.is_test = false AND coalesce(o.exclude_from_stats, false) = false
) x
GROUP BY 1, 2, 3;
REVOKE ALL ON public.paniers_commandes_jour_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.paniers_commandes_jour_v1 TO service_role;

-- Entretien quotidien par l'orchestrateur Growth (tâche orc.paniers_entretien,
-- src/lib/growth/jobs/paniers.ts), si le socle Growth est installé.
DO $$
BEGIN
  IF to_regclass('growth.jobs') IS NOT NULL THEN
    INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority)
    VALUES ('sc', 'orc.paniers_entretien', 'ORC', 'daily', 40)
    ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- Reprise des compteurs v2 existants (sans valeur ni boutique : boutique par défaut).
INSERT INTO public.mesure_paniers_heure (boutique_id, heure, produit_id, ajouts, retraits, demarres)
SELECT 'sc', a.heure, a.produit_id, a.ajouts, a.retraits, a.demarres
FROM public.paniers_agregats a
WHERE a.produit_id = '' OR a.produit_id ~ '^[A-Za-z0-9-]{1,64}$'
ON CONFLICT (boutique_id, heure, produit_id) DO NOTHING;
