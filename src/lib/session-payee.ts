import Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase';
import { getWlConfig } from '@/lib/mailer';
import { confirmationCommande } from '@/lib/customer-emails';
import { sendEmail } from '@/lib/email-send';
import { secretServeur } from '@/lib/secret-interne';
import { champsReglementCommande, normDevise, formatMontant, reglementDeSessionAvecRelance, type ReglementEur } from '@/lib/devise';
import { assurerContreValeur, comptabiliserVenteHorsEur, extraireContreValeur } from '@/lib/vente-hors-eur';
import { logSystemEvent } from '@/lib/system-events';
import { codeBoutique } from '@/lib/boutique';
import { montantsSessionPayee } from '@/lib/conversion/preuve-devis';
import { publierPaiement, type SuiviPaiement } from '@/lib/conversion/paiement-durable';
import { cleVueCommande, lienRecuCommande } from '@/lib/conversion/vue-commande';
import { urlVitrine } from '@/lib/urls-instance';
import { collecteurCourrielRecetteConfigure, deposerCourrielRecette } from '@/lib/conversion/prestataires-recette';
import type { SendOpts } from '@/lib/email-send';

/* ═══════════════════════════════════════════════════════════════
   SESSION STRIPE PAYÉE — tout ce qui suit un paiement

   Prise du statut « paid » (garde d'idempotence), usage du code promo,
   panier relancé marqué récupéré, brouillons doublons annulés, facture,
   écritures comptables, fidélité, emails client et marchand, étiquette
   relais, email de facture.

   Sorti tel quel du webhook (/api/webhook/stripe) pour que le rattrapage
   (/api/admin/reconcile-orders) passe par le MÊME chemin : il passait la
   commande en « payée » de son côté, sans facture, sans compta, sans
   email, sans usage du code promo ni fidélité.
   ═══════════════════════════════════════════════════════════════ */

/* Usage d'un code promo, compté au paiement (et plus à l'ouverture de la
   session Stripe, où chaque panier abandonné consommait un usage).
   Appelé derrière la prise du statut « paid » : une seule fois par
   commande, même si Stripe rejoue l'événement. Le compteur est relu et
   réécrit sous condition, pour qu'un paiement simultané avec le même
   code ne fasse pas perdre un usage. */
async function compterUsagePromo(promoId: string, email: string) {
  let unUsageParClient = false;
  for (let essai = 0; essai < 3; essai++) {
    const { data: p } = await supabaseAdmin
      .from('promo_codes').select('used_count, single_use_per_customer').eq('id', promoId).maybeSingle();
    if (!p) return;
    unUsageParClient = !!p.single_use_per_customer;
    const avant = p.used_count;
    let maj = supabaseAdmin.from('promo_codes').update({ used_count: (Number(avant) || 0) + 1 }).eq('id', promoId);
    maj = avant == null ? maj.is('used_count', null) : maj.eq('used_count', avant);
    const { data: fait, error } = await maj.select('id');
    if (error) throw error;
    if (fait?.length) break;
  }
  const e = String(email || '').trim().toLowerCase();
  if (unUsageParClient && e) {
    const { error } = await supabaseAdmin.from('promo_code_usages').upsert(
      { promo_code_id: promoId, customer_email: e },
      { onConflict: 'promo_code_id,customer_email', ignoreDuplicates: true },
    );
    if (error) throw error;
  }
}

/* Jour de l'écriture à PARIS : le serveur tourne en UTC, et un paiement
   du 1er janvier entre minuit et 1 h (2 h l'été) était comptabilisé la
   veille, dans l'exercice clos. */
const jourParis = (date = new Date()) => date.toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

export async function traiterSessionPayee(
  session: any,
  { stripe, isTestEvent, eventId, suivi }: { stripe: Stripe; isTestEvent: boolean; eventId?: string; suivi?: SuiviPaiement },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const etape = <T>(nom: string, action: () => Promise<T>, options?: { externe?: boolean; resultat?: boolean }) =>
    suivi ? suivi.etape(nom, action, options) : action();

  const fmtAddr = (a?: { line1?: string; line2?: string; postal_code?: string; city?: string; country?: string } | null) =>
    a ? [a.line1, a.line2, `${a.postal_code || ''} ${a.city || ''}`.trim(), a.country].filter(Boolean).join(', ') : '';

  /* Depuis l'API 2025-03-31, l'adresse de livraison est sous
     collected_information ; l'ancien champ est gardé en repli. */
  const shipping        = (session.collected_information?.shipping_details || session.shipping_details) as { name?: string; address?: { line1?: string; line2?: string; postal_code?: string; city?: string; country?: string } } | null;
  const shippingAddress = fmtAddr(shipping?.address);
  const billingAddress  = fmtAddr(session.customer_details?.address);

  const customerName  = shipping?.name || session.customer_details?.name || '';
  const customerEmail = session.customer_details?.email || '';
  const customerPhone = session.customer_details?.phone || '';

  const orderId = session.metadata?.order_id;

  const { data: existing, error: existingError } = orderId
    ? await supabaseAdmin.from('orders').select('*').eq('id', orderId).maybeSingle()
    : { data: null as any, error: null };
  if (existingError || (session.metadata?.conversion_attempt_id && !existing)) {
    return { status: 500, body: { error: 'order unavailable' } };
  }

  /* Devise de la commande (celle de sa boutique, posée au checkout).
     En EUR (Swedish Cravings), rien de ce qui suit ne change : les
     branches hors EUR ne s'ouvrent que si devise ≠ EUR. Une session dans
     une autre devise que la commande est une anomalie (Adaptive Pricing
     coupé hors EUR) : jamais de contre-valeur, de facture ni d'écriture
     calculées dessus. */
  const devise              = normDevise(existing?.currency);
  const enEuro              = devise === 'EUR';
  const deviseSession       = session.currency ? normDevise(session.currency) : devise;
  const devisesIncoherentes = deviseSession !== devise;
  const { subtotal, total, shipping: shippingCost, discount: remiseStripe } = montantsSessionPayee(session, deviseSession);

  if (orderId && existing) {
    // Commande draft créée au checkout → mettre à jour
    const orderLines = existing?.lines
      ? (typeof existing.lines === 'string' ? JSON.parse(existing.lines) : existing.lines)
      : [];

    // Adresse effective : livraison Stripe → point relais → facturation.
    // Garantit une adresse sur la commande/facture/email même en relais/retrait.
    const relayAddress = existing?.relay_point_address
      ? ['Point relais', existing.relay_point_name, '—', existing.relay_point_address].filter(Boolean).join(' ')
      : '';
    const effectiveAddress = shippingAddress || relayAddress || billingAddress;
    const tracked = Boolean(existing.conversion_attempt_id);
    const recette = isTestEvent && process.env.CONVERSION_RECIPE_MODE === '1';
    const payeLe = new Date(suivi?.job.paid_at || Date.now());
    if (tracked && !suivi) {
      if (session.metadata?.conversion_attempt_id !== existing.conversion_attempt_id ||
          (session.payment_status !== 'paid' && !(session.payment_status === 'no_payment_required' && session.amount_total === 0))) {
        return { status: 409, body: { error: 'tracked payment mismatch' } };
      }
      const accepte = await publierPaiement({
        order: orderId, attempt: existing.conversion_attempt_id, session: session.id, isTest: isTestEvent,
      }, {
        subtotal, total, shipping: shippingCost, discount: remiseStripe,
        name: customerName, email: customerEmail, phone: customerPhone, address: effectiveAddress,
      }, session.metadata?.promo_code_id || null);
      return accepte
        ? { status: 200, body: { received: true, payment_work: 'queued' } }
        : { status: 409, body: { error: 'tracked payment not reconciled' } };
    }
    if (suivi && (!tracked || existing.stripe_session_id !== session.id || suivi.job.order_id !== orderId)) {
      return { status: 409, body: { error: 'payment work mismatch' } };
    }
    if (suivi && session.metadata?.conversion_pilot) {
      await etape('quota_pilote', async () => {
        const { data: a, error } = await supabaseAdmin.from('conversion_checkout_attempts').select('cart_id')
          .eq('id', existing.conversion_attempt_id).eq('is_test', true).maybeSingle();
        if (error || !a?.cart_id) throw new Error('Panier du pilote introuvable');
        const { verifierReservationCheckoutRecette } = await import('@/lib/conversion/checkout-offres-recette');
        const droit = await verifierReservationCheckoutRecette({
          phase: 'consommer', isTest: isTestEvent, boutique: existing.boutique_id, devise,
          quoteId: session.metadata.conversion_pilot_quote, version: session.metadata.conversion_pilot_version,
          reservationId: session.metadata.conversion_pilot, cartId: a.cart_id,
          tentativeId: existing.conversion_attempt_id, commandeId: orderId,
        });
        if (!droit.ok || droit.etat !== 'consumed') throw new Error('Quota du pilote non rapproché');
      });
    }

    // 1) Mise à jour ESSENTIELLE — uniquement des colonnes garanties + statut payé.
    //    Ne doit jamais échouer : c'est ce qui rend la commande visible/payée.
    /* C'est aussi la PRISE qui rend le webhook idempotent : seule une
       commande pas encore payée passe en « paid ». Stripe renvoie un
       événement s'il n'a pas eu de 200 à temps — sans cette garde, le
       client recevait deux confirmations et l'étiquette transporteur
       était créée deux fois. « cancelled » est inclus : un brouillon
       annulé comme doublon peut quand même être celui qui a été payé. */
    /* Remise réellement appliquée par Stripe. Celle du brouillon était
       calculée ici, Stripe recalcule la sienne (pourcentage arrondi
       ligne à ligne) : un centime d'écart suffisait pour que
       « sous-total − remise + port » ne retombe plus sur le total. */
    if (!suivi) {
      const { data: claimed, error: coreErr } = await supabaseAdmin.from('orders').update({
        customer_name:     customerName,
        customer_email:    customerEmail,
        subtotal,
        shipping:          shippingCost,
        total,
        ...(remiseStripe !== null ? { discount: remiseStripe } : {}),
        status:            'paid',
        stripe_session_id: session.id,
        updated_at:        new Date().toISOString(),
      }).eq('id', orderId).in('status', ['pending', 'abandoned', 'cancelled']).select('id');
      if (coreErr) {
        console.error('[webhook] MAJ commande (essentiel) échouée:', coreErr.message);
        return { status: 500, body: { error: 'order update failed' } };
      }
      if (!claimed?.length) {
        console.log('[webhook] commande déjà traitée, événement ignoré', orderId, eventId);
        return { status: 200, body: { received: true, duplicate: true } };
      }
    }

    /* Anomalie journalisée sans bloquer le « payé » : l'argent est
       encaissé, la suite (contre-valeur, facture, compta) se traite à la
       main. Pour une commande EUR, c'est le seul effet. */
    if (devisesIncoherentes) {
      console.error('[webhook] devise de la session différente de la commande', { devise, deviseSession, orderId });
      await logSystemEvent({
        source:      'stripe-webhook',
        level:       'error',
        message:     'Devise de la session différente de la commande',
        orderNumber: existing?.order_number,
        context:     { devise, deviseSession },
      });
    }

    // 2) Champs OPTIONNELS (téléphone, adresse) — séparés et non bloquants :
    //    une colonne manquante ou un type jsonb ne doit pas empêcher le "payé".
    const optional: Record<string, unknown> = {};
    if (customerPhone)   optional.customer_phone = customerPhone;
    if (effectiveAddress) optional.shipping_address = effectiveAddress;
    if (!suivi && Object.keys(optional).length) {
      const { error: optErr } = await supabaseAdmin.from('orders').update(optional).eq('id', orderId);
      if (optErr) console.error('[webhook] MAJ commande (optionnel, non bloquant):', optErr.message);
    }

    /* Code promo : usage compté maintenant que la commande est payée.
       Seules les sessions qui portent promo_code_id sont concernées —
       celles ouvertes avant ce changement ont déjà été comptées. */
    const promoId = session.metadata?.promo_code_id;
    if (promoId && !suivi) {
      try { await compterUsagePromo(promoId, customerEmail || existing?.customer_email || ''); }
      catch (e) { console.error('[webhook] usage du code promo non enregistré (non bloquant):', e); }
    }

    /* Case « nouveautés » cochée au panier : inscription à la newsletter,
       maintenant que la commande est payée. Non bloquant. */
    if (session.metadata?.newsletter === '1' && (customerEmail || existing?.customer_email) && !(suivi && isTestEvent)) {
      try {
        await etape('newsletter', async () => {
          const { inscrireNewsletter } = await import('@/lib/newsletter-inscrire');
          const r = await inscrireNewsletter(customerEmail || existing.customer_email, {
            lang: session.metadata?.lang, nom: customerName,
            ...(session.metadata?.boutique ? { boutique: codeBoutique(session.metadata.boutique) } : {}),
          });
          if (!r.ok) throw new Error('Inscription newsletter indisponible');
        });
      } catch (e) { console.error('[webhook] inscription newsletter (non bloquant):', e); }
    }

    /* Relance des paniers : si ce client avait été relancé, son panier
       abandonné est marqué « récupéré » — AVANT l'annulation des
       brouillons ci-dessous, qui les sortirait du périmètre. */
    if (customerEmail && !suivi) {
      try {
        const { marquerRecupere } = await import('@/lib/relance-panier');
        await marquerRecupere(customerEmail, orderId);
      } catch (e) { console.error('[webhook] marquage panier récupéré (non bloquant):', e); }
    }

    // Annuler les brouillons en attente du même client (doublons de checkout)
    if (customerEmail && !suivi) {
      await supabaseAdmin.from('orders')
        .update({ status: 'cancelled', updated_at: new Date().toISOString() })
        .eq('customer_email', customerEmail)
        .eq('status', 'pending')
        .is('conversion_attempt_id', null)
        .neq('id', orderId);
    }

    /* PLUS DE DEDUCTION ICI — c'est deliberé.
       `products.stock` designe desormais ce qui est physiquement en
       rayon. Une commande payee RESERVE sa marchandise (calcul dans
       @/lib/reserve) mais ne la fait pas disparaitre : elle est encore
       la, elle attend d'etre emballee. Le stock ne bouge qu'a
       l'expedition, quand le carton part.
       Deduire au paiement obligeait a compter de tete a chaque
       inventaire, et faisait apparaitre a zero des produits encore
       presents. */

    /* Contre-valeur EUR (hors EUR uniquement) : montant réellement
       crédité par Stripe (balance_transaction). Relevée aussi pour les
       paiements test, pour qu'elle soit vérifiable sur la commande. Sans
       relevé Stripe, pas de repli BCE ici : facture et recette seraient
       à un autre EUR que le livre. La synchro les passera ensuite. */
    let reglement: ReglementEur | null = null;
    let champsEur: Record<string, unknown> = {};
    if (suivi && enEuro && !devisesIncoherentes && total > 0) {
      champsEur = (await etape('reglement', async () => {
        const reglementReel = await reglementDeSessionAvecRelance(stripe, session);
        if (!reglementReel) throw new Error('Solde Stripe en attente');
        const champs = champsReglementCommande(reglementReel);
        const { error } = await supabaseAdmin.from('orders').update(champs).eq('id', orderId);
        if (error) throw new Error('Règlement Stripe non enregistré');
        return champs;
      }, { resultat: true })) ?? {};
    }
    if (!enEuro && !devisesIncoherentes) {
      reglement = await reglementDeSessionAvecRelance(stripe, session).catch((e) => {
        console.error('[webhook] balance transaction', e?.message);
        return null;
      });
      if (reglement) {
        const cv = await assurerContreValeur({ ...existing, total, stripe_session_id: session.id }, { stripe, reglement, repliBce: 'jamais' });
        /* stripe_session_id : le brouillon lu plus haut ne le porte pas
           encore (seul l'update de ce webhook l'écrit). La facture doit le
           voir pour ne jamais retomber sur le taux BCE. */
        if (cv.ok) champsEur = { ...extraireContreValeur(cv.order), stripe_session_id: session.id };
        else console.error('[webhook] contre-valeur EUR non posée — facture reportée à la synchro', cv.raison);
      } else {
        await logSystemEvent({
          source:      'stripe-webhook',
          level:       'warn',
          message:     'Contre-valeur EUR indisponible — facture et compta reportées à /api/accounting/sync',
          orderNumber: existing?.order_number,
        });
      }
      if (suivi && !reglement) suivi.signaler('reglement');
    }

    // Facture + compta : skip pour les commandes test
    if ((isTestEvent || existing?.is_test) && !(suivi && recette)) { /* skip */ } else
    // Facture automatique via invoice-utils (format correct)
    try {
      /* Hors EUR sans contre-valeur posée (relevé Stripe absent, écriture
         en échec ou devises incohérentes) : pas de facture ici, la synchro
         la crée avec la contre-valeur. */
      await etape('facturation', async () => {
      if (suivi && (devisesIncoherentes || (!enEuro && !champsEur.fx_rate))) throw new Error('Contre-valeur indisponible');
      if (enEuro || (reglement && champsEur.fx_rate != null)) {
        const { data: existingInv, error: existingInvoiceError } = await supabaseAdmin
          .from('invoices').select('id, status, number').eq('order_id', orderId).neq('status', 'avoir')
          .order('created_at', { ascending: true }).limit(1).maybeSingle();
        if (suivi && existingInvoiceError) throw new Error('Lecture facture indisponible');

        /* Commande manuelle : sa facture est née « brouillon » à la
           création. Le lien de paiement réglé la solde ; elle restait
           sinon due à jamais (Factur-X avec un reste à payer). */
        if (existingInv?.status === 'draft') {
          const { error } = await supabaseAdmin.from('invoices')
            .update({ status: 'paid', paid_at: payeLe.toISOString(), payment_method: 'stripe' })
            .eq('id', existingInv.id);
          if (suivi && error) throw new Error('Mise à jour facture indisponible');
        }

        if (!existingInv) {
          const { createInvoiceFromOrder } = await import('@/lib/invoice-utils');
          const invoice = await createInvoiceFromOrder({
            ...existing,
            customer_name:    customerName,
            customer_email:   customerEmail,
            shipping_address: effectiveAddress,
            subtotal,
            ...(remiseStripe !== null ? { discount: remiseStripe } : {}),
            shipping:         shippingCost,
            total,
            lines:            orderLines,
            status:           'paid',
            // Payée par cette session : la facture porte « carte (Stripe) ».
            stripe_session_id: session.id,
            // Vide en EUR : la facture SC reste identique.
            ...champsEur,
          });

          if (suivi && !invoice?.number) throw new Error('Facture non créée');
          if (invoice?.number) {
            const { error } = await supabaseAdmin.from('orders').update({ invoice_number: invoice.number }).eq('id', orderId);
            if (suivi && error) throw new Error('Lien de facture indisponible');
          }
        } else if (suivi && existingInv.number !== existing.invoice_number) {
          const { error } = await supabaseAdmin.from('orders').update({ invoice_number: existingInv.number }).eq('id', orderId);
          if (error) throw new Error('Lien de facture indisponible');
        }
      }
      });

      await etape('comptabilite', async () => {
      if (enEuro) {
        // Entrée comptable automatique
        // .limit(1) et non .maybeSingle() : sur doublons existants, maybeSingle
        // renvoie une erreur → data null → réinsertion (cause du CA gonflé).
        const { data: entryRows, error: readIncomeError } = await supabaseAdmin
          .from('accounting_entries').select('id')
          .eq('reference_type', 'order').eq('reference_id', orderId).eq('type', 'income')
          .limit(1);
        if (suivi && readIncomeError) throw new Error('Lecture comptable indisponible');
        if (!(entryRows && entryRows.length > 0)) {
          const { error } = await supabaseAdmin.from('accounting_entries').insert({
            date:             jourParis(payeLe),
            type:             'income',
            category:         'vente_en_ligne',
            description:      `Commande ${existing?.order_number || ''}${customerName ? ' — ' + customerName : ''}`,
            amount:           total,
            reference_type:   'order',
            reference_id:     orderId,
            reference_number: existing?.order_number || '',
          });
          if (suivi && error && error.code !== '23505') throw new Error('Recette non enregistrée');
        }

        // Frais Stripe automatiques (~1,5% + 0,25€ par transaction)
        const { data: stripeEntryRows, error: readStripeError } = await supabaseAdmin
          .from('accounting_entries').select('id')
          .eq('reference_type', 'order').eq('reference_id', orderId).eq('category', 'frais_stripe')
          .limit(1);
        if (suivi && readStripeError) throw new Error('Lecture des frais indisponible');
        const stripeFee = suivi ? champsEur.stripe_fee_eur as number | undefined
          : Math.round((total * 0.015 + 0.25) * 100) / 100;
        if (!(stripeEntryRows && stripeEntryRows.length > 0) && total > 0) {
          if (stripeFee === undefined) throw new Error('Frais Stripe en attente');
          const { error } = await supabaseAdmin.from('accounting_entries').insert({
            date:             jourParis(payeLe),
            type:             'expense',
            category:         'frais_stripe',
            description:      `Frais Stripe — ${existing?.order_number || ''}`,
            amount:           stripeFee,
            reference_type:   'order',
            reference_id:     orderId,
            reference_number: existing?.order_number || '',
          });
          if (suivi && error && error.code !== '23505') throw new Error('Frais non enregistrés');
        }
      } else if (reglement && !devisesIncoherentes) {
        /* Hors EUR : recette = EUR crédité, frais = frais Stripe réels,
           via le module partagé (même logique que la synchro, idempotente). */
        const r = await comptabiliserVenteHorsEur(orderId, { stripe, reglement, repliBce: 'jamais' });
        if (r.statut === 'reportee' || r.statut === 'incoherente') {
          if (suivi) throw new Error('Contre-valeur indisponible');
          console.error('[webhook] recette hors EUR non passée', r.statut);
        }
      } else if (suivi) {
        throw new Error('Contre-valeur indisponible');
      }
      });
    } catch (invErr) {
      console.error('[webhook] invoice/accounting error:', invErr);
    }

    /* Fidélité & parrainage : parrainage éventuel et codes mérités,
       annoncés dans la confirmation juste en dessous. Non bloquant. */
    let fidelite: import('@/lib/fidelite').BilanFidelite | undefined;
    if (customerEmail && (!suivi || !isTestEvent || recette)) {
      try {
        const { apresPaiement } = await import('@/lib/fidelite');
        fidelite = await etape('fidelite', () => apresPaiement({
          orderId,
          email:     customerEmail,
          nom:       customerName,
          telephone: customerPhone,
          promoCode: existing?.promo_code || null,
          estTest:   isTestEvent || !!existing?.is_test,
        }), { resultat: true });
        if (fidelite?.finBonus) fidelite.finBonus = new Date(fidelite.finBonus);
      } catch (e) { console.error('[webhook] fidélité (non bloquant):', e); }
    }

    // Email de confirmation
    if (suivi && isTestEvent && !recette) return { status: 200, body: { received: true } };
    try {
      const cfg = await getWlConfig(codeBoutique(existing.boutique_id));
      const fromEmail = cfg.smtp_from || process.env.SMTP_FROM || process.env.RESEND_FROM || '';
      if (recette && !collecteurCourrielRecetteConfigure()) throw new Error('Collecteur de courriels de recette absent');
      const envoyer = (nom: string, message: SendOpts) => etape(nom, () => recette
        ? deposerCourrielRecette('conversion:' + orderId + ':' + nom, message)
        : sendEmail(message, cfg), { externe: !recette });

      const orderForEmail = {
        ...(existing || {}),
        customer_name:    customerName,
        customer_email:   customerEmail,
        shipping_address: effectiveAddress,
        subtotal,
        ...(remiseStripe !== null ? { discount: remiseStripe } : {}),
        shipping:         shippingCost,
        total,
        lines:            orderLines,
      };

      // Gabarit du handoff (src/emails/templates), rendu par customer-emails.
      const cle = tracked && process.env.CONVERSION_DURABLE_RECEIPT === 'true' ? cleVueCommande() : null;
      let lienRecu: string | undefined;
      if (cle) {
        try { lienRecu = lienRecuCommande(cle, await urlVitrine(codeBoutique(existing.boutique_id)), orderId, payeLe); }
        catch { console.warn('[conversion] lien de reçu indisponible'); }
      }
      const mail = await confirmationCommande({ ...existing, ...orderForEmail, paid_at: payeLe.toISOString() }, { fidelite, lienRecu });
      await envoyer('confirmation', {
        from:    fromEmail,
        to:      customerEmail,
        subject: mail.sujet,
        html:    mail.html,
      });

      // Notification interne — nouvelle commande
      try {
        /* Montants dans la devise de la commande. En EUR, exactement
           l'ancien format « 12.34 € » ; hors EUR, la contre-valeur EUR
           (si connue) est rappelée dans le sujet. */
        const fmtNotif = (n: number) => enEuro ? `${n.toFixed(2)} €` : formatMontant(n, devise, 'fr');
        const equivEur = !enEuro && champsEur.total_eur != null
          ? ` ≈ ${Number(champsEur.total_eur).toFixed(2)} €` : '';
        const linesHtml = orderLines.map((l: any) =>
          `<tr>
            <td style="padding:4px 8px;border-bottom:1px solid #eee">${l.name || l.product_name || ''}</td>
            <td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:center">${l.qty}</td>
            <td style="padding:4px 8px;border-bottom:1px solid #eee;text-align:right">${fmtNotif((l.price || 0) * (l.qty || 1))}</td>
          </tr>`
        ).join('');

        /* Notification interne — le seul email qui n'a pas de gabarit
           au handoff, celui-ci ne couvrant que les emails clients.
           Mis a la charte quand meme : c'est celui que tu vois le plus
           souvent, et il doit se lire d'un coup d'oeil sur telephone. */
        const notifHtml = `
          <div style="font-family:Arial,Helvetica,sans-serif;max-width:560px;margin:0 auto;background:#FDFBF5;border:1px solid #E3DCCB">
            <div style="height:7px;background:#44573D"></div>
            <div style="height:2px;background:#B49256"></div>
            <div style="padding:22px 24px">
              <div style="font-size:10px;letter-spacing:2.6px;text-transform:uppercase;color:#B49256;font-weight:bold">Nouvelle commande</div>
              <div style="font-family:Georgia,'Times New Roman',serif;font-size:30px;line-height:36px;color:#1F231C;padding-top:8px">
                ${existing?.order_number || ''} · ${fmtNotif(total)}
              </div>

              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin-top:16px;background:#F4EEE1">
                <tr><td style="padding:13px 15px;font-size:13px;line-height:21px;color:#5F5A4E">
                  <strong style="color:#1F231C">${customerName || '—'}</strong><br />
                  ${customerEmail || ''}${customerPhone ? ' · ' + customerPhone : ''}<br />
                  ${effectiveAddress || 'Adresse non renseignee'}
                </td></tr>
              </table>

              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;margin-top:16px">
                ${orderLines.map((l: any) => `
                  <tr>
                    <td style="padding:9px 0;border-bottom:1px solid #EFE9DC;font-size:13px;color:#1F231C">${l.name || l.product_name || ''}</td>
                    <td style="padding:9px 8px;border-bottom:1px solid #EFE9DC;font-size:13px;color:#948B79;text-align:center">x${l.qty}</td>
                    <td style="padding:9px 0;border-bottom:1px solid #EFE9DC;font-size:13px;color:#1F231C;text-align:right;font-weight:bold">${fmtNotif((l.price || 0) * (l.qty || 1))}</td>
                  </tr>`).join('')}
              </table>

              ${shippingCost > 0 ? `<div style="text-align:right;font-size:12.5px;color:#5F5A4E;padding-top:10px">Livraison ${fmtNotif(shippingCost)}</div>` : ''}

              <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="width:100%;margin-top:14px;background:#44573D">
                <tr>
                  <td style="padding:14px 16px;font-size:10px;letter-spacing:2.4px;text-transform:uppercase;color:#D8DCD2;font-weight:bold">Total</td>
                  <td style="padding:14px 16px;text-align:right;font-family:Georgia,serif;font-size:24px;color:#FDFBF5">${fmtNotif(total)}</td>
                </tr>
              </table>

              <div style="font-size:11px;color:#948B79;padding-top:14px">
                ${existing?.delivery_mode === 'domicile_frais'
                  ? '<strong style="color:#1C2028">Produits frais · Chronopost Chrono 18 à domicile</strong><br>Étiquette à créer dans l’admin le jour du dépôt (du lundi au jeudi), avec poche isotherme et pain de glace.'
                  : existing?.relay_point_name ? 'Point relais · ' + existing.relay_point_name : 'Livraison a domicile'}
              </div>
            </div>
          </div>`;

        await envoyer('notification', {
          from:    fromEmail,
          /* L'alerte interne va a la boite du marchand — sa config,
              jamais une adresse en dur. */
          to:      (cfg as any).email || (cfg as any).smtp_user || process.env.SMTP_FROM || '',
          subject: `Nouvelle commande ${existing?.order_number || ''} — ${customerName} (${fmtNotif(total)}${equivEur})`,
          html:    notifHtml,
        });
      } catch (notifErr) {
        suivi?.signaler('notification');
        console.error('[webhook] notification email error:', notifErr);
      }

      /* Étiquette point relais via UGO.

         On ne force plus Mondial Relay par défaut. Le panier propose
         désormais le réseau le moins cher du pays — Shop2Shop hors de
         France, seul réseau desservant la Suède — et un colis ne se
         dépose pas dans le point d'un autre transporteur : il serait
         refusé au dépôt.

         Sans valeur stockée (commandes d'avant la migration 051), on
         laisse `undefined` : createLogspherRelayLabel interroge alors
         multi-rate et retient la meilleure offre pour la destination,
         ce qui redonne le bon réseau au lieu d'imposer le mauvais. */
      const relayCarrierUuid = existing?.relay_carrier_uuid || undefined;
      /* 29/11/2026 (Kieron) : l'étiquette ne se crée plus au paiement avec
         un poids estimé. On pèse le colis, on saisit le poids sur la fiche
         commande, puis on crée l'étiquette (bouton « Créer l'étiquette UGO »).
         LOGSPHER_AUTO_LABEL=1 rétablit l'ancien fonctionnement. */
      const etiquetteAuto = process.env.LOGSPHER_AUTO_LABEL === '1';
      if (etiquetteAuto && !isTestEvent && !existing?.is_test && existing?.delivery_mode === 'mondial_relay' &&
          (!suivi || !existing.logspher_shipment_id)) {
        try {
          const { createLogspherRelayLabel } = await import('@/lib/logspher');
          await etape('etiquette', async () => {
          const label = await createLogspherRelayLabel({
            order_number:        existing?.order_number || '',
            customer_name:       customerName,
            customer_email:      customerEmail,
            customer_phone:      customerPhone || existing?.customer_phone || '',
            relay_point_id:      existing?.relay_point_id || '',
            relay_point_name:    existing?.relay_point_name || '',
            relay_point_address: existing?.relay_point_address || '',
            relay_point_pays:    existing?.relay_point_pays || 'FR',
            relay_carrier_uuid:  relayCarrierUuid,
            lines:               orderLines,
            total,
            /* Hors EUR : la valeur déclarée à UGO doit être en euros
               (contre-valeur relevée au paiement). Rien de plus en EUR. */
            ...(!enEuro ? {
              currency:  devise,
              total_eur: (champsEur.total_eur as number) ?? null,
              fx_rate:   (champsEur.fx_rate as number) ?? null,
            } : {}),
          }, cfg);

          const { error } = await supabaseAdmin.from('orders').update({
            tracking_number:       label.tracking_number,
            logspher_shipment_id:  label.shipment_id,
            logspher_tracking:     label.tracking_number,
            logspher_label_url:    label.label_url,
            logspher_carrier_name: label.carrier_name,
            logspher_carrier_code: label.carrier_code,
            updated_at:            new Date().toISOString(),
          }).eq('id', orderId);
          if (suivi && error) throw new Error('Étiquette non rattachée');
          }, { externe: true });
        } catch (lsErr: any) {
          suivi?.signaler('etiquette');
          console.error('[webhook] logspher label error:', lsErr?.message || lsErr);
          try {
            await supabaseAdmin.from('orders').update({
              logspher_error: String(lsErr?.message || lsErr).slice(0, 500),
              updated_at:     new Date().toISOString(),
            }).eq('id', orderId);
          } catch { /* non-bloquant */ }
        }
      }

      // Second email facture
      if ((!isTestEvent && !existing?.is_test) || (suivi && recette)) {
        try {
          const baseUrl = process.env.NEXT_PUBLIC_BACKEND_URL || '';
          if (suivi) {
            const { data: facture, error } = await supabaseAdmin.from('invoices')
              .select('id').eq('order_id', orderId).neq('status', 'avoir').limit(1).maybeSingle();
            if (error || !facture) throw new Error('Facture en attente');
          }
          await etape('envoi_facture', async () => {
          if (recette) {
            const { envoyerCourrielFacture } = await import('@/lib/conversion/courriel-facture');
            if (await envoyerCourrielFacture(orderId) !== 'envoye') throw new Error('Envoi de facture indisponible');
            return;
          }
          const response = await fetch(`${baseUrl}/api/send-invoice-email`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // Même secret que /api/send-invoice-email (plus de repli en clair : le dépôt est public).
            body: JSON.stringify({ order_id: orderId, secret: secretServeur('INTERNAL_SECRET', 'facture-interne') }),
          });
          if (suivi && !response.ok) throw new Error('Envoi de facture indisponible');
          }, { externe: !recette });
        } catch (invMailErr) {
          suivi?.signaler('envoi_facture');
          console.error('[webhook] invoice email error:', invMailErr);
        }
      }
    } catch (emailErr) {
      suivi?.signaler('courriels');
      console.error('[webhook] email error:', emailErr);
    }

  } else {
    // Fallback : ancienne logique sans draft order
    // Idempotence : une session déjà enregistrée n'est pas recréée.
    const { data: dejaLa } = await supabaseAdmin
      .from('orders').select('id').eq('stripe_session_id', session.id).limit(1);
    if (dejaLa?.length) return { status: 200, body: { received: true, duplicate: true } };

    const lineItems = await stripe.checkout.sessions.listLineItems(session.id, { limit: 100 });
    const lines = lineItems.data.map((li) => ({
      name:  li.description,
      qty:   li.quantity,
      price: (li.amount_total || 0) / 100 / (li.quantity || 1),
    }));

    const { count: orderCount } = await supabaseAdmin
      .from('orders').select('id', { count: 'exact', head: true });
    const num = String((orderCount || 0) + 1).padStart(4, '0');

    /* Hors EUR, la commande garde la devise réellement encaissée (et sa
       boutique si la session la porte). Pas de compta ici : la synchro
       pose la contre-valeur et passe la recette. En EUR, insert inchangé. */
    const deviseFb = normDevise(session.currency);

    await supabaseAdmin.from('orders').insert({
      order_number:     `SD-${num}`,
      customer_name:    customerName,
      customer_email:   customerEmail,
      shipping_address: shippingAddress,
      total,
      status:           'paid',
      lines:            JSON.stringify(lines),
      stripe_session_id: session.id,
      ...(deviseFb !== 'EUR' ? {
        currency: deviseFb,
        ...(session.metadata?.boutique ? { boutique_id: codeBoutique(session.metadata.boutique) } : {}),
      } : {}),
    });
  }

  return { status: 200, body: { received: true } };
}
