-- ═══════════════════════════════════════════════════════════════
-- Journal des événements système : rattrapage de 048_journal_erreurs.sql
-- (7 décembre 2026)
--
-- 048 n'a jamais été appliquée en production : public.system_events y est
-- absente (vérifié le 7/12), si bien que logSystemEvent échoue sans bruit
-- et que l'entretien de la mesure des paniers (20261207010000) ne pourrait
-- pas y signaler une heure anormale. Même définition que 048, rejouable :
-- sans effet là où la table existe déjà.
-- ═══════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.system_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  level        text NOT NULL DEFAULT 'error',   -- 'error' | 'warn' | 'info'
  source       text NOT NULL,                   -- ex. 'stripe-webhook', 'paniers-mesure'
  message      text NOT NULL,
  context      jsonb NOT NULL DEFAULT '{}'::jsonb,
  order_number text,
  fingerprint  text,
  resolved     boolean NOT NULL DEFAULT false,
  resolved_at  timestamptz
);

CREATE INDEX IF NOT EXISTS idx_system_events_created    ON public.system_events (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_events_unresolved ON public.system_events (resolved, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_system_events_source     ON public.system_events (source);

-- Écrit uniquement par le backend (rôle de service), jamais exposé au public.
ALTER TABLE public.system_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.system_events FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.system_events TO service_role;
DROP POLICY IF EXISTS "service_role_all" ON public.system_events;
CREATE POLICY "service_role_all" ON public.system_events FOR ALL TO service_role USING (true) WITH CHECK (true);
