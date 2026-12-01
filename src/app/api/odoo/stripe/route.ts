import { NextRequest, NextResponse } from 'next/server';
import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase';
import { adminOuConnecteur } from '@/lib/odoo/acces';
import { getStripe, stripeConfigured } from '@/lib/finance/stripe-payout';
import { toutLire } from '@/lib/finance/tout-lire';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/* ═══════════════════════════════════════════════════════════════
   MOUVEMENTS STRIPE POUR LE JOURNAL « STRIPE » D'ODOO

   Le solde Stripe est un compte de trésorerie à part entière : chaque
   encaissement y entre brut, les frais en sortent, les virements vers
   la banque le vident. La tâche Claude reporte ces mouvements dans le
   journal Stripe d'Odoo ; Odoo y rapproche chaque encaissement de sa
   facture (numéro dans le libellé), ce qui solde les factures à la date
   réelle du paiement.

   GET ?depuis=AAAA-MM-JJ&jusqua=AAAA-MM-JJ (jusqua exclu, 31 jours au
   plus). Lecture seule, côté Stripe comme côté base.
   ═══════════════════════════════════════════════════════════════ */

const jourParis = (ts: number) => new Date(ts * 1000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const valide = (s: string | null) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const id = (x: any): string | null => (typeof x === 'string' ? x : x?.id) || null;

export async function GET(req: NextRequest) {
  if (!await adminOuConnecteur(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  if (!stripeConfigured()) return NextResponse.json({ error: 'Stripe non configuré' }, { status: 503 });
  const depuis = req.nextUrl.searchParams.get('depuis');
  const jusqua = req.nextUrl.searchParams.get('jusqua');
  if (!valide(depuis) || !valide(jusqua) || jusqua! <= depuis!) {
    return NextResponse.json({ error: 'depuis et jusqua (AAAA-MM-JJ) requis' }, { status: 400 });
  }
  const debut = Math.floor(new Date(`${depuis}T00:00:00+01:00`).getTime() / 1000);
  const fin = Math.floor(new Date(`${jusqua}T00:00:00+01:00`).getTime() / 1000);
  if (fin - debut > 32 * 86400) return NextResponse.json({ error: '31 jours au plus par appel' }, { status: 400 });

  try {
    const stripe = getStripe();

    /* Paiement → commande : la session Checkout porte order_id dans ses
       métadonnées ; elle a été créée avant le paiement (jusqu'à 2 jours
       avant pour un lien de paiement d'une commande manuelle). */
    const commandeDuPaiement = new Map<string, string>();
    for await (const s of stripe.checkout.sessions.list({ created: { gte: debut - 3 * 86400, lt: fin }, limit: 100 })) {
      const pi = id(s.payment_intent);
      if (pi && s.metadata?.order_id) commandeDuPaiement.set(pi, s.metadata.order_id);
    }

    const bruts: Stripe.BalanceTransaction[] = [];
    for await (const bt of stripe.balanceTransactions.list({ created: { gte: debut, lt: fin }, limit: 100, expand: ['data.source'] })) {
      bruts.push(bt);
    }

    /* Commandes et pièces concernées, en une lecture. */
    const paiementDe = (bt: Stripe.BalanceTransaction): string | null => {
      const src: any = bt.source;
      if (!src || typeof src === 'string') return null;
      return id(src.payment_intent) || id(src.charge?.payment_intent) || null;
    };
    const ordreIds = Array.from(new Set(bruts.map(b => commandeDuPaiement.get(paiementDe(b) || '') || '').filter(Boolean)));
    const commandes = new Map<string, any>();
    const pieces = new Map<string, any[]>();
    for (let i = 0; i < ordreIds.length; i += 200) {
      const lot = ordreIds.slice(i, i + 200);
      const { data: ords } = await supabaseAdmin.from('orders').select('id, order_number, customer_email').in('id', lot);
      for (const o of ords || []) commandes.set(o.id, o);
      const factures = await toutLire<any>(() => supabaseAdmin.from('invoices')
        .select('order_id, number, status, total_ttc, date').in('order_id', lot).neq('status', 'cancelled').order('date').order('number'));
      for (const f of factures) pieces.set(f.order_id, [...(pieces.get(f.order_id) || []), f]);
    }

    const mouvements = bruts.map(bt => {
      const pi = paiementDe(bt);
      const ordreId = pi ? commandeDuPaiement.get(pi) : undefined;
      const cmd = ordreId ? commandes.get(ordreId) : undefined;
      const liees = ordreId ? pieces.get(ordreId) || [] : [];
      const montant = bt.amount / 100;
      const facture = liees.find(f => f.status !== 'avoir')?.number || null;
      /* Remboursement : l'avoir du même montant, sinon le dernier émis. */
      const avoirs = liees.filter(f => f.status === 'avoir');
      const avoir = bt.type === 'refund'
        ? (avoirs.find(a => Math.abs(Math.abs(Number(a.total_ttc)) - Math.abs(montant)) < 0.005) || avoirs[avoirs.length - 1])?.number || null
        : null;
      const type = ['charge', 'payment'].includes(bt.type) ? 'encaissement'
        : ['refund', 'payment_refund'].includes(bt.type) ? 'remboursement'
        : bt.type === 'payout' ? 'virement'
        : ['stripe_fee', 'application_fee', 'tax'].includes(bt.type) ? 'frais'
        : 'ajustement';
      return {
        id: bt.id,
        date: jourParis(bt.created),
        type,
        type_stripe: bt.type,
        devise: bt.currency.toUpperCase(),
        montant,
        frais: bt.fee / 100,
        net: bt.net / 100,
        commande: cmd?.order_number || null,
        facture,
        avoir,
        client_email: cmd?.customer_email || null,
        libelle: bt.description || null,
      };
    });

    return NextResponse.json({ depuis, jusqua, mouvements });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || String(e) }, { status: 500 });
  }
}
