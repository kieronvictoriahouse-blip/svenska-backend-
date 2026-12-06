-- Un lien de service émis sur demande explicite. Aucun contact ni données commerciales.
CREATE TABLE public.conversion_cart_recoveries (
  boutique_id text NOT NULL CHECK (boutique_id ~ '^[a-z]{2,8}$'),
  is_test boolean NOT NULL,
  cart_id uuid NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  cart_payload jsonb NOT NULL CHECK (jsonb_typeof(cart_payload) = 'object'),
  requested_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL CHECK (expires_at > requested_at AND expires_at <= requested_at + interval '30 days'),
  email_requested_at timestamptz,
  email_reserved_at timestamptz,
  email_collected_at timestamptz,
  CHECK (is_test OR (email_requested_at IS NULL AND email_reserved_at IS NULL AND email_collected_at IS NULL)),
  PRIMARY KEY (boutique_id, is_test, cart_id)
);

CREATE INDEX conversion_cart_recoveries_expire_idx ON public.conversion_cart_recoveries (is_test, expires_at);
ALTER TABLE public.conversion_cart_recoveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.conversion_cart_recoveries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.conversion_cart_recoveries TO service_role;

CREATE FUNCTION public.conversion_panier_a_ete_paye(p_boutique text, p_is_test boolean, p_cart uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.conversion_checkout_attempts a
    LEFT JOIN public.orders o ON o.conversion_attempt_id = a.id
      AND o.boutique_id = a.boutique_id AND o.is_test = a.is_test
    WHERE a.boutique_id = p_boutique AND a.is_test = p_is_test AND a.cart_id = p_cart
      AND (a.status = 'paid' OR o.status IN ('paid','confirmed','preparing','partial','shipped','delivered','refunded'))
  );
$$;

CREATE FUNCTION public.conversion_creer_reprise(
  p_boutique text, p_is_test boolean, p_cart uuid, p_hash text, p_cart_payload jsonb,
  p_requested_at timestamptz, p_expires_at timestamptz
) RETURNS boolean LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  WITH sauve AS (
    INSERT INTO public.conversion_cart_recoveries (
      boutique_id, is_test, cart_id, token_hash, cart_payload, requested_at, expires_at
    )
    SELECT p_boutique, p_is_test, p_cart, p_hash, p_cart_payload, p_requested_at, p_expires_at
    WHERE NOT public.conversion_panier_a_ete_paye(p_boutique, p_is_test, p_cart)
    ON CONFLICT (boutique_id, is_test, cart_id) DO UPDATE SET
      token_hash = EXCLUDED.token_hash, cart_payload = EXCLUDED.cart_payload,
      requested_at = EXCLUDED.requested_at, expires_at = EXCLUDED.expires_at,
      email_requested_at = NULL, email_reserved_at = NULL, email_collected_at = NULL
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM sauve);
$$;

CREATE FUNCTION public.conversion_lire_reprise(p_boutique text, p_is_test boolean, p_hash text)
RETURNS TABLE (cart_id uuid, token_hash text, cart_payload jsonb, requested_at timestamptz, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT r.cart_id, r.token_hash, r.cart_payload, r.requested_at, r.expires_at
  FROM public.conversion_cart_recoveries r
  WHERE r.boutique_id = p_boutique AND r.is_test = p_is_test AND r.token_hash = p_hash
    AND r.requested_at <= now() AND r.expires_at > now()
    AND NOT public.conversion_panier_a_ete_paye(r.boutique_id, r.is_test, r.cart_id);
$$;

CREATE FUNCTION public.conversion_revoquer_reprise(p_boutique text, p_is_test boolean, p_hash text)
RETURNS void LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  DELETE FROM public.conversion_cart_recoveries r
  WHERE r.boutique_id = p_boutique AND r.is_test = p_is_test AND r.token_hash = p_hash;
$$;

CREATE FUNCTION public.conversion_purger_reprises(p_is_test boolean)
RETURNS integer LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  WITH expirees AS (
    DELETE FROM public.conversion_cart_recoveries r
    WHERE r.is_test = p_is_test AND r.expires_at <= now()
    RETURNING 1
  )
  SELECT count(*)::integer FROM expirees;
$$;

-- Preuve et réservation du courriel local sur la version du lien, uniquement dans la partition de recette.
CREATE FUNCTION public.conversion_reserver_courriel_reprise(p_boutique text, p_hash text)
RETURNS TABLE (etat text, reserve_at timestamptz) LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  WITH prise AS (
    UPDATE public.conversion_cart_recoveries r
    SET email_requested_at = coalesce(r.email_requested_at, now()), email_reserved_at = now()
    WHERE r.boutique_id = p_boutique AND r.is_test AND r.token_hash = p_hash
      AND r.requested_at <= now() AND r.expires_at > now() AND r.email_collected_at IS NULL
      AND (r.email_reserved_at IS NULL OR r.email_reserved_at <= now() - interval '30 seconds')
      AND NOT public.conversion_panier_a_ete_paye(r.boutique_id, true, r.cart_id)
    RETURNING r.email_reserved_at
  )
  SELECT 'reserve'::text, p.email_reserved_at FROM prise p
  UNION ALL
  SELECT CASE WHEN r.email_collected_at IS NULL THEN 'en_cours' ELSE 'collecte' END, NULL::timestamptz
  FROM public.conversion_cart_recoveries r
  WHERE r.boutique_id = p_boutique AND r.is_test AND r.token_hash = p_hash
    AND r.requested_at <= now() AND r.expires_at > now()
    AND NOT public.conversion_panier_a_ete_paye(r.boutique_id, true, r.cart_id)
    AND NOT EXISTS (SELECT 1 FROM prise);
$$;

CREATE FUNCTION public.conversion_confirmer_courriel_reprise(p_boutique text, p_hash text, p_reserve_at timestamptz)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = '' AS $$
  WITH confirme AS (
    UPDATE public.conversion_cart_recoveries r SET email_collected_at = now()
    WHERE r.boutique_id = p_boutique AND r.is_test AND r.token_hash = p_hash
      AND r.email_reserved_at = p_reserve_at AND r.email_collected_at IS NULL AND r.expires_at > now()
    RETURNING 1
  )
  SELECT EXISTS (SELECT 1 FROM confirme);
$$;

REVOKE ALL ON FUNCTION
  public.conversion_panier_a_ete_paye(text, boolean, uuid),
  public.conversion_creer_reprise(text, boolean, uuid, text, jsonb, timestamptz, timestamptz),
  public.conversion_lire_reprise(text, boolean, text),
  public.conversion_revoquer_reprise(text, boolean, text),
  public.conversion_purger_reprises(boolean),
  public.conversion_reserver_courriel_reprise(text, text),
  public.conversion_confirmer_courriel_reprise(text, text, timestamptz)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.conversion_panier_a_ete_paye(text, boolean, uuid),
  public.conversion_creer_reprise(text, boolean, uuid, text, jsonb, timestamptz, timestamptz),
  public.conversion_lire_reprise(text, boolean, text),
  public.conversion_revoquer_reprise(text, boolean, text),
  public.conversion_purger_reprises(boolean),
  public.conversion_reserver_courriel_reprise(text, text),
  public.conversion_confirmer_courriel_reprise(text, text, timestamptz)
TO service_role;
