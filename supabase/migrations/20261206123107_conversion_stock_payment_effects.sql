ALTER TABLE public.conversion_checkout_attempts ADD COLUMN stock_reserved_at timestamptz;

CREATE UNIQUE INDEX conversion_checkout_cart_live_or_paid
ON public.conversion_checkout_attempts (boutique_id, is_test, cart_id)
WHERE status IN ('creating', 'open', 'pending', 'reconciliation', 'paid');
DROP INDEX public.conversion_checkout_cart_active;

CREATE FUNCTION public.conversion_refuse_paid_cart() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  UPDATE public.conversion_checkout_attempts SET status = 'expired', updated_at = now()
  WHERE boutique_id = NEW.boutique_id AND is_test = NEW.is_test AND cart_id = NEW.cart_id
    AND status = 'creating' AND stripe_session_id IS NULL AND expires_at <= now();
  IF EXISTS (
    SELECT 1 FROM public.conversion_checkout_attempts a
    WHERE a.boutique_id = NEW.boutique_id AND a.is_test = NEW.is_test
      AND a.cart_id = NEW.cart_id AND a.status = 'paid'
  ) THEN
    RAISE check_violation USING CONSTRAINT = 'conversion_cart_already_paid', MESSAGE = 'Conversion cart already paid';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER conversion_attempt_guard_paid_cart BEFORE INSERT ON public.conversion_checkout_attempts
FOR EACH ROW EXECUTE FUNCTION public.conversion_refuse_paid_cart();
REVOKE ALL ON FUNCTION public.conversion_refuse_paid_cart() FROM PUBLIC, anon, authenticated;

CREATE TABLE public.conversion_stock_holds (
  attempt_id uuid NOT NULL REFERENCES public.conversion_checkout_attempts (id),
  product_id uuid NOT NULL REFERENCES public.products (id),
  quantity bigint NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (attempt_id, product_id)
);

CREATE INDEX conversion_stock_holds_product ON public.conversion_stock_holds (product_id, attempt_id);
ALTER TABLE public.conversion_stock_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.conversion_stock_holds FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.conversion_stock_holds TO service_role;

-- Transforme les obligations payées, reliquats et réservations Stripe en quantités
-- physiques. Les composants partagés d'un lot dépendent du même produit.
CREATE FUNCTION public.conversion_stock_engaged(p_products uuid[], p_test boolean)
RETURNS TABLE (product_id uuid, quantity bigint)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  WITH due_lines AS (
    SELECT l.line ->> 'product_id' AS product_id, greatest(sum((l.line ->> 'qty')::bigint) -
      CASE WHEN (o.shipped_qty ->> (l.line ->> 'product_id')) ~ '^[0-9]{1,9}$'
        THEN (o.shipped_qty ->> (l.line ->> 'product_id'))::bigint ELSE 0 END, 0) AS qty
    FROM public.orders o
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(o.lines) = 'array' THEN o.lines ELSE '[]'::jsonb END
    ) AS l(line)
    WHERE o.status IN ('paid', 'confirmed', 'preparing', 'partial')
      AND o.is_test = p_test AND (l.line ->> 'qty') ~ '^[0-9]{1,9}$' AND l.line ->> 'product_id' IS NOT NULL
    GROUP BY o.id, o.shipped_qty, l.line ->> 'product_id'
  ), physical AS (
    SELECT coalesce(part.product_id, source.id) AS product_id,
           d.qty * coalesce(part.qty, 1) AS qty
    FROM due_lines d
    JOIN public.products source ON source.id::text = d.product_id
    LEFT JOIN LATERAL (
      SELECT p.id AS product_id, (l.line ->> 'qty')::bigint AS qty
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(source.bundle_items) = 'array' THEN source.bundle_items ELSE '[]'::jsonb END
      ) AS l(line)
      JOIN public.products p ON p.id::text = (l.line ->> 'product_id')
      WHERE (l.line ->> 'qty') ~ '^[1-9][0-9]{0,8}$'
    ) AS part ON true
    WHERE d.qty > 0
    UNION ALL
    SELECT h.product_id, h.quantity
    FROM public.conversion_stock_holds h
    JOIN public.conversion_checkout_attempts a ON a.id = h.attempt_id
    WHERE a.is_test = p_test AND (
      a.status IN ('open', 'pending', 'reconciliation')
      OR (a.status = 'creating' AND a.expires_at > statement_timestamp())
    )
  )
  SELECT p.product_id, sum(p.qty)::bigint
  FROM physical p
  WHERE p_products IS NULL OR p.product_id = ANY(p_products)
  GROUP BY p.product_id;
$$;

CREATE FUNCTION public.conversion_reserve_stock(p_attempt uuid, p_items jsonb)
RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  a public.conversion_checkout_attempts;
  ids uuid[];
  missing boolean;
BEGIN
  SELECT * INTO a FROM public.conversion_checkout_attempts WHERE id = p_attempt FOR UPDATE;
  IF NOT FOUND OR a.status NOT IN ('creating', 'open') THEN RETURN false; END IF;
  IF a.stock_reserved_at IS NOT NULL THEN RETURN true; END IF;
  IF a.expires_at <= now() OR jsonb_typeof(p_items) IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_items) > 400 THEN RETURN false; END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_to_recordset(p_items) AS l(product_id uuid, qty bigint)
    WHERE l.product_id IS NULL OR l.qty IS NULL OR l.qty <= 0 OR l.qty > 1000000
  ) THEN RETURN false; END IF;

  SELECT array_agg(DISTINCT l.product_id ORDER BY l.product_id) INTO ids
  FROM jsonb_to_recordset(p_items) AS l(product_id uuid, qty bigint);

  -- Toutes les tentatives verrouillent les mêmes produits dans le même ordre.
  PERFORM 1 FROM public.products p WHERE p.id = ANY(ids) ORDER BY p.id FOR UPDATE;

  SELECT EXISTS (
    SELECT 1
    FROM (SELECT l.product_id, sum(l.qty) qty
          FROM jsonb_to_recordset(p_items) AS l(product_id uuid, qty bigint) GROUP BY l.product_id) requested
    LEFT JOIN public.products p ON p.id = requested.product_id
    LEFT JOIN public.conversion_stock_engaged(ids, a.is_test) e ON e.product_id = requested.product_id
    WHERE p.id IS NULL OR (p.track_stock IS TRUE AND coalesce(p.stock, 0) - coalesce(e.quantity, 0) < requested.qty)
  ) INTO missing;
  IF missing THEN
    UPDATE public.conversion_checkout_attempts SET status = 'failed', updated_at = now()
    WHERE id = p_attempt AND status = 'creating';
    RETURN false;
  END IF;

  INSERT INTO public.conversion_stock_holds (attempt_id, product_id, quantity)
  SELECT p_attempt, l.product_id, sum(l.qty)
  FROM jsonb_to_recordset(p_items) AS l(product_id uuid, qty bigint)
  JOIN public.products p ON p.id = l.product_id AND p.track_stock IS TRUE
  GROUP BY l.product_id;
  UPDATE public.conversion_checkout_attempts SET stock_reserved_at = now(), updated_at = now() WHERE id = p_attempt;
  RETURN true;
END;
$$;

-- La transition payée et l'insertion du travail différé partagent la transaction.
-- Les charges utiles restent dans la commande et dans Stripe.
CREATE TABLE public.conversion_payment_jobs (
  order_id uuid PRIMARY KEY REFERENCES public.orders (id),
  is_test boolean NOT NULL,
  paid_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'working', 'done', 'review')),
  tries integer NOT NULL DEFAULT 0,
  next_at timestamptz NOT NULL DEFAULT now(),
  lease_id uuid,
  lease_until timestamptz,
  steps jsonb NOT NULL DEFAULT '{}'::jsonb,
  last_reason text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversion_payment_jobs_due ON public.conversion_payment_jobs (is_test, next_at, order_id)
  WHERE status IN ('queued', 'working');
ALTER TABLE public.conversion_payment_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.conversion_payment_jobs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.conversion_payment_jobs TO service_role;

CREATE FUNCTION public.conversion_commit_paid_order(
  p_order uuid, p_attempt uuid, p_session text, p_test boolean, p_data jsonb, p_promo uuid
) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  o public.orders;
  a public.conversion_checkout_attempts;
  paid_time timestamptz := now();
  single_use boolean;
  contact text;
BEGIN
  SELECT * INTO a FROM public.conversion_checkout_attempts WHERE id = p_attempt FOR UPDATE;
  IF NOT FOUND OR a.is_test <> p_test OR a.stripe_session_id IS DISTINCT FROM p_session THEN RETURN false; END IF;
  SELECT * INTO o FROM public.orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND OR o.conversion_attempt_id IS DISTINCT FROM p_attempt
     OR o.boutique_id <> a.boutique_id OR o.is_test <> p_test THEN RETURN false; END IF;
  IF a.status = 'paid' AND EXISTS (SELECT 1 FROM public.conversion_payment_jobs j WHERE j.order_id = p_order) THEN
    RETURN true;
  END IF;
  IF o.status NOT IN ('pending', 'abandoned', 'cancelled') THEN RETURN false; END IF;

  UPDATE public.orders SET status = 'paid', stripe_session_id = p_session, updated_at = paid_time,
    subtotal = (p_data ->> 'subtotal')::numeric, shipping = (p_data ->> 'shipping')::numeric,
    discount = coalesce((p_data ->> 'discount')::numeric, o.discount), total = (p_data ->> 'total')::numeric,
    customer_name = coalesce(nullif(p_data ->> 'name', ''), o.customer_name),
    customer_email = coalesce(nullif(p_data ->> 'email', ''), o.customer_email),
    customer_phone = coalesce(nullif(p_data ->> 'phone', ''), o.customer_phone),
    shipping_address = coalesce(to_jsonb(nullif(p_data ->> 'address', '')), o.shipping_address),
    recovery_skip_reason = 'paiement confirmé'
  WHERE id = p_order;
  UPDATE public.conversion_checkout_attempts SET status = 'paid', updated_at = paid_time WHERE id = p_attempt;
  DELETE FROM public.conversion_stock_holds WHERE attempt_id = p_attempt;
  INSERT INTO public.conversion_payment_jobs (order_id, is_test, paid_at) VALUES (p_order, p_test, paid_time);

  -- Un rejeu ne peut pas recompter la promo. Les codes test ne consomment pas le stock live.
  IF p_promo IS NOT NULL AND NOT p_test THEN
    UPDATE public.promo_codes SET used_count = coalesce(used_count, 0) + 1
    WHERE id = p_promo RETURNING single_use_per_customer INTO single_use;
    contact := lower(trim(coalesce(nullif(p_data ->> 'email', ''), o.customer_email, '')));
    IF single_use AND contact <> '' THEN
      INSERT INTO public.promo_code_usages (promo_code_id, customer_email)
      VALUES (p_promo, contact) ON CONFLICT (promo_code_id, customer_email) DO NOTHING;
    END IF;
  END IF;
  RETURN true;
END;
$$;

CREATE FUNCTION public.conversion_claim_payment_jobs(p_test boolean, p_limit integer)
RETURNS SETOF public.conversion_payment_jobs
LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  WITH candidates AS (
    SELECT j.order_id FROM public.conversion_payment_jobs j
    WHERE j.is_test = p_test AND j.next_at <= now()
      AND (j.status = 'queued' OR (j.status = 'working' AND j.lease_until <= now()))
    ORDER BY j.next_at, j.order_id
    LIMIT greatest(0, least(coalesce(p_limit, 0), 8))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE public.conversion_payment_jobs j
  SET status = 'working', tries = j.tries + 1, lease_id = gen_random_uuid(),
      lease_until = now() + interval '10 minutes', updated_at = now()
  FROM candidates c WHERE j.order_id = c.order_id RETURNING j.*;
$$;

REVOKE ALL ON FUNCTION public.conversion_stock_engaged(uuid[], boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.conversion_reserve_stock(uuid, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.conversion_commit_paid_order(uuid, uuid, text, boolean, jsonb, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.conversion_claim_payment_jobs(boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.conversion_stock_engaged(uuid[], boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.conversion_reserve_stock(uuid, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.conversion_commit_paid_order(uuid, uuid, text, boolean, jsonb, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.conversion_claim_payment_jobs(boolean, integer) TO service_role;

CREATE FUNCTION public.conversion_resolve_payment_review(p_order uuid, p_test boolean, p_effect text, p_delivered boolean)
RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  j public.conversion_payment_jobs;
BEGIN
  SELECT * INTO j FROM public.conversion_payment_jobs WHERE order_id = p_order AND is_test = p_test FOR UPDATE;
  IF NOT FOUND OR j.status <> 'review' THEN RETURN false; END IF;
  IF p_effect IS NOT NULL AND j.steps -> p_effect ->> 'etat' IS DISTINCT FROM 'review' THEN RETURN false; END IF;
  IF p_effect IS NULL AND (p_delivered OR EXISTS (
    SELECT 1 FROM jsonb_each(j.steps) s WHERE s.value ->> 'etat' = 'review'
  )) THEN RETURN false; END IF;
  UPDATE public.conversion_payment_jobs SET
    status = 'queued', tries = 0, next_at = now(), updated_at = now(),
    steps = CASE WHEN p_effect IS NULL THEN j.steps
                 WHEN p_delivered THEN jsonb_set(j.steps, ARRAY[p_effect], '{"etat":"done"}'::jsonb)
                 ELSE j.steps - p_effect END
  WHERE order_id = p_order;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.conversion_resolve_payment_review(uuid, boolean, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.conversion_resolve_payment_review(uuid, boolean, text, boolean) TO service_role;
