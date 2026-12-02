import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { createInvoiceFromOrder } from '@/lib/invoice-utils';
import { requireAuth } from '@/lib/auth';
import { toutLire } from '@/lib/finance/tout-lire';
import { normDevise } from '@/lib/devise';
import { assurerContreValeur, comptabiliserVenteHorsEur } from '@/lib/vente-hors-eur';
import { etatSeuilUe } from '@/lib/seuil-ue';
import { logSystemEvent } from '@/lib/system-events';
import { getStripe, stripeConfigured } from '@/lib/finance/stripe-payout';
import { jetonConnecteur } from '@/lib/odoo/acces';

export const dynamic = 'force-dynamic';
// Toutes les commandes payées sont relues : il faut du temps.
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  // Auth : admin connecté, appel interne du cron (Bearer CRON_SECRET),
  // ou tâche Claude du connecteur Odoo (jeton), qui peut la relancer.
  const cronSecret = process.env.CRON_SECRET;
  const cronOk = !!cronSecret && req.headers.get('authorization') === `Bearer ${cronSecret}`;
  if (!cronOk && !await requireAuth(req) && !await jetonConnecteur(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const created: string[] = [];
  const skipped: string[] = [];
  const invoicesCreated: string[] = [];
  const removed: string[] = [];

  // ── Nettoyage : retirer les écritures des commandes devenues test ou
  //    hors-stats (auto-réparation — évite un CA gonflé par des commandes
  //    de démo qui avaient déjà été synchronisées). Même périmètre que le
  //    dashboard commandes : is_test OU exclude_from_stats.
  const { data: excludedOrders } = await supabaseAdmin
    .from('orders')
    .select('id, order_number')
    .or('is_test.eq.true,exclude_from_stats.eq.true');
  for (const o of excludedOrders || []) {
    const { data: del } = await supabaseAdmin
      .from('accounting_entries')
      .delete()
      .eq('reference_type', 'order')
      .eq('reference_id', o.id)
      .select('id');
    // Leurs remboursements suivent la vente hors du CA.
    const { data: delRemb } = await supabaseAdmin
      .from('accounting_entries')
      .delete()
      .eq('reference_type', 'refund')
      .or(`reference_id.eq.${o.id},reference_id.like.${o.id}#*`)
      .select('id');
    if ((del && del.length) || (delRemb && delRemb.length)) removed.push(o.order_number);
  }

  // ── Sync orders → recettes + factures manquantes ────────────────────────
  // Toutes les commandes payées : au-delà de 1000, le filet de sécurité
  // ne voyait plus les plus récentes (pas de facture, pas de recette).
  const orders = await toutLire(() => supabaseAdmin
    .from('orders')
    .select('*')
    .in('status', ['paid', 'confirmed', 'shipped', 'delivered'])
    .or('is_test.is.null,is_test.eq.false')
    .or('exclude_from_stats.is.null,exclude_from_stats.eq.false')
    .order('created_at', { ascending: true })
    .order('id', { ascending: true }));

  for (const order of orders || []) {
    /* Vente hors EUR (boutique en couronnes) : la recette se passe en
       EUROS, au montant réellement crédité par Stripe. On pose d'abord la
       contre-valeur (relevé Stripe, BCE après 48 h), puis la facture, puis
       la recette, par le module partagé. Une commande en EUR (Swedish
       Cravings) ne passe jamais ici : son chemin plus bas est inchangé. */
    const devise = normDevise(order.currency);
    if (devise !== 'EUR') {
      const stripe = stripeConfigured() ? getStripe() : null;
      const cv = await assurerContreValeur(order, { stripe, repliBce: 'si_ancienne' });
      if (!cv.ok) { skipped.push(`${order.order_number} (contre-valeur EUR ${cv.raison})`); continue; }
      Object.assign(order, cv.order);
      const { data: invRowsHe } = await supabaseAdmin
        .from('invoices').select('id').eq('order_id', order.id).limit(1);
      if (!(invRowsHe && invRowsHe.length > 0) && order.customer_email) {
        try {
          const inv = await createInvoiceFromOrder(order);
          if (inv) invoicesCreated.push(order.order_number);
        } catch { /* non bloquant */ }
      }
      const r = await comptabiliserVenteHorsEur(order.id, { stripe, repliBce: 'si_ancienne' });
      if (r.statut === 'inscrite' || r.statut === 'rattachee') created.push(order.order_number);
      else skipped.push(`${order.order_number} (${r.statut})`);
      continue;
    }

    // Créer la facture si manquante
    const { data: invRows } = await supabaseAdmin
      .from('invoices').select('id').eq('order_id', order.id).limit(1);
    const existingInv = invRows && invRows.length > 0;
    if (!existingInv && order.customer_email) {
      try {
        const inv = await createInvoiceFromOrder(order);
        if (inv) invoicesCreated.push(order.order_number);
      } catch { /* non bloquant */ }
    }

    // Entrée comptable (income uniquement — les frais_stripe sont séparés)
    // .limit(1) et non .maybeSingle() : si des doublons existent déjà,
    // maybeSingle renvoie une erreur → data null → on réinsérerait (la cause
    // historique du CA gonflé). Un simple test de présence évite ça.
    const { data: existingRows } = await supabaseAdmin
      .from('accounting_entries')
      .select('id')
      .eq('reference_type', 'order')
      .eq('reference_id', order.id)
      .eq('type', 'income')
      .limit(1);
    const existing = existingRows && existingRows.length > 0;

    /* Jour à Paris, pas en UTC : une commande de 0 h 30 le 1er du mois
       tombait la veille — dans le mois (voire le trimestre URSSAF) d'avant. */
    const orderDate = new Date(order.created_at || Date.now()).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

    if (existing) {
      skipped.push(order.order_number);
    } else {
      const category = order.source === 'manual' ? 'vente_directe' : 'vente_en_ligne';
      await supabaseAdmin.from('accounting_entries').insert({
        date: orderDate,
        type: 'income',
        category,
        description: `Commande ${order.order_number}${order.customer_name ? ' — ' + order.customer_name : ''}`,
        amount: order.total || 0,
        reference_type: 'order',
        reference_id: order.id,
        reference_number: order.order_number,
      });
      created.push(order.order_number);
    }

    // Frais Stripe automatiques — uniquement pour les commandes passées par Stripe
    if (order.stripe_session_id && (order.total || 0) > 0) {
      const { data: stripeRows } = await supabaseAdmin
        .from('accounting_entries').select('id')
        .eq('reference_type', 'order').eq('reference_id', order.id).eq('category', 'frais_stripe')
        .limit(1);
      if (!(stripeRows && stripeRows.length > 0)) {
        const stripeFee = Math.round(((order.total || 0) * 0.015 + 0.25) * 100) / 100;
        await supabaseAdmin.from('accounting_entries').insert({
          date: orderDate,
          type: 'expense',
          category: 'frais_stripe',
          description: `Frais Stripe — ${order.order_number}`,
          amount: stripeFee,
          reference_type: 'order',
          reference_id: order.id,
          reference_number: order.order_number,
        });
        created.push(`STRIPE-${order.order_number}`);
      }
    }
  }

  // ── Sync receptions → achats ────────────────────────────────────────────
  const { data: receptions } = await supabaseAdmin
    .from('receptions')
    .select('id, number, supplier_name, lines, received_at, status')
    .neq('status', 'cancelled');

  for (const rec of receptions || []) {
    const { data: existingRec } = await supabaseAdmin
      .from('accounting_entries')
      .select('id')
      .eq('reference_type', 'reception')
      .eq('reference_id', rec.id)
      .limit(1);

    if (existingRec && existingRec.length > 0) { skipped.push(rec.number); continue; }

    const lines: any[] = typeof rec.lines === 'string' ? JSON.parse(rec.lines) : rec.lines || [];
    /* Coût en EUROS : les réceptions nées d'un ticket portaient le prix en
       couronnes dans unit_cost (avant le correctif de cout-achat) — la
       dépense sortait ~11 fois trop forte. unit_cost_eur d'abord. */
    const total = lines.reduce(
      (s: number, l: any) => s + (parseFloat(l.received_qty ?? l.qty_received) || 0)
        * (parseFloat(l.unit_cost_eur ?? l.unit_cost) || 0),
      0,
    );
    if (total <= 0) { skipped.push(rec.number); continue; }

    const date = rec.received_at
      ? rec.received_at.split('T')[0]
      : new Date().toISOString().split('T')[0];

    await supabaseAdmin.from('accounting_entries').insert({
      date,
      type: 'expense',
      category: 'achat_marchandise',
      description: `Réception ${rec.number}${rec.supplier_name ? ' — ' + rec.supplier_name : ''}`,
      amount: Math.round(total * 100) / 100,
      reference_type: 'reception',
      reference_id: rec.id,
      reference_number: rec.number,
    });
    created.push(rec.number);
  }

  // ── Sync landed costs → frais logistiques ──────────────────────────────
  const { data: landedCosts } = await supabaseAdmin
    .from('landed_costs')
    .select('id, reception_id, description, amount, created_at, receptions(number)')
    .eq('status', 'validated');

  for (const lc of landedCosts || []) {
    const { data: existingLc } = await supabaseAdmin
      .from('accounting_entries')
      .select('id')
      .eq('reference_type', 'landed_cost')
      .eq('reference_id', lc.id)
      .limit(1);

    if (existingLc && existingLc.length > 0) { skipped.push(`LC-${lc.id.slice(0, 6)}`); continue; }

    const date = lc.created_at
      ? lc.created_at.split('T')[0]
      : new Date().toISOString().split('T')[0];

    const recNum = (lc as any).receptions?.number || null;

    await supabaseAdmin.from('accounting_entries').insert({
      date,
      type: 'expense',
      category: 'frais_logistique',
      description: `${lc.description}${recNum ? ' — ' + recNum : ''}`,
      amount: lc.amount,
      reference_type: 'landed_cost',
      reference_id: lc.id,
      reference_number: recNum,
    });
    created.push(`LC-${lc.id.slice(0, 6)}`);
  }

  /* Seuil européen de vente à distance (10 000 €) : simple lecture, on
     journalise à partir de 75 %. Ne change ni la synchro ni sa réponse. */
  try {
    const e = await etatSeuilUe();
    if (e.niveau !== 'ok') {
      await logSystemEvent({
        source: 'accounting', level: e.niveau === 'bloque' ? 'error' : 'warn',
        message: `Seuil européen de vente à distance : ${Math.round(e.ratio * 100)} %`,
        context: { ...e },
      });
    }
  } catch { /* garde-fou, jamais bloquant */ }

  return NextResponse.json({ created, skipped, removed, count: created.length, removedCount: removed.length });
}
