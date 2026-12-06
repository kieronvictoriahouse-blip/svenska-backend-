import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase';
import { requireAuth } from '@/lib/auth';
import { traiterSessionPayee } from '@/lib/session-payee';
import { enregistrerEvenementTentative } from '@/lib/conversion/tentative';
import { depuisMinor } from '@/lib/devise';
import { optionsStripeRecette } from '@/lib/conversion/prestataires-recette';

export const runtime = 'nodejs';
export const maxDuration = 120;

// Réconcilie les commandes avec Stripe : pour chaque session de paiement RÉUSSIE,
// si la commande liée est restée "pending" (webhook raté), on la traite EXACTEMENT
// comme le webhook l'aurait fait (@/lib/session-payee) : statut payé, usage du
// code promo, facture, compta, fidélité, emails, étiquette relais. Avant, seul le
// statut changeait — « sans email ni facture (déjà gérés ailleurs) », sauf que
// l'ailleurs, c'était justement le webhook raté. Idempotent : la prise du statut
// ne réussit qu'une fois. Sert de filet quand un webhook a échoué.
export async function POST(req: NextRequest) {
  // Auth : admin connecté OU appel interne du cron (Bearer CRON_SECRET, jamais en dur)
  const cronSecret = process.env.CRON_SECRET;
  const cronOk = !!cronSecret && req.headers.get('authorization') === `Bearer ${cronSecret}`;
  if (!cronOk && !await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });

  const recette = process.env.CONVERSION_RECIPE_MODE === '1';
  const stripeKey = recette ? process.env.STRIPE_SECRET_KEY_TEST : process.env.STRIPE_SECRET_KEY;
  if (!stripeKey || (recette && !/^(sk|rk)_test_/.test(stripeKey))) {
    return NextResponse.json({ error: 'Stripe non configuré' }, { status: 500 });
  }
  const stripe = new Stripe(stripeKey, { apiVersion: '2026-04-22.dahlia', ...(recette ? optionsStripeRecette() : {}) });

  const fixed: any[] = [];
  const skipped: string[] = [];

  // Parcourt les sessions Checkout récentes (paginé, jusqu'à ~300)
  let startingAfter: string | undefined;
  for (let page = 0; page < 3; page++) {
    const sessions = await stripe.checkout.sessions.list({ limit: 100, ...(startingAfter ? { starting_after: startingAfter } : {}) });
    for (const s of sessions.data) {
      if (s.payment_status !== 'paid') continue;
      const orderId = s.metadata?.order_id;
      if (!orderId) continue;

      const { data: order, error } = await supabaseAdmin
        .from('orders').select('id, order_number, status, conversion_attempt_id').eq('id', orderId).eq('is_test', recette).maybeSingle();
      if (error) return NextResponse.json({ error: 'Lecture du rapprochement indisponible' }, { status: 503 });
      if (!order) { skipped.push(`${s.id} (commande introuvable)`); continue; }
      const tracked = Boolean(order.conversion_attempt_id);
      if (tracked && order.conversion_attempt_id !== s.metadata?.conversion_attempt_id) {
        skipped.push(`${order.order_number} (session non rattachée à la tentative)`);
        continue;
      }
      /* Seul un brouillon jamais soldé passe en « payée ». Le test ne
         visait que « paid » et « refunded » : une commande expédiée,
         livrée ou annulée retombait en « payée » à chaque passage. */
      if (!['pending', 'abandoned'].includes(order.status)) {
        if (tracked && ['paid', 'confirmed', 'preparing', 'partial', 'shipped', 'delivered', 'refunded'].includes(order.status)) {
          await enregistrerEvenementTentative(s.id, 'paid');
        }
        skipped.push(order.order_number);
        continue;
      }

      const r = await traiterSessionPayee(s as any, { stripe, isTestEvent: !s.livemode });
      if (r.status !== 200) { skipped.push(`${order.order_number} (erreur: ${String(r.body?.error || r.status)})`); continue; }
      if (tracked) await enregistrerEvenementTentative(s.id, 'paid');
      if (r.body?.duplicate) { skipped.push(`${order.order_number} (déjà traitée entre-temps)`); continue; }

      // Devise ajoutée hors EUR seulement : la sortie SC reste identique.
      fixed.push({
        order: order.order_number,
        email: (s as any).customer_details?.email || '',
        total: depuisMinor(s.amount_total || 0, s.currency),
        ...(s.currency && s.currency !== 'eur' ? { currency: s.currency.toUpperCase() } : {}),
      });
    }
    if (!sessions.has_more) break;
    startingAfter = sessions.data[sessions.data.length - 1]?.id;
  }

  // Balayage : les commandes restées "pending" sans paiement Stripe depuis
  // plus de 3 h sont des paniers abandonnés → statut "abandoned".
  const cutoff = new Date(Date.now() - 3 * 3600 * 1000).toISOString();
  const { data: swept, error: sweepError } = await supabaseAdmin
    .from('orders')
    .update({ status: 'abandoned', updated_at: new Date().toISOString() })
    .eq('status', 'pending')
    .eq('is_test', recette)
    .is('stripe_session_id', null)
    .is('conversion_attempt_id', null)
    .lt('created_at', cutoff)
    .select('order_number');
  if (sweepError) return NextResponse.json({ error: 'Balayage des commandes indisponible' }, { status: 503 });
  const abandoned = (swept || []).map(o => o.order_number);

  return NextResponse.json({
    message: `${fixed.length} commande(s) réconciliée(s), ${abandoned.length} abandonnée(s).`,
    fixed,
    abandoned,
    skipped,
  });
}
