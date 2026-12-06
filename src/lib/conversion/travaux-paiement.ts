import Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase';
import { prendreTravauxPaiement, SuiviPaiement } from '@/lib/conversion/paiement-durable';
import { enregistrerEvenementTentative } from '@/lib/conversion/tentative';
import { traiterSessionPayee } from '@/lib/session-payee';
import { optionsStripeRecette } from '@/lib/conversion/prestataires-recette';

function connecterStripe(isTest: boolean): Stripe | null {
  const key = isTest ? process.env.STRIPE_SECRET_KEY_TEST : process.env.STRIPE_SECRET_KEY;
  const prefix = isTest ? /^(sk|rk)_test_/ : /^(sk|rk)_live_/;
  return key && prefix.test(key) ? new Stripe(key, {
    apiVersion: '2026-04-22.dahlia', timeout: 8000, maxNetworkRetries: 0,
    ...(isTest ? optionsStripeRecette() : {}),
  }) : null;
}

export async function traiterTravauxPaiement(isTest: boolean, limite = 4) {
  const resultats = { done: 0, queued: 0, review: 0, unavailable: false };
  if (process.env.CONVERSION_PAYMENT_WORKER !== '1') return resultats;
  if (process.env.CONVERSION_RECIPE_MODE === '1' && !isTest) return { ...resultats, unavailable: true };
  const stripe = connecterStripe(isTest);
  if (!stripe) return { ...resultats, unavailable: true };

  for (const job of await prendreTravauxPaiement(isTest, limite)) {
    const suivi = new SuiviPaiement(job);
    try {
      const { data: order, error } = await supabaseAdmin.from('orders')
        .select('stripe_session_id').eq('id', job.order_id).eq('is_test', isTest).maybeSingle();
      if (error || !order?.stripe_session_id) throw new Error('Session introuvable');
      const session = await stripe.checkout.sessions.retrieve(order.stripe_session_id);
      if (session.livemode === isTest || session.metadata?.order_id !== job.order_id ||
          (session.payment_status !== 'paid' && !(session.payment_status === 'no_payment_required' && session.amount_total === 0))) {
        throw new Error('Session non confirmée');
      }
      const reponse = await traiterSessionPayee(session, { stripe, isTestEvent: isTest, suivi });
      if (reponse.status !== 200) suivi.signaler('execution');
    } catch {
      suivi.signaler('execution');
    }
    try {
      resultats[await suivi.terminer()]++;
    } catch {
      // Le bail échoit en base. L'instance suivante relit les marques d'exécution.
      resultats.unavailable = true;
    }
  }
  return resultats;
}

export async function verifierSessionsEchues(isTest: boolean) {
  if (process.env.CONVERSION_PAYMENT_WORKER !== '1') return { rapprochees: 0, erreurs: 0 };
  const stripe = connecterStripe(isTest);
  if (!stripe || (process.env.CONVERSION_RECIPE_MODE === '1' && !isTest)) return { rapprochees: 0, erreurs: 1 };
  const { data, error } = await supabaseAdmin.from('conversion_checkout_attempts')
    .select('id,stripe_session_id').eq('is_test', isTest).eq('status', 'open')
    .lte('expires_at', new Date().toISOString()).not('stripe_session_id', 'is', null)
    .order('expires_at', { ascending: true }).limit(12);
  if (error) return { rapprochees: 0, erreurs: 1 };
  let rapprochees = 0;
  let erreurs = 0;
  for (const a of data ?? []) {
    try {
      const session = await stripe.checkout.sessions.retrieve(a.stripe_session_id);
      if (session.livemode === isTest || session.metadata?.conversion_attempt_id !== a.id || !session.metadata?.order_id) {
        throw new Error('Session non rattachée');
      }
      if (session.payment_status === 'paid' || (session.payment_status === 'no_payment_required' && session.amount_total === 0)) {
        if ((await traiterSessionPayee(session, { stripe, isTestEvent: isTest })).status !== 200) throw new Error('Règlement non rapproché');
      } else if (session.status === 'expired') {
        const { error: fermeture } = await supabaseAdmin.from('orders').update({ status: 'abandoned', updated_at: new Date().toISOString() })
          .eq('id', session.metadata.order_id).eq('conversion_attempt_id', a.id).eq('status', 'pending').is('stripe_session_id', null);
        if (fermeture) throw new Error('Commande non mise à jour');
        await enregistrerEvenementTentative(session.id, 'expired');
        if (session.metadata.conversion_pilot) {
          const { libererQuotaPilote } = await import('@/lib/conversion/checkout-offres-recette');
          if (!await libererQuotaPilote(session.metadata, session.currency, session.livemode)) throw new Error('Quota non libéré');
        }
      } else if (session.status === 'complete') {
        const { error: differe } = await supabaseAdmin.from('orders')
          .update({ stripe_session_id: session.id, recovery_skip_reason: 'paiement en cours de validation' })
          .eq('id', session.metadata.order_id).eq('conversion_attempt_id', a.id).eq('status', 'pending');
        if (differe) throw new Error('Paiement différé non rapproché');
        await enregistrerEvenementTentative(session.id, 'pending');
      } else continue;
      rapprochees++;
    } catch {
      erreurs++;
    }
  }
  return { rapprochees, erreurs };
}
