-- Registre opérationnel et instantanés de coût. Aucune reprise de l'ancien historique.
CREATE TABLE public.conversion_cart_registry (
  boutique_id text NOT NULL CHECK (boutique_id ~ '^[a-z]{2,8}$'),
  is_test boolean NOT NULL,
  cart_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, is_test, cart_id)
);

CREATE INDEX conversion_cart_registry_cohort_idx
  ON public.conversion_cart_registry (boutique_id, is_test, created_at, cart_id);

CREATE INDEX conversion_checkout_cart_history_idx
  ON public.conversion_checkout_attempts (boutique_id, is_test, cart_id, created_at);

CREATE INDEX conversion_checkout_created_idx
  ON public.conversion_checkout_attempts (boutique_id, is_test, created_at, id);

CREATE TABLE public.conversion_order_cost_snapshots (
  order_id uuid PRIMARY KEY REFERENCES public.orders (id) ON DELETE CASCADE,
  payment_at timestamptz NOT NULL,
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  capture_amount numeric(10,2) NOT NULL CHECK (capture_amount > 0),
  shipping_amount numeric(10,2) NOT NULL CHECK (shipping_amount BETWEEN 0 AND capture_amount),
  pmp_marchandises_minor bigint CHECK (pmp_marchandises_minor BETWEEN 0 AND 9007199254740991),
  pmp_cadeaux_minor bigint CHECK (pmp_cadeaux_minor BETWEEN 0 AND 9007199254740991),
  couts_justifies jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(couts_justifies) = 'object'),
  remboursements_rapproches jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(remboursements_rapproches) = 'array')
);

ALTER TABLE public.conversion_cart_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversion_order_cost_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.conversion_cart_registry, public.conversion_order_cost_snapshots FROM PUBLIC, anon, authenticated;
REVOKE ALL ON public.conversion_order_cost_snapshots FROM service_role;
GRANT SELECT, INSERT ON public.conversion_cart_registry TO service_role;
GRANT SELECT, INSERT ON public.conversion_order_cost_snapshots TO service_role;
GRANT UPDATE (couts_justifies, remboursements_rapproches) ON public.conversion_order_cost_snapshots TO service_role;

-- La preuve de capture est la transition PR04 vers paid, après contrôle de la session Stripe.
-- Le PMP courant est conservé comme estimation à cet instant, jamais recalculé après coup.
CREATE FUNCTION public.conversion_figer_cout_commande()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  commande public.orders%ROWTYPE;
  base_pmp bigint;
  cadeau_pmp bigint;
BEGIN
  IF NEW.status <> 'paid' OR OLD.status = 'paid' THEN
    RETURN NEW;
  END IF;
  SELECT * INTO commande FROM public.orders
   WHERE conversion_attempt_id = NEW.id
     AND boutique_id = NEW.boutique_id AND is_test = NEW.is_test
     AND stripe_session_id = NEW.stripe_session_id
     AND status IN ('paid', 'confirmed', 'preparing', 'partial', 'shipped', 'delivered')
     AND refunded_amount = 0;
  IF NOT FOUND OR commande.currency IS NULL OR commande.currency !~ '^[A-Z]{3}$'
     OR NOT (commande.total > 0 AND commande.shipping BETWEEN 0 AND commande.total) THEN
    RETURN NEW;
  END IF;

  -- Les coûts du catalogue sont documentés en EUR. Les lots restent à rapprocher au niveau des composants.
  IF commande.currency = 'EUR' AND jsonb_typeof(commande.lines) = 'array' THEN
    WITH lignes AS (
      SELECT l->>'product_id' AS produit,
             CASE WHEN l->>'qty' ~ '^[1-9][0-9]{0,2}$' THEN (l->>'qty')::numeric END AS qte,
             CASE WHEN l->>'price' ~ '^[0-9]+(\.[0-9]+)?$' THEN (l->>'price')::numeric END AS prix
      FROM jsonb_array_elements(commande.lines) AS l
    ), postes AS (
      SELECT prix, CASE WHEN p.cost_price > 0
        AND (p.bundle_items IS NULL OR p.bundle_items = '[]'::jsonb) THEN qte * p.cost_price END AS cout
      FROM lignes l
      LEFT JOIN public.products p ON p.id = CASE WHEN l.produit ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
        THEN l.produit::uuid END AND p.boutique_id = NEW.boutique_id
    ) SELECT
      CASE WHEN count(*) > 0 AND count(*) FILTER (WHERE prix IS NULL OR (prix > 0 AND cout IS NULL)) = 0
           THEN round(100 * coalesce(sum(cout) FILTER (WHERE prix > 0), 0)) END,
      CASE WHEN count(*) > 0 AND count(*) FILTER (WHERE prix IS NULL OR (prix = 0 AND cout IS NULL)) = 0
           THEN round(100 * coalesce(sum(cout) FILTER (WHERE prix = 0), 0)) END
      INTO base_pmp, cadeau_pmp FROM postes;
  END IF;

  INSERT INTO public.conversion_order_cost_snapshots
    (order_id, payment_at, currency, capture_amount, shipping_amount, pmp_marchandises_minor, pmp_cadeaux_minor)
  VALUES (commande.id, NEW.updated_at, commande.currency, commande.total,
          commande.shipping, base_pmp, cadeau_pmp)
  ON CONFLICT (order_id) DO NOTHING;
  RETURN NEW;
EXCEPTION WHEN data_exception OR integrity_constraint_violation THEN
  -- Une donnée de coût inexploitable laisse la couverture manquante sans bloquer la transition de paiement.
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.conversion_figer_cout_commande() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.conversion_figer_cout_commande() TO service_role;
CREATE TRIGGER conversion_figer_cout_commande
  AFTER UPDATE OF status ON public.conversion_checkout_attempts
  FOR EACH ROW WHEN (NEW.status = 'paid' AND OLD.status <> 'paid')
  EXECUTE FUNCTION public.conversion_figer_cout_commande();

CREATE INDEX conversion_invoice_order_paid_idx ON public.invoices (order_id)
  WHERE status = 'paid' AND finalized_at IS NOT NULL;

-- Deux fenêtres distinctes : paniers créés, et tentatives sans preuve de création vues sur la période.
CREATE FUNCTION public.conversion_lire_cohorte(
  p_boutique text, p_is_test boolean, p_from timestamptz, p_to timestamptz
) RETURNS TABLE (
  cart_id uuid, cart_created_at timestamptz, attempt_id uuid, attempt_status text,
  order_id uuid, order_status text, exclude_from_stats boolean, scope_conflict boolean,
  session_rapprochee boolean, order_currency text, delivery_mode text,
  refunded_amount numeric, transport_cost_real numeric, packaging_cost numeric,
  stripe_fee_eur numeric, stripe_fee_verified boolean,
  capture_currency text, capture_amount numeric, taxe_facture numeric, pmp_marchandises_minor bigint,
  pmp_cadeaux_minor bigint, couts_justifies jsonb, remboursements_rapproches jsonb
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  WITH panier_tentative AS (
    SELECT c.cart_id, c.created_at AS cart_created_at, a.id AS attempt_id, a.status AS attempt_status, a.stripe_session_id
    FROM public.conversion_cart_registry c
    LEFT JOIN public.conversion_checkout_attempts a
      ON a.boutique_id = c.boutique_id AND a.is_test = c.is_test AND a.cart_id = c.cart_id
    WHERE c.boutique_id = p_boutique AND c.is_test = p_is_test AND c.created_at >= p_from AND c.created_at < p_to
    UNION ALL
    SELECT a.cart_id, NULL, a.id, a.status, a.stripe_session_id
    FROM public.conversion_checkout_attempts a
    WHERE a.boutique_id = p_boutique AND a.is_test = p_is_test AND a.created_at >= p_from AND a.created_at < p_to
      AND NOT EXISTS (
        SELECT 1 FROM public.conversion_cart_registry c
        WHERE c.boutique_id = a.boutique_id AND c.is_test = a.is_test AND c.cart_id = a.cart_id
      )
  )
  SELECT p.cart_id, p.cart_created_at, p.attempt_id, p.attempt_status,
    o.id, o.status, o.exclude_from_stats,
    EXISTS (
      SELECT 1 FROM public.orders conflit WHERE conflit.conversion_attempt_id = p.attempt_id
        AND (conflit.boutique_id <> p_boutique OR conflit.is_test <> p_is_test)
    ),
    coalesce(p.stripe_session_id = o.stripe_session_id, false), o.currency, o.delivery_mode,
    o.refunded_amount, o.transport_cost_real, o.packaging_cost,
    o.stripe_fee_eur, coalesce(o.fx_source = 'stripe' AND nullif(o.stripe_balance_tx, '') IS NOT NULL, false),
    s.currency, s.capture_amount, i.total_tva, s.pmp_marchandises_minor, s.pmp_cadeaux_minor,
    s.couts_justifies, s.remboursements_rapproches
  FROM panier_tentative p
  LEFT JOIN public.orders o
    ON o.conversion_attempt_id = p.attempt_id AND o.boutique_id = p_boutique AND o.is_test = p_is_test
  LEFT JOIN public.conversion_order_cost_snapshots s ON s.order_id = o.id
  LEFT JOIN LATERAL (
    -- Une facture TTC cohérente et unique documente la taxe originale, même après un remboursement.
    SELECT max(f.total_tva) AS total_tva
      FROM public.invoices f
      WHERE f.order_id = o.id::text AND f.status = 'paid' AND f.finalized_at IS NOT NULL
        AND f.currency = s.currency AND f.total_ttc = s.capture_amount AND f.total_ht + f.total_tva = f.total_ttc
        AND f.total_tva BETWEEN 0 AND f.total_ttc
      HAVING count(*) = 1
  ) i ON true;
$$;
REVOKE ALL ON FUNCTION public.conversion_lire_cohorte(text, boolean, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.conversion_lire_cohorte(text, boolean, timestamptz, timestamptz) TO service_role;
