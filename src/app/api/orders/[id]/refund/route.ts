import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase';
import { avoirEmail } from '@/lib/customer-emails';
import { requireAuth } from '@/lib/auth';
import { getWhiteLabelConfig, sendEmail, baseTemplate } from '@/lib/email-send';
import { nextSequentialNumber } from '@/lib/invoice-utils';
import { normDevise, formatMontant, reglementDeRemboursement, tauxBce, jourParis, type ReglementEur } from '@/lib/devise';
import { logSystemEvent } from '@/lib/system-events';

// round2 local conservé (accepte n'importe quelle entrée) : le chemin EUR reste identique.
const round2 = (n: any) => Math.round((Number(n) || 0) * 100) / 100;
const fmtEur = (n: number) => `${round2(n).toFixed(2)} €`;

/** Ligne de commande créditée lors d'un remboursement partiel */
type RefundItem = { index: number; qty: number };

/**
 * POST /api/orders/[id]/refund
 *
 * Sans body (ou sans `amount`)  → remboursement INTÉGRAL (comportement historique).
 * Avec `amount`                 → remboursement PARTIEL :
 *   {
 *     amount:           number,        // € TTC réellement remboursés au client
 *     items?:           [{ index, qty }],  // lignes créditées (avoir + remise en stock)
 *     shipping_charge?: number,        // frais de port retenus sur le remboursement
 *     reason?:          string,
 *     restock?:         boolean,       // défaut true
 *     notify?:          boolean,       // défaut true — email client
 *     modify_order?:    boolean,       // retire les lignes créditées de la commande
 *                                      // et y ajoute les frais de port retenus
 *   }
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });

  const body: any = await req.json().catch(() => ({}));
  const stripeKey = process.env.STRIPE_SECRET_KEY;

  const { data: order, error: orderErr } = await supabaseAdmin
    .from('orders').select('*').eq('id', params.id).single();

  if (orderErr || !order) return NextResponse.json({ error: 'Commande non trouvée' }, { status: 404 });
  if (order.status === 'refunded') return NextResponse.json({ error: 'Déjà remboursée' }, { status: 400 });

  /* Devise de la commande : en EUR (Swedish Cravings), tout reste comme avant.
     Hors EUR, les montants affichés sont dans la devise de la commande et
     la comptabilité est passée en euros (contre-valeur Stripe, sinon BCE). */
  const devise = normDevise(order.currency);
  const enEuro = devise === 'EUR';
  const fmt = (n: number) => enEuro ? fmtEur(n) : formatMontant(round2(n), devise, 'fr');
  const codeB: string = order.boutique_id || 'sc';

  const orderTotal      = round2(order.total);
  const alreadyRefunded = round2(order.refunded_amount);

  // Reste remboursable : les remboursements déjà répercutés dans `total`
  // (order_modified) ne doivent pas être déduits une seconde fois.
  const history: any[] = Array.isArray(order.refunds) ? order.refunds : [];
  const pendingRefunded = round2(history.length > 0
    ? history.filter(r => !r.order_modified).reduce((s, r) => s + (Number(r.amount) || 0), 0)
    : alreadyRefunded);
  const remaining = round2(orderTotal - pendingRefunded);

  const isPartial = body.amount != null && body.amount !== '';
  const amount    = isPartial ? round2(body.amount) : remaining;

  if (isPartial) {
    if (!(amount > 0)) {
      return NextResponse.json({ error: 'Montant de remboursement invalide' }, { status: 400 });
    }
    if (amount > remaining + 0.005) {
      return NextResponse.json({
        error: `Montant supérieur au reste remboursable (${fmt(remaining)})`,
      }, { status: 400 });
    }
  }

  // Le remboursement solde-t-il la commande ?
  const closesOrder = !isPartial || amount >= remaining - 0.005;

  const orderLines: any[] = (() => {
    try { return typeof order.lines === 'string' ? JSON.parse(order.lines) : (order.lines || []); }
    catch { return []; }
  })();

  // Lignes créditées (partiel) — validées contre les lignes réelles de la commande
  const items: RefundItem[] = Array.isArray(body.items)
    ? body.items
        .map((it: any) => {
          const index = Number(it.index);
          const maxQty = Number(orderLines[index]?.qty) || 1;
          return { index, qty: Math.min(Number(it.qty) || 0, maxQty) };
        })
        .filter((it: RefundItem) => orderLines[it.index] && it.qty > 0)
    : [];

  const shippingKept = round2(body.shipping_charge);
  const reason       = (body.reason || '').toString().trim();
  const doRestock    = body.restock !== false;
  const doNotify     = body.notify  !== false;
  const modifyOrder  = isPartial && body.modify_order === true;

  // Rendu de l email d avoir, prepare a la creation du document et
  // consomme plus bas par la notification client.
  let avoirRendu: { sujet: string; html: string } | null = null;

  // ── Réécriture de la commande ─────────────────────────────────────
  // Les lignes créditées sortent de la commande (elles ne partent pas au client)
  // et les frais de port retenus y entrent : la commande reflète ce qui est
  // réellement expédié et facturé.
  let rewrittenLines: any[] | null = null;
  let newSubtotal = round2(order.subtotal);
  let newShipping = round2(order.shipping);
  if (modifyOrder) {
    rewrittenLines = orderLines
      .map((l: any, i: number) => {
        const it = items.find(x => x.index === i);
        if (!it) return l;
        const remainingQty = (Number(l.qty) || 1) - it.qty;
        return remainingQty > 0 ? { ...l, qty: remainingQty } : null;
      })
      .filter(Boolean) as any[];
    newSubtotal = round2(rewrittenLines.reduce(
      (s, l) => s + (Number(l.price) || 0) * (Number(l.qty) || 1), 0));
    newShipping = round2(newShipping + shippingKept);
  }

  // ── Remboursement Stripe ──────────────────────────────────────────
  let refundId: string | null = null;
  // Gardés hors du try : hors EUR, on relit ensuite la balance transaction du remboursement.
  let refundObj: Stripe.Refund | null = null;
  let stripe: Stripe | null = null;
  if (stripeKey && order.stripe_session_id) {
    try {
      stripe = new Stripe(stripeKey, { apiVersion: '2026-04-22.dahlia' });
      const session = await stripe.checkout.sessions.retrieve(order.stripe_session_id);
      const paymentIntentId = session.payment_intent as string;
      if (paymentIntentId) {
        const refund = await stripe.refunds.create({
          payment_intent: paymentIntentId,
          // Stripe raisonne en centimes ; sans `amount` il rembourse tout
          ...(isPartial ? { amount: Math.round(amount * 100) } : {}),
          metadata: {
            order_number: order.order_number || '',
            type:         isPartial ? 'partiel' : 'total',
            ...(reason ? { motif: reason.slice(0, 400) } : {}),
            ...(shippingKept > 0 ? { frais_port_retenus: shippingKept.toFixed(2) } : {}),
          },
        }, {
          /* Même commande, même état déjà remboursé, même montant : c'est
             le même remboursement. Un nouvel essai après une réponse
             perdue (délai, onglet fermé) récupère celui déjà fait chez
             Stripe au lieu d'en émettre un second. */
          idempotencyKey: `refund-${order.id}-${Math.round(alreadyRefunded * 100)}-${Math.round(amount * 100)}`,
        });
        refundId = refund.id;
        refundObj = refund;
      }
    } catch (e: any) {
      return NextResponse.json({ error: `Erreur Stripe : ${e.message}` }, { status: 500 });
    }
  }

  /* ── Vente hors EUR pas encore en compta (hors EUR uniquement) ─────
     Sans relevé Stripe au webhook, ni facture ni recette n'existent
     encore : la synchro ne les crée que pour une commande payée, jamais
     pour une commande 'refunded'. On les passe donc ICI, depuis la
     commande encore intacte, AVANT l'update ci-dessous (qui réduit le
     total avec order_modified et ajoute l'entrée à refunds) : sinon la
     recette serait nette du remboursement, et la contre-passation le
     retirerait une seconde fois (piège order_modified). L'argent est déjà
     rendu : repli BCE immédiat. Module chargé à la demande : Swedish
     Cravings ne l'importe jamais. */
  if (!enEuro && !order.is_test && !order.exclude_from_stats) {
    try {
      const { assurerContreValeur, comptabiliserVenteHorsEur } = await import('@/lib/vente-hors-eur');
      const cvVente = await assurerContreValeur(order, { stripe, repliBce: 'toujours' });
      if (cvVente.ok) {
        Object.assign(order, cvVente.order);
        const { data: invVente } = await supabaseAdmin
          .from('invoices').select('id').eq('order_id', params.id).limit(1);
        if (!(invVente && invVente.length > 0) && order.customer_email) {
          const { createInvoiceFromOrder } = await import('@/lib/invoice-utils');
          const inv = await createInvoiceFromOrder({ ...order }).catch((e: any) => {
            console.error('[refund] facture de vente hors EUR NON créée', order.order_number, e?.message);
            return null;
          });
          if (inv?.number) {
            await supabaseAdmin.from('orders').update({ invoice_number: inv.number }).eq('id', params.id);
          }
        }
      }
      const rVente = await comptabiliserVenteHorsEur(params.id, { stripe, repliBce: 'toujours' });
      if (rVente.statut === 'reportee' || rVente.statut === 'incoherente') {
        await logSystemEvent({
          source: 'refund', level: 'error',
          message: 'Recette hors EUR non passée avant remboursement — à passer à la main',
          orderNumber: order.order_number,
          context: { statut: rVente.statut },
        });
      }
    } catch (e: any) {
      await logSystemEvent({
        source: 'refund', level: 'error',
        message: 'Recette hors EUR non passée avant remboursement — à passer à la main',
        orderNumber: order.order_number,
        context: { error: e?.message },
      });
    }
  }

  /* ── Contre-valeur EUR du remboursement (hors EUR uniquement) ──────
     L'argent est déjà rendu : le taux est TOUJOURS posé. Priorité au
     relevé Stripe du remboursement, sinon taux de la vente, sinon BCE.
     En EUR, rien de tout cela ne s'exécute (aucun appel Stripe ni BCE). */
  // Jour de Paris (même formule que l'avoir) : date du remboursement hors EUR.
  const todayHorsEur = enEuro ? '' : jourParis();
  let eurRemb: number | null = null;
  let tauxRemb: number | null = null;
  let sourceRemb: 'stripe' | 'taux_vente' | 'bce' | null = null;
  let dateRemb: string = todayHorsEur;
  let reglementRemb: ReglementEur | null = null;
  let contreValeurOk = true;
  if (!enEuro) {
    reglementRemb = refundObj && stripe
      ? await reglementDeRemboursement(stripe, refundObj).catch(() => null)
      : null;
    if (reglementRemb && reglementRemb.taux) {
      eurRemb    = round2(reglementRemb.montant_eur);
      tauxRemb   = reglementRemb.taux;
      sourceRemb = 'stripe';
      dateRemb   = reglementRemb.date;
    } else if (Number(order.fx_rate) > 0) {
      tauxRemb   = Number(order.fx_rate);
      eurRemb    = round2(amount * tauxRemb);
      sourceRemb = 'taux_vente';
      dateRemb   = order.fx_date || todayHorsEur;
    } else {
      const t = await tauxBce(devise, todayHorsEur).catch(() => null);
      if (t) {
        tauxRemb   = t;
        eurRemb    = round2(amount * t);
        sourceRemb = 'bce';
      }
    }
    contreValeurOk = eurRemb != null && tauxRemb != null;
    if (!contreValeurOk) {
      await logSystemEvent({
        source: 'refund', level: 'error',
        message: 'Remboursement hors EUR sans contre-valeur — avoir et contre-passation à passer à la main',
        orderNumber: order.order_number,
        context: { amount, devise },
      });
    }
  }

  // ── Mise à jour commande ──────────────────────────────────────────
  /* ── Ce qui va rentrer en stock — calcul seul, aucune écriture ────
     On ne fait rentrer que ce qui en était SORTI, c'est-à-dire ce qui a
     réellement été expédié. La marchandise d'une commande non partie est
     encore sur l'étagère : la « remettre » inventerait des unités. C'est
     le mécanisme qui a fait apparaître 3 boîtes de SC-0047 sur un
     article en rupture le 19/08/2026. */
  const envoye: Record<string, number> = (order as any).shipped_qty || {};
  const toutParti = ['shipped', 'delivered'].includes(order.status)
    && !Object.keys(envoye).length;      // expédiée avant l'existence de shipped_qty

  /* Déjà rentré lors d'un remboursement précédent : un partiel avec
     remise en stock puis le solde intégral faisaient rentrer deux fois
     les articles du partiel (la ligne restait dans la commande quand
     « retirer de la commande » n'était pas coché). */
  const dejaRentre: Record<string, number> = {};
  for (const r of history) {
    for (const it of (r?.items || [])) {
      if (it?.restocked && it.product_id) dejaRentre[it.product_id] = (dejaRentre[it.product_id] || 0) + (Number(it.qty) || 0);
    }
  }

  /* Cumul par produit AVANT plafonnement : deux lignes d'un même produit
     (remplacement de rupture) plafonnées chacune par le total expédié
     faisaient rentrer ce total deux fois. */
  const demandeRetour: Record<string, number> = {};
  for (const r of (doRestock
    ? (isPartial
        ? items.map(it => ({ product_id: orderLines[it.index]?.product_id, qty: it.qty }))
        : orderLines.map((l: any) => ({ product_id: l.product_id, qty: Number(l.qty) || 1 })))
    : [])) {
    if (r.product_id) demandeRetour[r.product_id] = (demandeRetour[r.product_id] || 0) + (Number(r.qty) || 0);
  }
  const planRetour = Object.entries(demandeRetour).map(([product_id, qty]) => ({
    product_id: product_id as string | null,
    // Plafond : ce qui est effectivement parti pour ce produit, moins ce qui est déjà rentré.
    qty: Math.min(
      qty,
      Math.max(0, (toutParti ? qty : (Number(envoye[product_id]) || 0)) - (dejaRentre[product_id] || 0)),
    ),
  })).filter((r: any) => r.product_id && r.qty > 0);

  const rentre = new Set(planRetour.map((r: any) => r.product_id));

  const newRefundedTotal = round2(alreadyRefunded + amount);
  const historyEntry = {
    date:             new Date().toISOString(),
    amount,
    shipping_kept:    shippingKept,
    reason:           reason || null,
    stripe_refund_id: refundId,
    // true → lignes/port/total de la commande déjà corrigés, ne pas re-déduire côté stats
    order_modified:   modifyOrder,
    items:            items.map(it => ({
      product_id: orderLines[it.index]?.product_id || null,
      name:       orderLines[it.index]?.name || orderLines[it.index]?.desc || orderLines[it.index]?.name_fr || 'Article',
      qty:        it.qty,
      price:      round2(orderLines[it.index]?.price),
      // Vrai seulement si la marchandise était partie : sinon elle n'a
      // jamais quitté le rayon et il n'y a rien à y remettre.
      restocked:  rentre.has(orderLines[it.index]?.product_id),
    })),
    // Hors EUR : contre-valeur du remboursement (net EUR de la commande = total_eur − Σ amount_eur)
    ...(!enEuro ? {
      currency:          devise,
      amount_eur:        eurRemb,
      fx_rate:           tauxRemb,
      fx_source:         sourceRemb,
      stripe_balance_tx: reglementRemb?.balance_tx || null,
    } : {}),
  };
  const prevHistory = history;

  // Réécriture éventuelle du contenu de la commande
  const orderRewrite = modifyOrder ? {
    lines:    rewrittenLines,
    subtotal: newSubtotal,
    shipping: newShipping,
    total:    round2(orderTotal - amount),   // ce que le client garde effectivement payé
  } : {};

  let migrationMissing = false;
  const { error: updErr } = await supabaseAdmin.from('orders').update({
    ...orderRewrite,
    ...(closesOrder ? { status: 'refunded' } : {}),
    refunded_amount: newRefundedTotal,
    refunded_at:     new Date().toISOString(),
    refunds:         [...prevHistory, historyEntry],
    updated_at:      new Date().toISOString(),
  }).eq('id', params.id);

  if (updErr) {
    // Migration 028 pas encore appliquée → on ne bloque pas, l'argent est déjà parti
    migrationMissing = true;
    console.error('[refund] colonnes partielles absentes (migration 028 ?) :', updErr.message);
    await supabaseAdmin.from('orders').update({
      ...orderRewrite,
      ...(closesOrder ? { status: 'refunded' } : {}),
      updated_at: new Date().toISOString(),
    }).eq('id', params.id);
  }

  /* ── Retour en stock ──────────────────────────────────────────────
     On ne remet en stock que ce qui en était SORTI, c'est-à-dire ce qui
     a réellement été expédié. La marchandise d'une commande non partie
     est encore sur l'étagère : la « remettre » inventerait des unités.
     C'est exactement le mécanisme qui a fait apparaître 3 boîtes de
     SC-0047 sur un article en rupture le 19/08/2026.

     Et le retour passe par adjustStock : un retour marchandise doit
     laisser une trace au journal comme une vente ou une réception. */
  /* Le retour passe par adjustStock : une marchandise qui revient doit
     laisser une trace au journal, comme une vente ou une réception. */
  if (planRetour.length) {
    const { adjustStock } = await import('@/lib/stock');
    /* Une box rendue fait rentrer ses sachets, pas la box (migration 054). */
    const { chargerLots, developper } = await import('@/lib/lots');
    const lotsRetour = await chargerLots();
    for (const r of developper(planRetour as Array<{ product_id: string; qty: number }>, lotsRetour)) {
      try {
        await adjustStock(r.product_id as string, r.qty, {
          reason: 'order_restock',
          reference: order.order_number,
          // Rattaché à la commande : /restock voit ce retour et ne le refait pas.
          order_id: order.id,
          note: `Retour sur remboursement — commande ${order.order_number}`,
        });
      } catch { /* non bloquant : le remboursement prime sur le stock */ }
    }
  }

  // ── Avoir + contre-passation comptable ───────────────────────────
  let avoirNumber: string | null = null;
  try {
    /* Jour et année à PARIS : le serveur tourne en UTC, et un avoir émis
       le 1er janvier entre minuit et 1 h (2 h l'été) tombait la veille —
       daté de l'année close et numéroté dans sa série AV. */
    // Hors EUR : le même jour que celui retenu pour la contre-valeur.
    const today = enEuro ? new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' }) : todayHorsEur;
    const year  = Number(today.slice(0, 4));

    /* Récupérer la facture originale. Une commande peut en porter une
       annulée (passée en test puis rétablie) : maybeSingle() échouait
       alors sur deux lignes, et l'avoir partait sans facture d'origine. */
    const { data: originalInv } = await supabaseAdmin
      .from('invoices').select('*').eq('order_id', params.id)
      .neq('status', 'avoir').neq('status', 'cancelled')
      .order('created_at', { ascending: true }).limit(1).maybeSingle();

    /* Pas de facture émise → pas d'avoir. Partiel : la facture sera
       générée plus tard depuis la commande déjà corrigée. Intégral : la
       commande passe « remboursée », aucune facture ne viendra — un
       avoir sans facture d'origine sortait sans vendeur ni mention
       légale. La recette et sa contre-passation suffisent. */
    const skipAvoir = !originalInv;
    /* Hors EUR sans contre-valeur : un avoir scellé sans son EUR serait faux
       (et refusé par invoices_contre_valeur_chk). Déjà journalisé plus haut :
       il sera passé à la main. Toujours faux en EUR. */
    const avoirHorsEurImpossible = !enEuro && !contreValeurOk;

    // Numéro d'avoir séquentiel (même logique fiable que les factures)
    if (!skipAvoir && !avoirHorsEurImpossible) avoirNumber = await nextSequentialNumber(`AV-${year}-`);

    // Lignes de l'avoir
    let avoirLines: any[];
    if (!isPartial) {
      try {
        avoirLines = originalInv?.lines
          ? (typeof originalInv.lines === 'string' ? JSON.parse(originalInv.lines) : originalInv.lines)
          : [];
      } catch { avoirLines = []; }
    } else {
      avoirLines = items.map(it => {
        const l = orderLines[it.index] || {};
        return {
          desc:  l.name_fr || l.name || l.desc || l.label || 'Article',
          qty:   it.qty,
          price: round2(l.price),
          tva:   0,
        };
      });
      // Frais de port retenus : ils viennent en déduction de l'avoir
      if (shippingKept > 0) {
        avoirLines.push({ desc: 'Frais de livraison facturés', qty: 1, price: -shippingKept, tva: 0 });
      }
    }
    if (avoirLines.length === 0) {
      avoirLines = [{ desc: reason || (isPartial ? 'Remboursement partiel' : 'Remboursement'), qty: 1, price: amount, tva: 0 }];
    }
    /* Cohérence document : le total de l'avoir doit valoir le montant
       réellement remboursé. Vaut aussi pour l'avoir INTÉGRAL après des
       partiels : il reprenait toutes les lignes de la facture pour un
       total réduit du déjà-remboursé — lignes ≠ total. */
    const linesSum = round2(avoirLines.reduce((s, l) => s + (Number(l.qty) || 1) * (Number(l.price) || 0), 0));
    if (Math.abs(linesSum - amount) > 0.005) {
      avoirLines.push({
        desc: !isPartial && pendingRefunded > 0 ? 'Déjà remboursé par avoir(s) précédent(s)' : 'Ajustement commercial',
        qty: 1, price: round2(amount - linesSum), tva: 0,
      });
    }

    // Créer l'avoir (montants négatifs)
    const avoirPayload = {
      number:         avoirNumber,
      date:           today,
      status:         'avoir',
      client_name:    originalInv?.client_name    || order.customer_name  || '',
      client_address: originalInv?.client_address || '',
      client_email:   originalInv?.client_email   || order.customer_email || '',
      lines:          typeof avoirLines === 'string' ? avoirLines : JSON.stringify(avoirLines),
      total_ht:       -amount,
      total_tva:      0,
      total_ttc:      -amount,
      note:           `${isPartial ? 'Avoir partiel' : 'Avoir'} sur ${originalInv?.number || order.order_number}${reason ? ` — ${reason}` : ''}`,
      order_id:       order.id,
      legal_mention:  originalInv?.legal_mention  || '',
      seller_name:    originalInv?.seller_name    || '',
      seller_siret:   originalInv?.seller_siret   || '',
      seller_address: originalInv?.seller_address || '',
      seller_email:   originalInv?.seller_email   || '',
      seller_phone:   originalInv?.seller_phone   || '',
      // Boutique autre que Swedish Cravings : l'avoir lui est rattaché.
      ...(codeB !== 'sc' ? { boutique_id: codeB } : {}),
      // Hors EUR : devise et contre-valeur EUR (signée comme total_ttc), scellées dans l'empreinte.
      ...(!enEuro ? {
        currency:      devise,
        total_ttc_eur: eurRemb == null ? null : -eurRemb,
        fx_rate_eur:   tauxRemb,
        fx_date:       dateRemb,
        fx_source:     sourceRemb,
        buyer_country: originalInv?.buyer_country || null,
      } : {}),
    };

    if (!skipAvoir && !avoirHorsEurImpossible) {
      const { data: avoir, error: avoirErr } = await supabaseAdmin
        .from('invoices').insert(avoirPayload).select().single();
      /* L'erreur était avalée : un avoir manquant ne se voyait nulle part.
         Journal seulement, le déroulé est inchangé. */
      if (avoirErr) {
        console.error('[refund] avoir NON créé', order.order_number, avoirErr.message);
        await logSystemEvent({
          source: 'refund', level: 'error', message: 'Avoir NON créé',
          orderNumber: order.order_number,
          context: { error: avoirErr.message },
        });
      }
      if (avoir?.id) {
        const { scellerFacture } = await import('@/lib/facture-integrite');
        await scellerFacture(avoir.id).catch(() => {});
      }
      if (avoir) avoirRendu = await avoirEmail(avoir, originalInv?.number || '', avoirLines);

    }

    // Marquer la facture originale comme remboursée (seulement si soldée)
    if (originalInv && closesOrder) {
      await supabaseAdmin.from('invoices').update({ status: 'refunded' }).eq('id', originalInv.id);
    }

    // Contre-passation de la recette
    const { data: incomeEntry } = await supabaseAdmin
      .from('accounting_entries').select('*')
      .eq('reference_type', 'order').eq('reference_id', params.id).eq('type', 'income')
      .maybeSingle();
    /* Référence de la contre-passation : la commande pour le premier
       remboursement, « commande#n » pour les suivants. L'index unique
       (une écriture par référence, type et catégorie) refusait le 2e
       remboursement partiel : la recette n'était pas diminuée. */
    const { count: dejaContrePasses } = await supabaseAdmin.from('accounting_entries')
      .select('id', { count: 'exact', head: true })
      .eq('reference_type', 'refund').eq('type', 'income')
      .or(`reference_id.eq.${params.id},reference_id.like.${params.id}#*`);
    const refRemb = dejaContrePasses ? `${params.id}#${dejaContrePasses + 1}` : params.id;
    if (!enEuro) {
      /* Hors EUR : la contre-passation est en EUROS (contre-valeur du
         remboursement). Sans contre-valeur, rien : déjà journalisé. */
      if (contreValeurOk) {
        /* La recette a été passée AVANT l'update de la commande (plus
           haut) : la passer ici, sur la commande déjà réduite, la
           déduirait deux fois. Absente → écriture à la main. */
        if (incomeEntry) {
          const { error: contreErr } = await supabaseAdmin.from('accounting_entries').insert({
            date:                today,
            type:                'income',
            category:            incomeEntry.category,
            description:         `${isPartial ? 'Remboursement partiel' : 'Remboursement'} — ${order.order_number}${reason ? ` (${reason})` : ''}`,
            amount:              -(eurRemb as number),
            currency:            devise,
            amount_currency:     -round2(amount),
            fx_rate:             tauxRemb,
            fx_source:           sourceRemb,
            stripe_balance_tx:   reglementRemb?.balance_tx || null,
            destination_country: incomeEntry.destination_country || null,
            reference_type:      'refund',
            reference_id:        refRemb,
            reference_number:    order.order_number,
            ...(codeB !== 'sc' ? { boutique_id: codeB } : {}),
          });
          if (contreErr) {
            console.error('[refund] contre-passation NON enregistrée (index uniq_accounting_entry_ref ?)', order.order_number, contreErr.message);
            await logSystemEvent({
              source: 'refund', level: 'error',
              message: 'Contre-passation hors EUR NON enregistrée',
              orderNumber: order.order_number,
              context: { error: contreErr.message, amount, devise, eur: eurRemb },
            });
          }
        } else if (!order.is_test && !order.exclude_from_stats) {
          await logSystemEvent({
            source: 'refund', level: 'error',
            message: 'Remboursement hors EUR sans recette à contre-passer — écriture à passer à la main',
            orderNumber: order.order_number,
            context: { amount, devise, eur: eurRemb },
          });
        }
      }
    } else if (incomeEntry) {
      const { error: contreErr } = await supabaseAdmin.from('accounting_entries').insert({
        date:             today,
        type:             'income',
        category:         incomeEntry.category,
        description:      `${isPartial ? 'Remboursement partiel' : 'Remboursement'} — ${order.order_number}${reason ? ` (${reason})` : ''}`,
        amount:           -amount,
        reference_type:   'refund',
        reference_id:     refRemb,
        reference_number: order.order_number,
      });
      if (contreErr) {
        console.error('[refund] contre-passation NON enregistrée', order.order_number, contreErr.message);
        await logSystemEvent({
          source: 'refund', level: 'error', message: 'Contre-passation NON enregistrée — le CA reste trop haut',
          orderNumber: order.order_number, context: { error: contreErr.message, amount },
        });
      }
    }

    /* Pas de contre-passation des frais Stripe : Stripe ne rend pas ses
       frais sur un remboursement, même intégral. L'ancienne écriture
       « Remboursement frais Stripe » inventait un produit qui n'existait pas. */
  } catch (e) {
    console.error('[refund] avoir/accounting error:', e);
  }

  // ── Email client ──────────────────────────────────────────────────
  if (doNotify && order.customer_email) {
    try {
      const cfg = await getWhiteLabelConfig();
      const siteName  = cfg.site_name || '';
      const fromEmail = cfg.smtp_from || process.env.SMTP_FROM || process.env.RESEND_FROM || '';

      const detailHtml = isPartial
        ? [
            ...items.map(it => {
              const l = orderLines[it.index] || {};
              const label = l.name_fr || l.name || l.desc || 'Article';
              return `<div class="line"><span>${label} × ${it.qty}</span><span>${fmt((l.price || 0) * it.qty)}</span></div>`;
            }),
            shippingKept > 0
              ? `<div class="line"><span>Frais de livraison</span><span>−${fmt(shippingKept)}</span></div>`
              : '',
            `<hr class="divider">`,
            `<div class="line total"><span>Montant remboursé</span><span>${fmt(amount)}</span></div>`,
          ].join('')
        : `<div class="line total"><span>Total TTC</span><span>${fmt(amount)}</span></div>`;

      const content = isPartial
        ? `
      <h1 class="title">Remboursement partiel</h1>
      <p class="text">Bonjour ${order.customer_name},</p>
      <p class="text">Suite à la modification de votre commande <strong>${order.order_number}</strong>, un remboursement partiel de <strong>${fmt(amount)}</strong> a été initié.</p>
      ${reason ? `<p class="text">${reason}</p>` : ''}
      <div class="box">
        <div class="box-title">💶 Détail du remboursement</div>
        ${detailHtml}
      </div>
      <p class="text">Le remboursement apparaîtra sur votre compte bancaire sous <strong>5 à 10 jours ouvrés</strong>, selon votre banque.</p>
      ${cfg.email ? `<p class="text" style="font-size:13px">Des questions ? <a href="mailto:${cfg.email}" style="color:#3E4550">${cfg.email}</a></p>` : ''}
      <p class="text">Merci de votre confiance.</p>`
        : `
      <h1 class="title">Remboursement confirmé</h1>
      <p class="text">Bonjour ${order.customer_name},</p>
      <p class="text">Votre commande <strong>${order.order_number}</strong> a été annulée et le remboursement intégral a été initié.</p>
      <div class="box">
        <div class="box-title">💶 Montant remboursé</div>
        ${detailHtml}
      </div>
      <p class="text">Le remboursement apparaîtra sur votre compte bancaire sous <strong>5 à 10 jours ouvrés</strong>, selon votre banque.</p>
      ${cfg.email ? `<p class="text" style="font-size:13px">Des questions ? <a href="mailto:${cfg.email}" style="color:#3E4550">${cfg.email}</a></p>` : ''}
      <p class="text">Merci de votre confiance.</p>`;

      await sendEmail({
        from:    fromEmail,
        to:      order.customer_email,
        // Gabarit du handoff. `content` reste construit au-dessus : il sert
        // de repli si l'avoir n'a pas pu etre cree (skipAvoir).
        subject: avoirRendu ? avoirRendu.sujet
          : `${isPartial ? 'Remboursement partiel' : 'Remboursement'} ${order.order_number}${siteName ? ` — ${siteName}` : ''}`,
        html:    avoirRendu ? avoirRendu.html
          : baseTemplate(content, `Remboursement ${order.order_number}`, cfg),
      }, cfg);
    } catch (e) {
      console.error('[refund] email error:', e);
    }
  }

  return NextResponse.json({
    success:         true,
    refund_id:       refundId,
    amount,
    partial:         isPartial && !closesOrder,
    refunded_amount: newRefundedTotal,
    remaining:       round2(orderTotal - newRefundedTotal),
    status:          closesOrder ? 'refunded' : order.status,
    avoir_number:    avoirNumber,
    ...(migrationMissing ? { warning: 'Colonnes de remboursement partiel absentes — applique la migration 028_orders_partial_refund.sql' } : {}),
  });
}
