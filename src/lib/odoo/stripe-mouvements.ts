import type Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase';
import { getStripe } from '@/lib/finance/stripe-payout';
import { toutLire } from '@/lib/finance/tout-lire';

/* ═══════════════════════════════════════════════════════════════
   MOUVEMENTS STRIPE → LIGNES DU JOURNAL « STRIPE » D'ODOO

   Le solde Stripe est un compte de trésorerie : chaque encaissement y
   entre brut, les frais en sortent, les virements vers la banque le
   vident. Ce module lit les mouvements Stripe d'une période, retrouve
   la commande et la facture de chacun, et en fait des lignes de relevé
   prêtes pour Odoo :

   · encaissement : montant brut, « FAC-… SD-… — paiement Stripe », nom
     du client — Odoo le lettre avec la facture ;
   · vente de caisse (Tap to Pay, sans session de paiement) : reliée à
     la facture « Vente au marché » du même jour et du même montant ;
   · remboursement : relié à l'avoir de la commande ;
   · frais de transaction : une ligne par jour ;
   · virement vers la banque, frais du terminal ;
   · paiements d'essai (1 € et moins sans facture, commandes de test) :
     « Paiement test … », rangés hors chiffre d'affaires.

   Les couples avance/remboursement d'avance d'un virement instantané
   (advance, advance_funding) s'annulent : ils ne sont pas repris.
   ═══════════════════════════════════════════════════════════════ */

export type TypeMouvement = 'encaissement' | 'remboursement' | 'virement' | 'frais' | 'ajustement';

export type Mouvement = {
  id: string;
  date: string;
  type: TypeMouvement;
  type_stripe: string;
  devise: string;
  montant: number;
  frais: number;
  net: number;
  commande: string | null;
  facture: string | null;
  avoir: string | null;
  client: string | null;
  client_email: string | null;
  libelle: string | null;
};

export type LigneReleve = {
  ref: string;          // unique : identifiant Stripe, ou « frais:AAAA-MM-JJ »
  date: string;
  montant: number;      // signé
  libelle: string;
  partenaire: string | null;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
export const jourParis = (ts: number) => new Date(ts * 1000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
/** Minuit à Paris du jour donné, en secondes Unix (heure d'été comprise). */
export function minuitParis(jour: string): number {
  const midi = new Date(`${jour}T12:00:00Z`);
  const decalage = Number(midi.toLocaleString('en-US', { timeZone: 'Europe/Paris', hour: '2-digit', hour12: false })) - 12;
  return Math.floor(new Date(`${jour}T00:00:00Z`).getTime() / 1000) - decalage * 3600;
}
const id = (x: any): string | null => (typeof x === 'string' ? x : x?.id) || null;

/** Mouvements Stripe créés dans [depuis, jusqua[ (jours de Paris). */
export async function lireMouvementsStripe(depuis: string, jusqua: string): Promise<Mouvement[]> {
  const stripe = getStripe();
  const debut = minuitParis(depuis);
  const fin = minuitParis(jusqua);

  /* Paiement → commande : la session Checkout porte order_id dans ses
     métadonnées ; elle a pu être créée jusqu'à 3 jours avant le paiement
     (lien de paiement d'une commande manuelle). */
  const commandeDuPaiement = new Map<string, string>();
  for await (const s of stripe.checkout.sessions.list({ created: { gte: debut - 3 * 86400, lt: fin }, limit: 100 })) {
    const pi = id(s.payment_intent);
    if (pi && s.metadata?.order_id) commandeDuPaiement.set(pi, s.metadata.order_id);
  }

  const bruts: Stripe.BalanceTransaction[] = [];
  for await (const bt of stripe.balanceTransactions.list({ created: { gte: debut, lt: fin }, limit: 100, expand: ['data.source'] })) {
    bruts.push(bt);
  }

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
    const { data: ords } = await supabaseAdmin.from('orders').select('id, order_number, customer_name, customer_email, is_test').in('id', lot);
    for (const o of ords || []) commandes.set(o.id, o);
    const factures = await toutLire<any>(() => supabaseAdmin.from('invoices')
      .select('order_id, number, status, total_ttc, date').in('order_id', lot).neq('status', 'cancelled').order('date').order('number'));
    for (const f of factures) pieces.set(f.order_id, [...(pieces.get(f.order_id) || []), f]);
  }

  return bruts.map(bt => {
    const pi = paiementDe(bt);
    const ordreId = pi ? commandeDuPaiement.get(pi) : undefined;
    const cmd = ordreId ? commandes.get(ordreId) : undefined;
    const liees = ordreId ? pieces.get(ordreId) || [] : [];
    const montant = bt.amount / 100;
    const avoirs = liees.filter(f => f.status === 'avoir');
    const type: TypeMouvement = ['charge', 'payment'].includes(bt.type) ? 'encaissement'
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
      facture: cmd?.is_test ? null : liees.find(f => f.status !== 'avoir')?.number || null,
      /* Remboursement : l'avoir du même montant, sinon le dernier émis. */
      avoir: type === 'remboursement'
        ? (avoirs.find(a => Math.abs(Math.abs(Number(a.total_ttc)) - Math.abs(montant)) < 0.005) || avoirs[avoirs.length - 1])?.number || null
        : null,
      client: cmd?.customer_name || null,
      client_email: cmd?.customer_email || null,
      libelle: bt.description || null,
    };
  });
}

/** Lignes de relevé d'une période — les mêmes règles que la reprise 2026. */
export async function lignesReleve(mouvements: Mouvement[]): Promise<{ lignes: LigneReleve[]; ignores: string[] }> {
  const ignores: string[] = [];
  /* Ventes de caisse payées par carte (Tap to Pay) : elles ne passent pas
     par une session de paiement. On les relie aux factures « Vente au
     marché » du même jour et du même montant, une facture par paiement. */
  const jours = Array.from(new Set(mouvements.filter(m => m.type === 'encaissement' && !m.facture && !m.commande).map(m => m.date)));
  const caisse: { numero: string; date: string; montant: number; prise: boolean }[] = [];
  for (const jour of jours) {
    const { data } = await supabaseAdmin.from('invoices').select('number, date, total_ttc')
      .eq('date', jour).eq('client_name', 'Vente au marché').neq('status', 'cancelled').neq('status', 'avoir').order('number');
    for (const f of data || []) caisse.push({ numero: f.number, date: f.date, montant: Number(f.total_ttc), prise: false });
  }

  const lignes: LigneReleve[] = [];
  const fraisDuJour: Record<string, number> = {};
  for (const m of [...mouvements].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))) {
    if (m.devise !== 'EUR') { ignores.push(`${m.id} en ${m.devise}`); continue; }
    if (m.type === 'encaissement') {
      if (m.facture) {
        lignes.push({ ref: m.id, date: m.date, montant: m.montant, libelle: `${m.facture} ${m.commande || ''} — paiement Stripe`.replace('  ', ' '), partenaire: m.client });
      } else if (!m.commande) {
        const f = caisse.find(c => !c.prise && c.date === m.date && Math.abs(c.montant - m.montant) < 0.005);
        if (f) { f.prise = true; lignes.push({ ref: m.id, date: m.date, montant: m.montant, libelle: `${f.numero} Vente au marché — paiement Stripe (Tap to Pay)`, partenaire: 'Vente au marché' }); }
        else lignes.push({ ref: m.id, date: m.date, montant: m.montant, partenaire: null,
          libelle: m.montant <= 1 ? 'Paiement test Tap to Pay (sans facture)' : 'À vérifier : encaissement Tap to Pay sans vente enregistrée' });
      } else {
        lignes.push({ ref: m.id, date: m.date, montant: m.montant, libelle: `Paiement test ${m.commande} (sans facture)`, partenaire: null });
      }
    } else if (m.type === 'remboursement') {
      lignes.push(m.avoir
        ? { ref: m.id, date: m.date, montant: m.montant, libelle: `${m.avoir} ${m.commande || ''} — remboursement Stripe`.replace('  ', ' '), partenaire: m.client }
        : { ref: m.id, date: m.date, montant: m.montant, libelle: `Paiement test ${m.commande || ''} — remboursement`.replace('  ', ' '), partenaire: null });
    } else if (m.type === 'virement') {
      lignes.push({ ref: m.id, date: m.date, montant: m.montant, libelle: 'Virement Stripe vers la banque', partenaire: null });
    } else if (m.type === 'frais') {
      lignes.push({ ref: m.id, date: m.date, montant: m.montant, libelle: `Frais Stripe — ${m.libelle || m.type_stripe}`, partenaire: null });
    } else {
      ignores.push(`${m.date} ${m.type_stripe} ${m.montant}`);
      continue;
    }
    if (m.frais) fraisDuJour[m.date] = r2((fraisDuJour[m.date] || 0) + m.frais);
  }
  for (const [jour, f] of Object.entries(fraisDuJour)) {
    lignes.push({ ref: `frais:${jour}`, date: jour, montant: -f, libelle: `Frais Stripe du ${jour.split('-').reverse().join('/')}`, partenaire: null });
  }
  return { lignes: lignes.sort((a, b) => a.date.localeCompare(b.date)), ignores };
}

/** Solde Stripe (EUR, disponible + en attente) à une date donnée. */
export async function soldeStripeAu(jour: string): Promise<number> {
  const stripe = getStripe();
  const solde = await stripe.balance.retrieve();
  const eur = (l: { amount: number; currency: string }[]) => l.filter(x => x.currency === 'eur').reduce((s, x) => s + x.amount, 0);
  let maintenant = eur(solde.available) + eur(solde.pending);
  /* On remonte le temps : le solde au jour J = solde actuel moins tout
     ce qui a bougé depuis. */
  for await (const bt of stripe.balanceTransactions.list({ created: { gte: minuitParis(jour) }, limit: 100 })) {
    if (bt.currency === 'eur') maintenant -= bt.net;
  }
  return r2(maintenant / 100);
}
