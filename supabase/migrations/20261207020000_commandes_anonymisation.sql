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
--
-- Exclues (obligation légale, preuve de paiement ou décision en attente) :
-- - facture ;
-- - trace de paiement ou de remboursement : Stripe (balance_tx, frais),
--   remboursement, montant réglé, e-mail de confirmation envoyé ;
-- - paiement reçu selon Conversion : ligne conversion_payment_jobs (paid_at),
--   ou tentative rattachée qui n'est ni expirée ni échouée (paid,
--   reconciliation, pending, open, creating) ;
-- - lien de paiement envoyé (devis, prospect professionnel : décision du
--   titulaire en attente sur la durée, 3 ans possibles) ;
-- - litige ou contestation mentionnés dans les notes (gel) ;
-- - expédition ou préparation ;
-- - message client rattaché, par la commande ou par l'adresse e-mail ;
-- - parrainage ; mouvement de stock.
--
-- Effacé : nom, e-mail, téléphone, adresses, notes, point relais, jeton de
-- reprise de panier (secret), code promo nominatif. Gardé comme preuve, sans
-- identité directe : identifiant de session Stripe, lien de paiement, jeton
-- Snipcart, lien vers la commande reprise. Gardé aussi : numéro, statut,
-- dates, lignes, montants, devise, pays, langue, mode de livraison, boutique.
-- ATTENTION, au sens du RGPD : avec ces clés, la personne reste retrouvable
-- (par Stripe, ou par la commande reprise, payée et conservée avec
-- l'identité). C'est donc une PSEUDONYMISATION, pas une anonymisation. Le
-- titulaire choisit : (a) garder ces clés (pseudonymisation) ou (b) les
-- effacer aussi, la commande reprise devenant un simple « reprise : oui ».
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

-- Motifs d'exclusion d'une commande, évalués au calcul ET au moment d'écrire.
CREATE OR REPLACE FUNCTION public.commandes_anonymisation_motifs_v1(p_order uuid)
RETURNS text[]
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT array_remove(ARRAY[
    CASE WHEN o.invoice_number IS NOT NULL
           OR EXISTS (SELECT 1 FROM public.invoices i WHERE i.order_id::text = o.id::text) THEN 'facture' END,
    CASE WHEN o.stripe_balance_tx IS NOT NULL OR o.stripe_fee_eur IS NOT NULL OR o.refunded_at IS NOT NULL
           OR coalesce(o.refunded_amount, 0) > 0
           OR coalesce(o.refunds, '[]'::jsonb) NOT IN ('[]'::jsonb, '{}'::jsonb, 'null'::jsonb)
           OR o.montant_regle_devise IS NOT NULL OR o.welcome_email_sent_at IS NOT NULL THEN 'paiement' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.conversion_payment_jobs j WHERE j.order_id = o.id)
           OR (o.conversion_attempt_id IS NOT NULL AND EXISTS (
                 SELECT 1 FROM public.conversion_checkout_attempts a
                 WHERE a.id = o.conversion_attempt_id AND a.status NOT IN ('expired', 'failed'))) THEN 'paiement_conversion' END,
    CASE WHEN o.payment_link_sent_at IS NOT NULL THEN 'lien_paiement' END,
    CASE WHEN coalesce(o.notes, '') ~* '(litige|contestation|dispute|chargeback|opposition bancaire|impay)' THEN 'litige' END,
    CASE WHEN o.tracking_number IS NOT NULL OR o.logspher_shipment_id IS NOT NULL OR o.mondial_relay_tracking IS NOT NULL
           OR o.picked_at IS NOT NULL OR o.last_shipment IS NOT NULL THEN 'expedition' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.inbox_messages m WHERE m.order_id::text = o.id::text)
           OR (o.customer_email IS NOT NULL AND EXISTS (
                 SELECT 1 FROM public.inbox_messages m WHERE lower(m.from_email) = lower(o.customer_email))) THEN 'message_client' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.referrals r WHERE r.order_id::text = o.id::text) THEN 'parrainage' END,
    CASE WHEN EXISTS (SELECT 1 FROM public.stock_movements s WHERE s.order_id::text = o.id::text) THEN 'mouvement_stock' END
  ], NULL)
  FROM public.orders o WHERE o.id = p_order;
$$;
REVOKE ALL ON FUNCTION public.commandes_anonymisation_motifs_v1(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commandes_anonymisation_motifs_v1(uuid) TO service_role;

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
  c record;
  v_motifs text[];
BEGIN
  IF coalesce(p_executer, false) AND NOT v_executer THEN
    RAISE EXCEPTION 'Phrase de confirmation absente ou inexacte : rien n''est modifié.';
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS anonymisation_candidats (
    id uuid PRIMARY KEY, order_number text, status text, is_test boolean, created_at timestamptz,
    perso boolean, motifs text[], code_nominatif boolean, rappels integer
  ) ON COMMIT DROP;
  TRUNCATE anonymisation_candidats;

  INSERT INTO anonymisation_candidats
  SELECT o.id, o.order_number, o.status, o.is_test, o.created_at,
    (o.customer_email IS NOT NULL OR o.customer_name IS NOT NULL OR o.customer_phone IS NOT NULL
      OR coalesce(o.shipping_address, '{}'::jsonb) <> '{}'::jsonb OR coalesce(o.billing_address, '{}'::jsonb) <> '{}'::jsonb
      OR o.notes IS NOT NULL OR o.relay_point_id IS NOT NULL OR o.relay_point_name IS NOT NULL
      OR o.relay_point_address IS NOT NULL OR o.recovery_token IS NOT NULL),
    public.commandes_anonymisation_motifs_v1(o.id),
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
      'facture', count(*) FILTER (WHERE 'facture' = ANY (motifs)),
      'paiement_ou_remboursement', count(*) FILTER (WHERE 'paiement' = ANY (motifs)),
      'paiement_conversion', count(*) FILTER (WHERE 'paiement_conversion' = ANY (motifs)),
      'lien_paiement', count(*) FILTER (WHERE 'lien_paiement' = ANY (motifs)),
      'litige', count(*) FILTER (WHERE 'litige' = ANY (motifs)),
      'expedition', count(*) FILTER (WHERE 'expedition' = ANY (motifs)),
      'message_client', count(*) FILTER (WHERE 'message_client' = ANY (motifs)),
      'parrainage', count(*) FILTER (WHERE 'parrainage' = ANY (motifs)),
      'mouvement_stock', count(*) FILTER (WHERE 'mouvement_stock' = ANY (motifs)),
      'total', count(*) FILTER (WHERE cardinality(motifs) > 0)),
    'deja_sans_donnee_personnelle', count(*) FILTER (WHERE NOT perso AND cardinality(motifs) = 0),
    'a_anonymiser', count(*) FILTER (WHERE perso AND cardinality(motifs) = 0),
    'a_anonymiser_tests', count(*) FILTER (WHERE is_test AND perso AND cardinality(motifs) = 0),
    'a_anonymiser_par_statut', coalesce((SELECT jsonb_object_agg(status, n) FROM (
        SELECT status, count(*) AS n FROM anonymisation_candidats
        WHERE perso AND cardinality(motifs) = 0 GROUP BY status) s), '{}'::jsonb),
    'codes_nominatifs_retires', count(*) FILTER (WHERE code_nominatif AND perso AND cardinality(motifs) = 0),
    'anciens_rappels_rattaches', coalesce(sum(rappels) FILTER (WHERE perso AND cardinality(motifs) = 0), 0),
    'plus_ancienne', min(created_at)::date, 'plus_recente', max(created_at)::date,
    'limite_par_appel', v_limite
  ) INTO v_rapport
  FROM anonymisation_candidats;

  IF NOT v_executer THEN
    RETURN v_rapport;
  END IF;

  FOR c IN
    SELECT * FROM anonymisation_candidats
    WHERE perso AND cardinality(motifs) = 0
    ORDER BY created_at LIMIT v_limite
  LOOP
    -- Revérifié au moment d'écrire, verrou pris : une commande payée, facturée,
    -- confirmée ou liée à un paiement entre-temps n'est jamais touchée.
    PERFORM 1 FROM public.orders o WHERE o.id = c.id AND o.status IN ('pending', 'abandoned', 'cancelled') FOR UPDATE;
    IF NOT FOUND THEN CONTINUE; END IF;
    v_motifs := public.commandes_anonymisation_motifs_v1(c.id);
    IF cardinality(v_motifs) > 0 THEN CONTINUE; END IF;

    UPDATE public.orders o SET
      customer_name = NULL, customer_email = NULL, customer_phone = NULL,
      shipping_address = '{}'::jsonb, billing_address = '{}'::jsonb, notes = NULL,
      relay_point_id = NULL, relay_point_name = NULL, relay_point_address = NULL, relay_point_pays = NULL,
      relay_carrier_uuid = NULL, recovery_token = NULL,
      promo_code = CASE WHEN c.code_nominatif THEN NULL ELSE o.promo_code END
    WHERE o.id = c.id;

    INSERT INTO public.commandes_anonymisation_journal (order_id, order_number, statut, cree_le, lot, champs)
    VALUES (c.id, c.order_number, c.status, c.created_at, v_lot,
      ARRAY['customer_name', 'customer_email', 'customer_phone', 'shipping_address', 'billing_address', 'notes',
            'relay_point', 'recovery_token']
        || CASE WHEN c.code_nominatif THEN ARRAY['promo_code'] ELSE ARRAY[]::text[] END);
    v_faites := v_faites + 1;
  END LOOP;

  UPDATE public.abandoned_carts a SET customer_email = '', customer_name = NULL
  FROM public.commandes_anonymisation_journal j
  WHERE j.lot = v_lot AND a.order_id = j.order_id;
  GET DIAGNOSTICS v_rappels = ROW_COUNT;

  RETURN v_rapport || jsonb_build_object('anonymisees', v_faites, 'anciens_rappels_vides', v_rappels, 'lot', v_lot);
END;
$$;
REVOKE ALL ON FUNCTION public.commandes_anonymiser_v1(boolean, text, integer, interval) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commandes_anonymiser_v1(boolean, text, integer, interval) TO service_role;
