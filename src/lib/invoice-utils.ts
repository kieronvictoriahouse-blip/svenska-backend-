import { supabaseAdmin } from './supabase';
import { BOUTIQUE_DEFAUT, configBoutique } from './boutique';
import { normDevise, contreValeurEur, round2 } from '@/lib/devise';
import { paysDestinationCommande } from '@/lib/seuil-ue';
import PDFDocument from 'pdfkit';

/**
 * Date du jour à Paris, AAAA-MM-JJ. Le serveur tourne en UTC : entre
 * minuit et 1 h/2 h (heure de Paris), `toISOString()` donnait la veille —
 * une commande payée le 1er janvier à 0 h 30 était facturée au 31 décembre
 * de l'année précédente, dans la série FAC de l'année suivante.
 */
export function dateParis(d: Date = new Date()): string {
  return d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
}

/**
 * Numéro de pièce séquentiel et continu (Art. 242 nonies A CGI).
 * Dérivé du plus grand numéro existant en base pour ce préfixe — ne dépend
 * d'aucun compteur externe susceptible de dériver, donc pas de doublon ni de
 * trou. `prefix` inclut l'année, ex. "FAC-2026-" ou "AV-2026-".
 */
export async function nextSequentialNumber(prefix: string): Promise<string> {
  const { data } = await supabaseAdmin
    .from('invoices')
    .select('number')
    .like('number', `${prefix}%`)
    .order('number', { ascending: false })
    .limit(1);
  const last = data?.[0]?.number
    ? parseInt(String(data[0].number).slice(prefix.length), 10)
    : 0;
  const next = (Number.isNaN(last) ? 0 : last) + 1;
  return `${prefix}${String(next).padStart(4, '0')}`;
}

/**
 * @deprecated NE PAS UTILISER. Générateur PDF basique (design incomplet, sans
 * mentions légales SIREN/RCS). Le seul générateur officiel est
 * `generateInvoicePdf(invoiceId)` dans `@/lib/invoice-pdf` — utilisé À LA FOIS
 * par le téléchargement admin ET l'email client. Conservé ici sans importeur ;
 * à supprimer lors d'un prochain nettoyage.
 */
export async function generateInvoicePdfLegacy(invoice: any): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50 });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const lines = typeof invoice.lines === 'string' ? JSON.parse(invoice.lines) : (invoice.lines || []);
    const colorPrimary = '#1C2028';
    const colorGray = '#6A7280';
    const colorLight = '#D8CEBC';
    const pageW = doc.page.width - 100;

    // Header
    doc.rect(0, 0, doc.page.width, 90).fill(colorPrimary);
    doc.fillColor('#fff').fontSize(18).font('Helvetica-Bold')
      .text(invoice.seller_name || 'FACTURE', 50, 30);
    doc.fillColor('rgba(255,255,255,0.6)').fontSize(9).font('Helvetica')
      .text('FACTURE', 50, 54);
    doc.fillColor('#fff').fontSize(11).font('Helvetica-Bold')
      .text(invoice.number, doc.page.width - 180, 30, { width: 130, align: 'right' });
    doc.fillColor('rgba(255,255,255,0.7)').fontSize(9).font('Helvetica')
      .text(new Date(invoice.date).toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' }), doc.page.width - 180, 50, { width: 130, align: 'right' });

    // Seller / Client blocks
    doc.moveDown(3);
    const y1 = 120;
    doc.fillColor(colorGray).fontSize(8).font('Helvetica-Bold')
      .text('VENDEUR', 50, y1).text('CLIENT', 300, y1);
    doc.fillColor(colorPrimary).fontSize(10).font('Helvetica-Bold')
      .text(invoice.seller_name || '', 50, y1 + 14)
      .text(invoice.client_name || '', 300, y1 + 14);
    doc.fillColor(colorGray).fontSize(9).font('Helvetica');
    if (invoice.seller_address) doc.text(invoice.seller_address, 50, y1 + 28, { width: 220 });
    if (invoice.seller_email)   doc.text(invoice.seller_email,   50, doc.y + 2);
    if (invoice.seller_siret)   doc.text('SIRET : ' + invoice.seller_siret, 50, doc.y + 2);
    doc.fillColor(colorGray).fontSize(9).font('Helvetica');
    if (invoice.client_address) doc.text(invoice.client_address, 300, y1 + 28, { width: 220 });
    if (invoice.client_email)   doc.text(invoice.client_email,   300, doc.y + 2);

    // Lines table
    const tableY = Math.max(doc.y, y1 + 90) + 20;
    doc.rect(50, tableY, pageW, 20).fill('#F6F1E9');
    doc.fillColor(colorGray).fontSize(8).font('Helvetica-Bold')
      .text('DÉSIGNATION', 56, tableY + 6)
      .text('QTÉ', 350, tableY + 6, { width: 40, align: 'right' })
      .text('P.U.', 400, tableY + 6, { width: 55, align: 'right' })
      .text('TOTAL', 460, tableY + 6, { width: 65, align: 'right' });

    let rowY = tableY + 24;
    for (const l of lines) {
      const lineTotal = ((l.qty || 1) * (l.price || 0)).toFixed(2);
      doc.fillColor(colorPrimary).fontSize(9).font('Helvetica')
        .text(l.desc || l.name || '', 56, rowY, { width: 285 })
        .text(String(l.qty || 1), 350, rowY, { width: 40, align: 'right' })
        .text((l.price || 0).toFixed(2) + ' €', 400, rowY, { width: 55, align: 'right' })
        .text(lineTotal + ' €', 460, rowY, { width: 65, align: 'right' });
      rowY += 18;
      doc.moveTo(50, rowY - 2).lineTo(50 + pageW, rowY - 2).strokeColor(colorLight).lineWidth(0.5).stroke();
    }

    // Totals
    const totalY = rowY + 12;
    doc.moveTo(350, totalY).lineTo(50 + pageW, totalY).strokeColor(colorLight).lineWidth(1).stroke();
    doc.fillColor(colorGray).fontSize(9).font('Helvetica')
      .text('Sous-total HT', 350, totalY + 6, { width: 105, align: 'right' })
      .text((invoice.total_ht || 0).toFixed(2) + ' €', 460, totalY + 6, { width: 65, align: 'right' });
    doc.text('TVA (0%)', 350, totalY + 22, { width: 105, align: 'right' })
      .text('0,00 €', 460, totalY + 22, { width: 65, align: 'right' });
    doc.rect(350, totalY + 38, pageW - 300, 22).fill(colorPrimary);
    doc.fillColor('#fff').fontSize(10).font('Helvetica-Bold')
      .text('TOTAL TTC', 356, totalY + 43, { width: 99, align: 'right' })
      .text((invoice.total_ttc || 0).toFixed(2) + ' €', 460, totalY + 43, { width: 65, align: 'right' });

    // Legal mention
    const legalY = totalY + 80;
    doc.fillColor(colorGray).fontSize(8).font('Helvetica')
      .text(invoice.legal_mention || 'TVA non applicable, art. 293 B du CGI', 50, legalY);

    doc.end();
  });
}

export async function createInvoiceFromOrder(order: any): Promise<any> {
  const dateFacture = dateParis();
  const year = Number(dateFacture.slice(0, 4));

  /* La config du vendeur. Un échec de LECTURE (réseau, base) n'est pas
     une config vide : créer la facture avec un vendeur vide, puis la
     SCELLER, grave l'erreur pour toujours — constaté sur l'instance
     pilote, où un raté transitoire a produit une FAC-0001 anonyme.
     Échec de lecture → pas de facture, bruyamment. L'audit signale la
     commande payée sans facture, et on la régénère une fois la cause
     réglée — l'inverse n'est pas rattrapable. */
  /* Boutique de la commande : la facture porte sa marque et lui reste
     rattachée. Swedish Cravings laisse la base poser son défaut. */
  const boutiqueCmd: string = order.boutique_id ?? BOUTIQUE_DEFAUT;
  /* Devise de la commande. En EUR (Swedish Cravings) rien de ce qui suit
     ne s'ouvre : aucun appel de plus, insertion identique. */
  const devise = normDevise(order.currency);
  const enEuro = devise === 'EUR';
  let config: Record<string, any> | null;
  try {
    config = await configBoutique(boutiqueCmd, '*');
    /* Une seule entreprise : une boutique sans ligne de config propre
       facture sous l'identité légale commune, jamais avec un vendeur vide. */
    if (!config && boutiqueCmd !== BOUTIQUE_DEFAUT) config = await configBoutique(BOUTIQUE_DEFAUT, '*');
  } catch (cfgErr: any) {
    console.error('[invoice-utils] config vendeur illisible — facture NON créée :', cfgErr?.message);
    return null;
  }

  const totalTtc = parseFloat(order.total) || 0;

  /* Hors EUR : la facture naît avec sa contre-valeur EUR, scellée avec
     elle (la base le refuse sinon). Taux relevé au paiement sur la
     commande (Stripe) ; à défaut, pour une vente Stripe, on N'émet PAS
     au taux BCE : la synchro posera le vrai taux puis créera la facture,
     pour que facture et livre des recettes disent le même EUR. Le repli
     BCE ne vaut que pour une commande sans session Stripe, et il passe
     par lib/vente-hors-eur (seul module qui pose la contre-valeur) : le
     taux est écrit sur la commande avant la facture, la recette reprendra
     le même. Tout cela avant le numéro : un refus ne consomme rien. */
  let tauxEur: number | null = null;
  let fxSource = '';
  let fxDate = '';
  let totalTtcEur: number | null = null;
  if (!enEuro) {
    tauxEur = Number(order.fx_rate) > 0 ? Number(order.fx_rate) : null;
    fxSource = order.fx_source || 'stripe';
    fxDate = order.fx_date || dateFacture;
    if (!tauxEur) {
      if (order.stripe_session_id || order.stripe_balance_tx || order.payment_method === 'stripe') {
        console.error('[invoice-utils] contre-valeur Stripe pas encore relevée — facture laissée à /api/accounting/sync', order.order_number);
        return null;
      }
      /* Commande manuelle pas encore payée (POST /api/orders facture dès la
         création) : on ne fige aucun taux avant l'encaissement — sinon un
         paiement par lien Stripe resterait au taux BCE du jour de création. */
      if (!['paid', 'confirmed', 'shipped', 'delivered'].includes(order.status)) {
        console.error('[invoice-utils] commande hors EUR non payée — facture créée au paiement', order.order_number);
        return null;
      }
      try {
        const { assurerContreValeur, extraireContreValeur } = await import('@/lib/vente-hors-eur');
        const cv = await assurerContreValeur(order, { stripe: null, repliBce: 'toujours' });
        if (!cv.ok) {
          console.error('[invoice-utils] contre-valeur EUR non posée (', cv.raison, ') — facture NON créée', order.order_number);
          return null;
        }
        Object.assign(order, extraireContreValeur(cv.order));
      } catch (e: any) {
        console.error('[invoice-utils] contre-valeur EUR en échec — facture NON créée', order.order_number, e?.message);
        return null;
      }
      tauxEur = Number(order.fx_rate) > 0 ? Number(order.fx_rate) : null;
      fxSource = order.fx_source || 'bce';
      fxDate = order.fx_date || dateFacture;
    }
    if (!tauxEur) {
      console.error('[invoice-utils] aucun taux de change pour', devise, '— facture NON créée', order.order_number);
      return null;
    }
    /* total_eur est la contre-valeur du montant RÉGLÉ : on ne la reprend
       que si la facture porte ce même montant. Une commande modifiée
       après coup est convertie au même taux, jamais scellée à un EUR
       qui ne correspond plus à son total. */
    const regle = order.montant_regle_devise != null ? round2(Number(order.montant_regle_devise)) : null;
    totalTtcEur = (order.total_eur != null && regle != null && round2(totalTtc) === regle)
      ? round2(Number(order.total_eur))
      : contreValeurEur(totalTtc, tauxEur);
  }

  // Numéro de facture séquentiel par année (Art. 242 nonies A CGI)
  const invoiceNumber = await nextSequentialNumber(`FAC-${year}-`);

  // Préparer les lignes de facture
  let rawLines: any[] = [];
  try {
    rawLines = typeof order.lines === 'string' ? JSON.parse(order.lines) : (order.lines || []);
  } catch { rawLines = []; }

  const lines = rawLines.map((l: any) => ({
    desc: l.name_fr || l.name || l.desc || l.label || 'Article',
    qty: parseInt(l.qty) || 1,
    price: parseFloat(l.price || l.unit_price || l.total_price || 0),
    tva: 0, // micro-entreprise franchise TVA — Art. 293 B CGI
    ...(l.image_url ? { image_url: l.image_url } : {}),
  }));

  // Frais de livraison comme ligne séparée
  if (order.shipping && parseFloat(order.shipping) > 0) {
    lines.push({ desc: 'Frais de livraison', qty: 1, price: parseFloat(order.shipping), tva: 0 });
  }

  /* Remise d'un code promo (orders.discount) : elle porte sur la commande,
     pas sur les lignes. Sans ligne de remise, la facture affichait
     sous-total + port ≠ total payé, sans dire pourquoi — or toute remise
     chiffrable doit figurer sur la facture (art. 242 nonies A, I-6° CGI).
     Le montant est l'écart réel (le pourcentage Stripe arrondit au
     centime) : les lignes retombent exactement sur le total encaissé. */
  const r2 = (n: number) => Math.round(n * 100) / 100;
  const sommeLignes = r2(lines.reduce((s: number, l: any) => s + r2((Number(l.qty) || 0) * (Number(l.price) || 0)), 0));
  const remise = r2(sommeLignes - totalTtc);
  if ((parseFloat(order.discount) > 0 || order.promo_code) && remise >= 0.01) {
    if (Math.abs(remise - (parseFloat(order.discount) || 0)) > 0.05) {
      console.warn('[invoice-utils] remise facturée', remise, '≠ remise de la commande', order.discount, order.order_number);
    }
    lines.push({ desc: order.promo_code ? `Remise (code ${order.promo_code})` : 'Remise', qty: 1, price: -remise, tva: 0 });
  }

  // Adresse client (gère string ou objet JSONB)
  let clientAddress = '';
  const addr = order.shipping_address || order.customer_address;
  if (addr) {
    if (typeof addr === 'string') {
      clientAddress = addr;
    } else {
      clientAddress = [
        addr.line1, addr.line2,
        addr.postal_code && addr.city ? `${addr.postal_code} ${addr.city}` : (addr.postal_code || addr.city),
        addr.country,
      ].filter(Boolean).join(', ');
    }
  }

  // Statut facture selon statut commande
  // Le paiement se fait a la commande : une facture rattachee a une
  // commande payee est deja reglee, elle nait donc « payee ». L'ancien
  // « sent » laissait toutes les factures du site en attente de paiement.
  const paidStatuses = ['paid', 'confirmed', 'shipped', 'delivered'];
  const status = paidStatuses.includes(order.status) ? 'paid' : 'draft';

  /* L'index unique sur `number` (migration 045) transforme une course
     de numérotation en erreur franche : on re-numérote et on réessaie,
     plutôt que d'émettre deux pièces au même numéro. */
  let invoice: any = null, error: any = null;
  for (let essai = 0; essai < 3 && !invoice; essai++) {
    const numero = essai === 0 ? invoiceNumber : await nextSequentialNumber(`FAC-${year}-`);
    const res = await supabaseAdmin.from('invoices').insert({
    number:          numero,
    date:            dateFacture,
    status,
    client_name:     order.customer_name || '',
    client_address:  clientAddress,
    client_email:    order.customer_email || '',
    lines:           JSON.stringify(lines),
    total_ht:        totalTtc,   // micro-entreprise : HT = TTC
    total_tva:       0,
    total_ttc:       totalTtc,
    note:            order.notes || '',
    order_id:        order.id || null,
    legal_mention:   'TVA non applicable, art. 293 B du CGI',
    seller_name:     config?.site_name   || '',
    seller_siret:    config?.siret       || '',
    seller_address:  config?.address     || '',
    seller_email:    config?.email       || '',
    seller_phone:    config?.phone       || '',
    ...(boutiqueCmd !== BOUTIQUE_DEFAUT
      ? { boutique_id: boutiqueCmd, ...(order.currency ? { currency: order.currency } : {}) }
      : {}),
    /* Réglée à la commande : date et moyen de règlement sur la facture
       (le PDF affichait « Carte bancaire » par défaut, sans date). Hors
       scellement : l'empreinte des factures émises ne bouge pas. */
    ...(enEuro && status === 'paid'
      ? { paid_at: new Date().toISOString(), payment_method: order.stripe_session_id ? 'stripe' : (order.payment_method || null) }
      : {}),
    /* Hors EUR seulement : devise normalisée, contre-valeur figée (scellée
       par l'empreinte), pays d'arrivée (Factur-X BT-55). */
    ...(!enEuro
      ? {
          currency:      devise,
          total_ttc_eur: totalTtcEur,
          fx_rate_eur:   tauxEur,
          fx_date:       fxDate,
          fx_source:     fxSource,
          buyer_country: paysDestinationCommande(order),
          paid_at:       status === 'paid' ? new Date().toISOString() : null,
          ...(order.stripe_session_id ? { payment_method: 'stripe' } : {}),
        }
      : {}),
    }).select().single();
    if (res.data) { invoice = res.data; break; }
    error = res.error;
    if (!/duplicate|unique/i.test(String(res.error?.message))) break;
  }

  if (!invoice) {
    console.error('[invoice-utils] Erreur création facture:', error?.message);
    return null;
  }

  /* Scellée dès la naissance : une facture non chaînée est une facture
     qu'on peut encore réécrire sans que rien ne le voie. */
  try {
    const { scellerFacture } = await import('@/lib/facture-integrite');
    await scellerFacture(invoice.id);
  } catch (e) { console.error('[invoice-utils] scellement:', e); }

  return invoice;
}
