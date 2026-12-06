CREATE TABLE IF NOT EXISTS public.conversion_recipe_mail (
  idempotency_key text PRIMARY KEY CHECK (length(idempotency_key) BETWEEN 1 AND 120),
  recipient_count integer NOT NULL CHECK (recipient_count BETWEEN 1 AND 10),
  attachment_count integer NOT NULL CHECK (attachment_count BETWEEN 0 AND 10),
  payload_sha256 text NOT NULL CHECK (payload_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.conversion_recipe_mail ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.conversion_recipe_mail FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.conversion_recipe_mail TO service_role;
