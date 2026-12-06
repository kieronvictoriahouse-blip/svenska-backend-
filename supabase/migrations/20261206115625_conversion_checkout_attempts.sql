-- Tentatives opérationnelles. Aucun contact ni historique de navigation.
CREATE TABLE public.conversion_checkout_attempts (
  id uuid PRIMARY KEY,
  boutique_id text NOT NULL,
  cart_id uuid NOT NULL,
  cart_revision text NOT NULL CHECK (cart_revision ~ '^[A-Za-z0-9-]{8,64}$'),
  request_hash text NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
  is_test boolean NOT NULL,
  status text NOT NULL DEFAULT 'creating'
    CHECK (status IN ('creating', 'open', 'pending', 'paid', 'expired', 'failed', 'reconciliation')),
  stripe_session_id text UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Une session en cours à la fois pour le panier, même si deux onglets
-- construisent des révisions différentes.
CREATE UNIQUE INDEX conversion_checkout_cart_active
  ON public.conversion_checkout_attempts (boutique_id, is_test, cart_id)
  WHERE status IN ('creating', 'open', 'pending', 'reconciliation');

-- La même révision déjà payée ne peut pas ouvrir une autre session.
CREATE UNIQUE INDEX conversion_checkout_cart_revision
  ON public.conversion_checkout_attempts (boutique_id, is_test, cart_id, cart_revision)
  WHERE status NOT IN ('expired', 'failed');

ALTER TABLE public.orders
  ADD COLUMN conversion_attempt_id uuid REFERENCES public.conversion_checkout_attempts (id);

CREATE UNIQUE INDEX orders_conversion_attempt_unique
  ON public.orders (conversion_attempt_id)
  WHERE conversion_attempt_id IS NOT NULL;

ALTER TABLE public.conversion_checkout_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.conversion_checkout_attempts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.conversion_checkout_attempts TO service_role;
