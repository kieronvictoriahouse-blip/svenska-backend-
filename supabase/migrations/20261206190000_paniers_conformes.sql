-- ═══════════════════════════════════════════════════════════════
-- Paniers en cours, version conforme (6 décembre 2026)
--
-- L'ancienne vue en direct (069) recevait, pour tout visiteur, un
-- identifiant de navigateur, le chemin de chaque page vue et le lien
-- vers la commande. La vitrine du lot 2 ne l'envoie plus. Cette
-- migration rétablit la visibilité en deux niveaux :
--
-- 1. paniers_agregats : compteurs anonymes par heure et par produit
--    (paniers démarrés, articles ajoutés et retirés), pour tous les
--    visiteurs. Aucun identifiant, aucune adresse IP, aucune page.
-- 2. live_carts : détail panier par panier, seulement si le visiteur a
--    accepté la mesure d'audience. Type de page au lieu du chemin, statut
--    (en cours, paiement, payé) au lieu du lien vers la commande. Le
--    retrait de l'accord efface la ligne.
--
-- Rétention : 7 jours pour le détail, 13 mois pour les agrégats, purgés
-- à chaque écriture par paniers_enregistrer_v1.
-- Accès : rôle de service uniquement (RLS active, aucune policy).
-- Colonnes de 069 conservées : le back-office précédent peut encore
-- écrire page. Le rattachement à une commande (order_id) est refusé par
-- la base ; l'écriture correspondante de /api/checkout n'est pas
-- bloquante, le paiement n'en dépend pas.
-- ═══════════════════════════════════════════════════════════════

ALTER TABLE public.live_carts ADD COLUMN IF NOT EXISTS statut text NOT NULL DEFAULT 'en_cours';
ALTER TABLE public.live_carts ADD COLUMN IF NOT EXISTS page_type text;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'live_carts_statut_check') THEN
    ALTER TABLE public.live_carts ADD CONSTRAINT live_carts_statut_check CHECK (statut IN ('en_cours', 'paiement', 'paye'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'live_carts_page_type_check') THEN
    ALTER TABLE public.live_carts ADD CONSTRAINT live_carts_page_type_check
      CHECK (page_type IS NULL OR page_type IN ('accueil', 'boutique', 'produit', 'panier', 'autre'));
  END IF;
END $$;

-- 069 comptait sur la seule RLS sans policy : droits publics retirés en plus.
REVOKE ALL ON public.live_carts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.live_carts TO service_role;

-- Lignes collectées sans accord sous l'ancienne version (au plus 7 jours
-- de paniers anonymes) : supprimées, décision du titulaire du 6 décembre
-- 2026. live_carts n'est qu'une copie d'affichage : aucune commande (la
-- clé vers orders va de live_carts vers orders), aucun panier client (il
-- vit dans le navigateur) ni aucune donnée de paiement n'y est stocké.
DELETE FROM public.live_carts;

-- Détail sans lien avec la commande, comme l'annonce la politique de
-- confidentialité : la base refuse tout rattachement.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'live_carts_sans_commande') THEN
    ALTER TABLE public.live_carts ADD CONSTRAINT live_carts_sans_commande CHECK (order_id IS NULL);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.paniers_agregats (
  heure      timestamptz NOT NULL,
  produit_id text NOT NULL,
  ajouts     integer NOT NULL DEFAULT 0 CHECK (ajouts >= 0),
  retraits   integer NOT NULL DEFAULT 0 CHECK (retraits >= 0),
  demarres   integer NOT NULL DEFAULT 0 CHECK (demarres >= 0),
  PRIMARY KEY (heure, produit_id)
);
COMMENT ON TABLE public.paniers_agregats IS
  'Compteurs anonymes des paniers par heure. produit_id vide = ligne des paniers démarrés.';
ALTER TABLE public.paniers_agregats ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.paniers_agregats FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.paniers_agregats TO service_role;

-- Une écriture de la vitrine : purge, compteurs anonymes, puis détail sous accord.
-- p_panier : NULL, {sid, effacer:true}, {sid, statut} ou {sid, items, nb, total, page_type, lang, mobile, statut}.
CREATE OR REPLACE FUNCTION public.paniers_enregistrer_v1(p_demarres integer, p_lignes jsonb, p_panier jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  h timestamptz := date_trunc('hour', now());
  v_sid text := p_panier ->> 'sid';
BEGIN
  DELETE FROM public.live_carts WHERE updated_at < now() - interval '7 days';
  DELETE FROM public.paniers_agregats WHERE heure < now() - interval '13 months';

  IF coalesce(p_demarres, 0) > 0 THEN
    INSERT INTO public.paniers_agregats AS a (heure, produit_id, demarres) VALUES (h, '', 1)
    ON CONFLICT (heure, produit_id) DO UPDATE SET demarres = a.demarres + 1;
  END IF;

  IF jsonb_typeof(p_lignes) = 'array' THEN
    INSERT INTO public.paniers_agregats AS a (heure, produit_id, ajouts, retraits)
    SELECT h, l.id, sum(least(greatest(coalesce(l.ajouts, 0), 0), 99)), sum(least(greatest(coalesce(l.retraits, 0), 0), 99))
    FROM (SELECT * FROM jsonb_to_recordset(p_lignes) AS x(id text, ajouts integer, retraits integer) LIMIT 60) AS l
    WHERE l.id ~ '^[A-Za-z0-9-]{1,64}$'
    GROUP BY l.id
    HAVING sum(least(greatest(coalesce(l.ajouts, 0), 0), 99)) + sum(least(greatest(coalesce(l.retraits, 0), 0), 99)) > 0
    ON CONFLICT (heure, produit_id) DO UPDATE
      SET ajouts = a.ajouts + excluded.ajouts, retraits = a.retraits + excluded.retraits;
  END IF;

  IF v_sid IS NULL OR v_sid !~ '^[A-Za-z0-9-]{8,64}$' THEN
    RETURN;
  END IF;
  IF coalesce((p_panier ->> 'effacer')::boolean, false) THEN
    DELETE FROM public.live_carts WHERE sid = v_sid;
  ELSIF jsonb_typeof(p_panier -> 'items') = 'array' THEN
    INSERT INTO public.live_carts AS c (sid, items, nb, total, page_type, lang, mobile, statut, page, order_id, updated_at)
    VALUES (v_sid, p_panier -> 'items', coalesce((p_panier ->> 'nb')::integer, 0), coalesce((p_panier ->> 'total')::numeric, 0),
      p_panier ->> 'page_type', p_panier ->> 'lang', (p_panier ->> 'mobile')::boolean,
      coalesce(p_panier ->> 'statut', 'en_cours'), NULL, NULL, now())
    ON CONFLICT (sid) DO UPDATE SET items = excluded.items, nb = excluded.nb, total = excluded.total,
      page_type = excluded.page_type, lang = excluded.lang, mobile = excluded.mobile, statut = excluded.statut,
      page = NULL, order_id = NULL, updated_at = now();
  ELSIF p_panier ->> 'statut' IN ('en_cours', 'paiement', 'paye') THEN
    UPDATE public.live_carts SET statut = p_panier ->> 'statut', updated_at = now() WHERE sid = v_sid;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.paniers_enregistrer_v1(integer, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.paniers_enregistrer_v1(integer, jsonb, jsonb) TO service_role;
