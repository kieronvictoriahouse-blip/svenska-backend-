-- ═══════════════════════════════════════════════════════════════
-- Commandes non payées : anonymisation après 3 mois (P3, 7 décembre 2026)
--
-- Décision du titulaire du 6 décembre 2026 (PANIERS_VISIBILITE_RGPD.md) :
-- une commande dont le paiement n'a pas abouti est conservée 3 mois, puis
-- anonymisée, sauf obligation légale ou nécessité justifiée.
--
-- Cette migration ne modifie AUCUNE commande. Elle crée :
-- - commandes_anonymiser_v1 : simulation par défaut (compte rendu détaillé,
--   rien n'est écrit) ; exécution seulement avec p_executer = true ET la
--   phrase de confirmation exacte. L'exécution en production attend la
--   validation explicite du titulaire (effacement irréversible) ;
-- - commandes_anonymisation_journal : trace sans donnée personnelle
--   (numéro, statut, date, champs effacés, lot).
--
-- Commandes visées : statut pending, abandoned ou cancelled, créées il y a
-- plus de 3 mois (jamais moins : le délai demandé est relevé à 3 mois).
-- Exclues (obligation légale ou nécessité justifiée) : facture, trace de
-- paiement ou de remboursement, e-mail de confirmation envoyé, expédition
-- ou préparation, message client rattaché, parrainage, mouvement de stock.
--
-- Effacé : nom, e-mail, téléphone, adresses, notes, point relais, liens et
-- jetons de paiement ou de reprise (Stripe, lien de paiement, relance,
-- Snipcart), lien vers la commande reprise, code promo nominatif (code
-- rattaché à une personne). Gardé : numéro, statut, dates, lignes,
-- montants, devise, pays de livraison, langue, mode de livraison, boutique.
-- Anciens rappels (abandoned_carts) rattachés : e-mail vidé, nom effacé.
-- ═══════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS public.commandes_anonymisation_journal (
  order_id      uuid PRIMARY KEY,
  order_number  text NOT NULL,
  statut        text NOT NULL,
  cree_le       timestamptz,
  anonymise_le  timestamptz NOT NULL DEFAULT now(),
  lot           uuid NOT NULL,
  champs        text[] NOT NULL
);
COMMENT ON TABLE public.commandes_anonymisation_journal IS
  'Commandes non payées anonymisées (commandes_anonymiser_v1). Aucune donnée personnelle.';
ALTER TABLE public.commandes_anonymisation_journal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commandes_anonymisation_journal FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.commandes_anonymisation_journal TO service_role;

CREATE OR REPLACE FUNCTION public.commandes_anonymiser_v1(
  p_executer boolean DEFAULT false,
  p_confirmation text DEFAULT NULL,
  p_limite integer DEFAULT 500,
  p_delai interval DEFAULT interval '3 months'
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_delai interval := greatest(coalesce(p_delai, interval '3 months'), interval '3 months');
  v_limite integer := greatest(1, least(coalesce(p_limite, 500), 5000));
  v_executer boolean := coalesce(p_executer, false)
    AND p_confirmation IS NOT DISTINCT FROM 'ANONYMISER LES COMMANDES NON PAYEES';
  v_lot uuid := gen_random_uuid();
  v_rapport jsonb;
  v_faites integer := 0;
  v_rappels integer := 0;
BEGIN
  IF coalesce(p_executer, false) AND NOT v_executer THEN
    RAISE EXCEPTION 'Phrase de confirmation absente ou inexacte : rien n''est modifié.';
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS anonymisation_candidats (
    id uuid PRIMARY KEY, order_number text, status text, is_test boolean, created_at timestamptz,
    perso boolean, facture boolean, paiement boolean, expedie boolean, message boolean,
    parrainage boolean, stock boolean, code_nominatif boolean, rappels integer
  ) ON COMMIT DROP;
  TRUNCATE anonymisation_candidats;

  INSERT INTO anonymisation_candidats
  SELECT o.id, o.order_number, o.status, o.is_test, o.created_at,
    (o.customer_email IS NOT NULL OR o.customer_name IS NOT NULL OR o.customer_phone IS NOT NULL
      OR coalesce(o.shipping_address, '{}'::jsonb) <> '{}'::jsonb OR coalesce(o.billing_address, '{}'::jsonb) <> '{}'::jsonb
      OR o.notes IS NOT NULL OR o.relay_point_id IS NOT NULL OR o.relay_point_address IS NOT NULL
      OR o.stripe_session_id IS NOT NULL OR o.payment_link_url IS NOT NULL OR o.recovery_token IS NOT NULL
      OR o.recovered_order_id IS NOT NULL OR o.snipcart_token IS NOT NULL),
    (o.invoice_number IS NOT NULL OR EXISTS (SELECT 1 FROM public.invoices i WHERE i.order_id::text = o.id::text)),
    (o.stripe_balance_tx IS NOT NULL OR o.stripe_fee_eur IS NOT NULL OR o.refunded_at IS NOT NULL
      OR coalesce(o.refunded_amount, 0) > 0 OR coalesce(o.refunds, '[]'::jsonb) NOT IN ('[]'::jsonb, '{}'::jsonb, 'null'::jsonb)
      OR o.montant_regle_devise IS NOT NULL OR o.welcome_email_sent_at IS NOT NULL),
    (o.tracking_number IS NOT NULL OR o.logspher_shipment_id IS NOT NULL OR o.mondial_relay_tracking IS NOT NULL
      OR o.picked_at IS NOT NULL OR o.last_shipment IS NOT NULL),
    EXISTS (SELECT 1 FROM public.inbox_messages m WHERE m.order_id::text = o.id::text),
    EXISTS (SELECT 1 FROM public.referrals r WHERE r.order_id::text = o.id::text),
    EXISTS (SELECT 1 FROM public.stock_movements s WHERE s.order_id::text = o.id::text),
    (o.promo_code IS NOT NULL AND EXISTS (SELECT 1 FROM public.promo_codes pc
      WHERE upper(pc.code) = upper(o.promo_code) AND pc.owner_email IS NOT NULL)),
    (SELECT count(*)::integer FROM public.abandoned_carts a WHERE a.order_id = o.id)
  FROM public.orders o
  WHERE o.status IN ('pending', 'abandoned', 'cancelled')
    AND o.created_at < now() - v_delai
    AND NOT EXISTS (SELECT 1 FROM public.commandes_anonymisation_journal j WHERE j.order_id = o.id);

  SELECT jsonb_build_object(
    'mode', CASE WHEN v_executer THEN 'execution' ELSE 'simulation' END,
    'delai', v_delai::text,
    'candidats', count(*),
    'exclues', jsonb_build_object(
      'facture', count(*) FILTER (WHERE facture),
      'paiement_ou_remboursement', count(*) FILTER (WHERE paiement),
      'expedition', count(*) FILTER (WHERE expedie),
      'message_client', count(*) FILTER (WHERE message),
      'parrainage', count(*) FILTER (WHERE parrainage),
      'mouvement_stock', count(*) FILTER (WHERE stock),
      'total', count(*) FILTER (WHERE facture OR paiement OR expedie OR message OR parrainage OR stock)),
    'deja_sans_donnee_personnelle', count(*) FILTER (WHERE NOT perso
      AND NOT (facture OR paiement OR expedie OR message OR parrainage OR stock)),
    'a_anonymiser', count(*) FILTER (WHERE perso AND NOT (facture OR paiement OR expedie OR message OR parrainage OR stock)),
    'a_anonymiser_tests', count(*) FILTER (WHERE is_test AND perso AND NOT (facture OR paiement OR expedie OR message OR parrainage OR stock)),
    'a_anonymiser_par_statut', coalesce((SELECT jsonb_object_agg(status, n) FROM (
        SELECT status, count(*) AS n FROM anonymisation_candidats
        WHERE perso AND NOT (facture OR paiement OR expedie OR message OR parrainage OR stock) GROUP BY status) s), '{}'::jsonb),
    'codes_nominatifs_retires', count(*) FILTER (WHERE code_nominatif AND perso
      AND NOT (facture OR paiement OR expedie OR message OR parrainage OR stock)),
    'anciens_rappels_rattaches', coalesce(sum(rappels) FILTER (WHERE perso
      AND NOT (facture OR paiement OR expedie OR message OR parrainage OR stock)), 0),
    'plus_ancienne', min(created_at)::date, 'plus_recente', max(created_at)::date,
    'limite_par_appel', v_limite
  ) INTO v_rapport
  FROM anonymisation_candidats;

  IF NOT v_executer THEN
    RETURN v_rapport;
  END IF;

  WITH cibles AS (
    SELECT * FROM anonymisation_candidats
    WHERE perso AND NOT (facture OR paiement OR expedie OR message OR parrainage OR stock)
    ORDER BY created_at LIMIT v_limite
  ), maj AS (
    UPDATE public.orders o SET
      customer_name = NULL, customer_email = NULL, customer_phone = NULL,
      shipping_address = '{}'::jsonb, billing_address = '{}'::jsonb, notes = NULL,
      relay_point_id = NULL, relay_point_name = NULL, relay_point_address = NULL, relay_point_pays = NULL,
      relay_carrier_uuid = NULL, stripe_session_id = NULL, payment_link_url = NULL,
      recovery_token = NULL, recovered_order_id = NULL, snipcart_token = NULL,
      promo_code = CASE WHEN c.code_nominatif THEN NULL ELSE o.promo_code END
    FROM cibles c
    WHERE o.id = c.id
      -- Revérifié au moment d'écrire : une commande payée entre-temps n'est jamais touchée.
      AND o.status IN ('pending', 'abandoned', 'cancelled')
      AND o.welcome_email_sent_at IS NULL AND o.stripe_balance_tx IS NULL AND o.invoice_number IS NULL
    RETURNING o.id, o.order_number, o.status, o.created_at, c.code_nominatif
  ), journal AS (
    INSERT INTO public.commandes_anonymisation_journal (order_id, order_number, statut, cree_le, lot, champs)
    SELECT id, order_number, status, created_at, v_lot,
      ARRAY['customer_name', 'customer_email', 'customer_phone', 'shipping_address', 'billing_address', 'notes',
            'relay_point', 'stripe_session_id', 'payment_link_url', 'recovery_token', 'recovered_order_id', 'snipcart_token']
        || CASE WHEN code_nominatif THEN ARRAY['promo_code'] ELSE ARRAY[]::text[] END
    FROM maj
    RETURNING order_id
  )
  SELECT count(*) INTO v_faites FROM journal;

  UPDATE public.abandoned_carts a SET customer_email = '', customer_name = NULL
  FROM public.commandes_anonymisation_journal j
  WHERE j.lot = v_lot AND a.order_id = j.order_id;
  GET DIAGNOSTICS v_rappels = ROW_COUNT;

  RETURN v_rapport || jsonb_build_object('anonymisees', v_faites, 'anciens_rappels_vides', v_rappels, 'lot', v_lot);
END;
$$;
REVOKE ALL ON FUNCTION public.commandes_anonymiser_v1(boolean, text, integer, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commandes_anonymiser_v1(boolean, text, integer, interval) TO service_role;
