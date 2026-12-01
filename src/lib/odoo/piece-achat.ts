import PDFDocument from 'pdfkit';
import { esc, dateCII } from '@/lib/facturx';
import { round2 } from '@/lib/cout-achat';

/* ═══════════════════════════════════════════════════════════════
   PIÈCE D'ACHAT D'UN TICKET DE CAISSE, POUR ODOO

   Un ticket suédois n'a pas de facture électronique : pour qu'Odoo en
   fasse une facture fournisseur sans saisie ni lecture OCR payante, le
   back-office fabrique une pièce au même format que ses factures — un
   PDF qui porte le XML CII (factur-x.xml). Odoo lit le XML : magasin,
   date, lignes, montants ; le PDF garde la photo du ticket, qui reste
   le justificatif.

   Montants en EUROS, au taux du ticket : c'est le coût retenu pour le
   stock. La moms est comprise (non récupérable en franchise en base).
   Les articles marqués « hors activité » au ticket ne sont pas repris.
   ═══════════════════════════════════════════════════════════════ */

export type LigneAchat = { libelle: string; qte: number; prixDevise: number; prixEur: number; totalEur: number };

export type PieceAchat = {
  numero: string;
  date: string;
  magasin: string;
  pays: string;
  devise: string;
  taux: number;
  tauxTaxe: number;
  lignes: LigneAchat[];
  totalEur: number;
  totalDevise: number;
  exclues: number;
  images: string[];
  acheteur: { nom: string; siren: string; adresse: string };
};

const PAYS_DEVISE: Record<string, string> = { SEK: 'SE', DKK: 'DK', NOK: 'NO', EUR: 'FR' };

/** Montant EUR de la pièce d'achat d'un ticket — le même calcul que la
 *  pièce envoyée à Odoo (prix payés, moms comprise). Le sous-total de la
 *  commande d'achat ne convient pas : sur les tickets d'avant le
 *  correctif du coût, il excluait la moms. */
export function montantPieceAchat(ticket: any): number {
  const devise = String(ticket.currency || 'SEK').toUpperCase();
  const taux = devise === 'EUR' ? 1 : Number(ticket.exchange_rate) || 0;
  const lignes: any[] = Array.isArray(ticket.lines) ? ticket.lines
    : (() => { try { return JSON.parse(ticket.lines || '[]'); } catch { return []; } })();
  return round2(lignes.filter(l => !l.ignored).reduce((s, l) =>
    s + Math.max(1, Math.round(Number(l.qty) || 1)) * round2((Number(l.unit_sek) || 0) * taux), 0));
}

export function pieceAchatDeTicket(ticket: any, numero: string, vendeur: Record<string, any>): PieceAchat {
  const devise = String(ticket.currency || 'SEK').toUpperCase();
  const taux = devise === 'EUR' ? 1 : Number(ticket.exchange_rate) || 0;
  if (!(taux > 0)) throw new Error('Ticket sans taux de change');
  const brutes: any[] = Array.isArray(ticket.lines) ? ticket.lines
    : (() => { try { return JSON.parse(ticket.lines || '[]'); } catch { return []; } })();
  const gardees = brutes.filter(l => !l.ignored);
  /* Prix unitaire converti puis arrondi au centime : la ligne vaut
     exactement quantité × prix, ce que vérifie le lecteur du XML. */
  const lignes: LigneAchat[] = gardees.map(l => {
    const qte = Math.max(1, Math.round(Number(l.qty) || 1));
    const prixDevise = Number(l.unit_sek) || 0;
    const prixEur = round2(prixDevise * taux);
    return { libelle: String(l.product_name || l.raw_label || 'Article'), qte, prixDevise, prixEur, totalEur: round2(qte * prixEur) };
  });
  if (!lignes.length) throw new Error('Ticket sans ligne retenue');
  const siren = String(vendeur.siret || '').replace(/\D/g, '').slice(0, 9);
  if (siren.length !== 9) throw new Error('SIREN de la boutique absent (Réglages → identité)');
  return {
    numero,
    date: String(ticket.purchased_at || ticket.created_at || '').slice(0, 10),
    magasin: String(ticket.store || 'Magasin').trim(),
    pays: PAYS_DEVISE[devise] || 'SE',
    devise,
    taux,
    tauxTaxe: Number(ticket.vat_rate) || 0,
    lignes,
    totalEur: round2(lignes.reduce((s, l) => s + l.totalEur, 0)),
    totalDevise: round2(gardees.reduce((s, l) => s + (Math.max(1, Math.round(Number(l.qty) || 1))) * (Number(l.unit_sek) || 0), 0)),
    exclues: brutes.length - gardees.length,
    images: (Array.isArray(ticket.image_urls) ? ticket.image_urls : []).filter((u: any) => typeof u === 'string' && /^https:\/\//.test(u)),
    acheteur: {
      nom: [vendeur.legal_name, vendeur.site_name].filter(Boolean).join(' — ') || 'Swedish Cravings',
      siren,
      adresse: String(vendeur.address || ''),
    },
  };
}

const fr2 = (n: number) => n.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateFr = (d: string) => d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('fr-FR', { timeZone: 'UTC' }) : '—';

export function construireXmlAchat(p: PieceAchat): string {
  const note = `Ticket de caisse ${p.magasin} du ${dateFr(p.date)}`
    + (p.devise !== 'EUR' ? ` — ${fr2(p.totalDevise)} ${p.devise} au taux 1 ${p.devise} = ${p.taux} EUR` : '')
    + (p.tauxTaxe ? ` — taxe locale ${p.tauxTaxe} % incluse, non récupérable` : '')
    + (p.exclues ? ` — ${p.exclues} article(s) hors activité exclu(s)` : '');
  const lignes = p.lignes.map((l, i) => `
    <ram:IncludedSupplyChainTradeLineItem>
      <ram:AssociatedDocumentLineDocument><ram:LineID>${i + 1}</ram:LineID></ram:AssociatedDocumentLineDocument>
      <ram:SpecifiedTradeProduct><ram:Name>${esc(l.libelle)}</ram:Name></ram:SpecifiedTradeProduct>
      <ram:SpecifiedLineTradeAgreement>
        <ram:NetPriceProductTradePrice><ram:ChargeAmount>${l.prixEur.toFixed(2)}</ram:ChargeAmount></ram:NetPriceProductTradePrice>
      </ram:SpecifiedLineTradeAgreement>
      <ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="C62">${l.qte}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
      <ram:SpecifiedLineTradeSettlement>
        <ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>O</ram:CategoryCode></ram:ApplicableTradeTax>
        <ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>${l.totalEur.toFixed(2)}</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation>
      </ram:SpecifiedLineTradeSettlement>
    </ram:IncludedSupplyChainTradeLineItem>`).join('');
  const total = p.totalEur.toFixed(2);
  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice
  xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocumentContext>
    <ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>urn:cen.eu:en16931:2017</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter>
  </rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>
    <ram:ID>${esc(p.numero)}</ram:ID>
    <ram:TypeCode>380</ram:TypeCode>
    <ram:IssueDateTime><udt:DateTimeString format="102">${dateCII(p.date)}</udt:DateTimeString></ram:IssueDateTime>
    <ram:IncludedNote><ram:Content>${esc(note)}</ram:Content></ram:IncludedNote>
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>${lignes}
    <ram:ApplicableHeaderTradeAgreement>
      <ram:SellerTradeParty>
        <ram:Name>${esc(p.magasin)}</ram:Name>
        <ram:PostalTradeAddress><ram:CountryID>${p.pays}</ram:CountryID></ram:PostalTradeAddress>
      </ram:SellerTradeParty>
      <ram:BuyerTradeParty>
        <ram:ID schemeID="0002">${p.acheteur.siren}</ram:ID>
        <ram:Name>${esc(p.acheteur.nom)}</ram:Name>
        <ram:SpecifiedLegalOrganization><ram:ID schemeID="0002">${p.acheteur.siren}</ram:ID></ram:SpecifiedLegalOrganization>
        <ram:PostalTradeAddress>
          <ram:LineOne>${esc(p.acheteur.adresse)}</ram:LineOne>
          <ram:CountryID>FR</ram:CountryID>
        </ram:PostalTradeAddress>
      </ram:BuyerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeDelivery/>
    <ram:ApplicableHeaderTradeSettlement>
      <ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
      <ram:ApplicableTradeTax>
        <ram:CalculatedAmount>0.00</ram:CalculatedAmount>
        <ram:TypeCode>VAT</ram:TypeCode>
        <ram:ExemptionReason>Achat en magasin à l'étranger, taxe locale incluse non récupérable</ram:ExemptionReason>
        <ram:BasisAmount>${total}</ram:BasisAmount>
        <ram:CategoryCode>O</ram:CategoryCode>
      </ram:ApplicableTradeTax>
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>${total}</ram:LineTotalAmount>
        <ram:TaxBasisTotalAmount>${total}</ram:TaxBasisTotalAmount>
        <ram:TaxTotalAmount currencyID="EUR">0.00</ram:TaxTotalAmount>
        <ram:GrandTotalAmount>${total}</ram:GrandTotalAmount>
        <ram:TotalPrepaidAmount>${total}</ram:TotalPrepaidAmount>
        <ram:DuePayableAmount>0.00</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;
}

/** Image du ticket prête pour pdfkit (JPEG ou PNG). Autre format :
 *  conversion par sharp si possible, sinon null (le lien reste cité). */
async function imagePourPdf(url: string): Promise<Buffer | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const jpeg = buf[0] === 0xff && buf[1] === 0xd8;
    const png = buf.slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    if (jpeg || png) return buf;
    if (buf.slice(0, 4).toString() === '%PDF') return null;
    const sharp = (await import('sharp')).default;
    return await sharp(buf).rotate().jpeg({ quality: 85 }).toBuffer();
  } catch { return null; }
}

export async function pdfPieceAchat(p: PieceAchat): Promise<Buffer> {
  const xml = construireXmlAchat(p);
  const images = await Promise.all(p.images.map(async u => ({ url: u, buf: await imagePourPdf(u) })));

  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `Pièce d'achat ${p.numero}` } });
  (doc as any).file(Buffer.from(xml, 'utf8'), {
    name: 'factur-x.xml', type: 'text/xml', relationship: 'Data',
    description: 'Donnees structurees de la piece d achat (CII)',
  });
  const chunks: Buffer[] = [];
  doc.on('data', (c: any) => chunks.push(Buffer.from(c)));
  const fini = new Promise<void>(r => doc.on('end', r));

  const W = doc.page.width - 80;
  const etranger = p.devise !== 'EUR';
  doc.font('Helvetica-Bold').fontSize(16).fillColor('#1C2028').text("Pièce d'achat — ticket de caisse");
  doc.moveDown(0.3).font('Helvetica').fontSize(10).fillColor('#555')
    .text(`N° ${p.numero} · achat du ${dateFr(p.date)}`)
    .text(`Fournisseur : ${p.magasin}${etranger ? ` (${p.pays})` : ''}`)
    .text(`Acheteur : ${p.acheteur.nom} · SIREN ${p.acheteur.siren}`);
  doc.moveDown(0.8);

  const cols = etranger ? [W - 250, 40, 70, 70, 70] : [W - 180, 40, 70, 70];
  const entetes = etranger ? ['Désignation', 'Qté', `P.U. ${p.devise}`, `Total ${p.devise}`, 'Total €'] : ['Désignation', 'Qté', 'P.U. €', 'Total €'];
  const ligne = (vals: string[], gras = false) => {
    if (doc.y > doc.page.height - 90) doc.addPage();
    const y = doc.y;
    let x = 40;
    doc.font(gras ? 'Helvetica-Bold' : 'Helvetica').fontSize(9).fillColor('#1C2028');
    let h = 0;
    vals.forEach((v, i) => {
      doc.text(v, x, y, { width: cols[i] - 6, align: i === 0 ? 'left' : 'right' });
      h = Math.max(h, doc.y - y);
      x += cols[i];
    });
    doc.y = y + h + 3;
    doc.x = 40;
  };
  ligne(entetes, true);
  for (const l of p.lignes) {
    ligne(etranger
      ? [l.libelle, String(l.qte), fr2(l.prixDevise), fr2(l.qte * l.prixDevise), fr2(l.totalEur)]
      : [l.libelle, String(l.qte), fr2(l.prixEur), fr2(l.totalEur)]);
  }
  doc.moveDown(0.5);
  doc.font('Helvetica-Bold').fontSize(11).text(`Total : ${fr2(p.totalEur)} €${etranger ? `  (${fr2(p.totalDevise)} ${p.devise})` : ''}`, 40, doc.y, { width: W, align: 'right' });
  doc.moveDown(0.6).font('Helvetica').fontSize(8.5).fillColor('#555');
  if (etranger) doc.text(`Taux appliqué : 1 ${p.devise} = ${p.taux} € (taux du ticket, retenu pour le coût du stock).`, { width: W });
  if (p.tauxTaxe) doc.text(`Taxe locale de ${p.tauxTaxe} % comprise dans les prix, non récupérable (franchise en base de TVA).`, { width: W });
  if (p.exclues) doc.text(`${p.exclues} article(s) du ticket hors activité, non repris dans cette pièce.`, { width: W });
  doc.text("Pièce établie par le back-office à partir du ticket de caisse reproduit en pages suivantes, qui reste le justificatif.", { width: W });
  const absentes = images.filter(i => !i.buf);
  if (absentes.length) doc.moveDown(0.3).text(`Ticket non reproductible ici, consultable en ligne : ${absentes.map(i => i.url).join(' · ')}`, { width: W });

  for (const im of images) {
    if (!im.buf) continue;
    doc.addPage();
    try {
      doc.image(im.buf, 40, 40, { fit: [W, doc.page.height - 80], align: 'center', valign: 'center' });
    } catch {
      doc.font('Helvetica').fontSize(9).text(`Image illisible : ${im.url}`, 40, 40, { width: W });
    }
  }

  doc.end();
  await fini;
  return Buffer.concat(chunks);
}
