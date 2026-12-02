import { supabaseAdmin } from '@/lib/supabase';
import { BOUTIQUE_DEFAUT, configBoutique } from '@/lib/boutique';

/* ═══════════════════════════════════════════════════════════════
   FACTUR-X — le XML structuré de la facture (CII, profil EN 16931)

   La réforme française de la facturation électronique repose sur des
   formats structurés du socle EN 16931 : Factur-X (PDF + XML CII),
   UBL, ou CII seul. Ce module produit le XML CII ; invoice-pdf
   l'embarque dans le PDF sous le nom réservé `factur-x.xml`, ce qui
   fait du PDF un Factur-X — lisible par un humain ET par la machine
   de la plateforme de dématérialisation.

   Choix posés, à connaître :

   · Profil EN 16931. Le profil MINIMUM serait suffisant pour du B2C,
     mais il ne porte pas les lignes — or les lignes existent déjà, et
     un profil complet évite une seconde passe en 2027.

   · TVA : catégorie E (exonéré), motif VATEX-FR-FRANCHISE. C'est la
     traduction normalisée de « TVA non applicable, art. 293 B du
     CGI » pour une micro-entreprise en franchise en base.

   · Le SIREN part dans les identifiants du vendeur (schemeID 0002 =
     registre SIRENE). Sans lui, aucune plateforme n'acceptera la
     pièce : c'est la clé de l'annuaire.

   · Hors EUR seulement (vitrine en couronnes) : devise de facture
     BT-5 = devise de la commande, devise de comptabilisation de la TVA
     BT-6 = EUR, donc deux TaxTotalAmount (BR-53), pays acheteur BT-55
     = pays d'arrivée, et une note de contre-valeur EUR. Une facture en
     EUR produit le même XML qu'avant, au caractère près.
   ═══════════════════════════════════════════════════════════════ */

export const esc = (s: any) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const n2 = (v: any) => (Number(v) || 0).toFixed(2);

/** AAAAMMJJ, le seul format de date du CII (code 102). */
export const dateCII = (d: any) => String(d || '').slice(0, 10).replace(/-/g, '');

/* Référence article (BT-155) des lignes qui ne sont pas de la
   marchandise : la comptabilité (Odoo) les range sur leur compte —
   708500 pour le port facturé, 709700 pour une remise — au lieu de
   tout verser en 707000. Mêmes mots que la mise en page du PDF. */
const MOTS_PORT = ['frais de livraison', 'frais de port', 'livraison'];
const refLigne = (l: any, montant: number, estAvoir: boolean): string => {
  const libelle = String(l?.desc || l?.name || '').toLowerCase();
  if (MOTS_PORT.some(m => libelle.includes(m))) return 'PORT';
  if (!estAvoir && montant < 0) return 'REMISE';
  return '';
};

/* Pays de l'acheteur (BT-55). L'adresse d'une commande du site se
   termine par le code ISO du pays (session-payee) ; faute de mieux,
   France. Il comptait pour la déclaration des ventes aux particuliers
   (e-reporting) : une vente livrée en Suède n'est pas une vente en
   France. */
export function paysAcheteur(inv: any): string {
  const declare = String(inv?.buyer_country || '').trim().toUpperCase();
  if (/^[A-Z]{2}$/.test(declare)) return declare;
  const fin = String(inv?.client_address || '').split(',').pop()?.trim().toUpperCase() || '';
  return /^[A-Z]{2}$/.test(fin) ? fin : 'FR';
}

/* Adresse de l'acheteur découpée (BT-50 à BT-55). Elle est stockée en
   une chaîne « rue, [complément,] CP ville, PAYS » : envoyée d'un bloc,
   la comptabilité en faisait une seule ligne de rue, sans code postal
   ni ville. Le contact (e-mail) permet aussi à Odoo de retrouver un
   client déjà connu au lieu d'en créer un second. */
function adresseXml(texte: any, pays: string): string {
  const morceaux = String(texte || '').split(',').map(s => s.trim()).filter(Boolean);
  if (morceaux.length && /^[A-Z]{2}$/.test(morceaux[morceaux.length - 1])) morceaux.pop();
  let cp = '', ville = '';
  const iCp = morceaux.findIndex(m => /^(\d{3}\s?\d{2}|\d{4,5})\s+\S/.test(m));
  if (iCp >= 0) {
    const m = morceaux[iCp].match(/^(\d{3}\s?\d{2}|\d{4,5})\s+(.+)$/)!;
    cp = m[1]; ville = m[2];
    morceaux.splice(iCp, 1);
  }
  const lignes = morceaux.length > 3 ? [...morceaux.slice(0, 2), morceaux.slice(2).join(', ')] : morceaux;
  const balise = (nom: string, v: string) => v ? `\n          <ram:${nom}>${esc(v)}</ram:${nom}>` : '';
  return `<ram:PostalTradeAddress>${balise('PostcodeCode', cp)}${balise('LineOne', lignes[0] || '')}${balise('LineTwo', lignes[1] || '')}${balise('LineThree', lignes[2] || '')}${balise('CityName', ville)}
          <ram:CountryID>${esc(pays)}</ram:CountryID>
        </ram:PostalTradeAddress>`;
}

/** Facture d'origine d'un avoir (BT-25 / BT-26), obligatoire sur un avoir. */
export type FactureOrigine = { number: string; date?: string | null };

/** SIREN à 9 chiffres depuis un SIRET ou un SIREN déjà nu.
 *  AUCUN repli : un Factur-X au SIREN d'un tiers est un faux. Mieux
 *  vaut échouer bruyamment que produire la pièce de quelqu'un d'autre. */
const sirenDe = (v: any) => {
  const s = String(v || '').replace(/\D/g, '').slice(0, 9);
  if (s.length !== 9) throw new Error('SIREN vendeur absent ou invalide — configurer l’identité dans Réglages avant d’émettre un Factur-X.');
  return s;
};

export type FacturXResult = { xml: string; filename: string };

/** Identité du vendeur tirée de white_label_config — utilisée seulement
 *  pour une facture qui n'a pas figé la sienne (le PDF fait de même). */
export type VendeurRepli = { seller_name?: string; seller_siret?: string; seller_address?: string; seller_email?: string };
export const vendeurDeConfig = (wl: any): VendeurRepli => ({
  seller_name: wl?.site_name || '', seller_siret: wl?.siret || '',
  seller_address: wl?.address || '', seller_email: wl?.email || '',
});

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Construit le XML CII d'une facture existante.
 * `inv` est la ligne de la table `invoices`, lignes déjà parsées ou non.
 */
export function construireFacturX(inv0: any, repli: VendeurRepli = {}, origine: FactureOrigine | null = null): FacturXResult {
  const inv = {
    ...inv0,
    seller_name: inv0.seller_name || repli.seller_name,
    seller_siret: inv0.seller_siret || repli.seller_siret,
    seller_address: inv0.seller_address || repli.seller_address,
    seller_email: inv0.seller_email || repli.seller_email,
  };
  const devise = String(inv.currency || 'EUR').trim().toUpperCase();
  const enEuro = devise === 'EUR';
  const lignes: any[] = (() => {
    try {
      const l = typeof inv.lines === 'string' ? JSON.parse(inv.lines) : (inv.lines || []);
      return Array.isArray(l) ? l : [];
    } catch { return []; }
  })();

  const estAvoir = inv.status === 'avoir' || Number(inv.total_ttc) < 0;
  /* 380 = facture commerciale, 381 = avoir. Le montant d'un avoir
     s'exprime en positif, le code de type porte le sens. */
  const typeCode = estAvoir ? 381 : 380;
  const abs = (v: any) => Math.abs(Number(v) || 0).toFixed(2);

  /* Montant de ligne SIGNÉ : une remise (facture) ou un port retenu
     (avoir) est négatif. EN 16931 interdit un prix net négatif (BR-27)
     mais accepte une quantité négative : la ligne garde un prix positif
     et porte le signe sur la quantité. L'ancien Math.abs transformait
     la retenue en montant crédité de plus : lignes ≠ total (BR-CO-10). */
  const totaux = lignes.map(l => r2((Number(l.qty) || 1) * (Number(l.price) || 0)));
  const sommeLignes = r2(totaux.reduce((s, x) => s + x, 0));

  const lignesXml = lignes.map((l, i) => {
    const qte0 = Number(l.qty) || 1;
    const pu = Math.abs(Number(l.price) || 0);
    const qte = totaux[i] < 0 ? -Math.abs(qte0) : Math.abs(qte0);
    const totalLigne = totaux[i].toFixed(2);
    const ref = refLigne(l, totaux[i], estAvoir);
    return `
    <ram:IncludedSupplyChainTradeLineItem>
      <ram:AssociatedDocumentLineDocument>
        <ram:LineID>${i + 1}</ram:LineID>
      </ram:AssociatedDocumentLineDocument>
      <ram:SpecifiedTradeProduct>${ref ? `
        <ram:SellerAssignedID>${ref}</ram:SellerAssignedID>` : ''}
        <ram:Name>${esc(l.desc || l.name || 'Article')}</ram:Name>
      </ram:SpecifiedTradeProduct>
      <ram:SpecifiedLineTradeAgreement>
        <ram:NetPriceProductTradePrice>
          <ram:ChargeAmount>${pu.toFixed(2)}</ram:ChargeAmount>
        </ram:NetPriceProductTradePrice>
      </ram:SpecifiedLineTradeAgreement>
      <ram:SpecifiedLineTradeDelivery>
        <ram:BilledQuantity unitCode="C62">${qte}</ram:BilledQuantity>
      </ram:SpecifiedLineTradeDelivery>
      <ram:SpecifiedLineTradeSettlement>
        <ram:ApplicableTradeTax>
          <ram:TypeCode>VAT</ram:TypeCode>
          <ram:CategoryCode>E</ram:CategoryCode>
          <ram:RateApplicablePercent>0</ram:RateApplicablePercent>
        </ram:ApplicableTradeTax>
        <ram:SpecifiedTradeSettlementLineMonetarySummation>
          <ram:LineTotalAmount>${totalLigne}</ram:LineTotalAmount>
        </ram:SpecifiedTradeSettlementLineMonetarySummation>
      </ram:SpecifiedLineTradeSettlement>
    </ram:IncludedSupplyChainTradeLineItem>`;
  }).join('');

  const totalHt = abs(inv.total_ht);
  const totalTtc = abs(inv.total_ttc);

  /* Lignes ≠ total : facture émise avant la ligne de remise (code promo
     porté par la commande). L'écart devient une remise de pied (BG-20),
     un surplus une charge (BG-21) : BT-109 = BT-106 − BT-107 + BT-108. */
  const ecart = r2(sommeLignes - Number(totalHt));
  const pied = (montant: number, charge: boolean) => `
      <ram:SpecifiedTradeAllowanceCharge>
        <ram:ChargeIndicator><udt:Indicator>${charge ? 'true' : 'false'}</udt:Indicator></ram:ChargeIndicator>
        <ram:ActualAmount>${montant.toFixed(2)}</ram:ActualAmount>
        <ram:Reason>${charge ? 'Ajustement' : 'Remise'}</ram:Reason>
        <ram:CategoryTradeTax>
          <ram:TypeCode>VAT</ram:TypeCode>
          <ram:CategoryCode>E</ram:CategoryCode>
          <ram:RateApplicablePercent>0</ram:RateApplicablePercent>
        </ram:CategoryTradeTax>
      </ram:SpecifiedTradeAllowanceCharge>`;
  const remisePied = ecart >= 0.01 ? ecart : 0;
  const chargePied = ecart <= -0.01 ? -ecart : 0;
  /* Payée : le montant dû est 0, donc tout a été prépayé — sinon
     BR-CO-16 (dû = total − prépayé) échoue sur chaque facture du site. */
  const payee = inv.status === 'paid';

  /* Hors EUR : la contre-valeur figée sur la facture, à titre informatif
     (le livre des recettes, lui, est tenu en EUR). */
  const noteContreValeur = !enEuro && inv.total_ttc_eur != null ? `
    <ram:IncludedNote>
      <ram:Content>${esc(`Contre-valeur : ${abs(inv.total_ttc_eur)} EUR (1 ${devise} = ${Number(inv.fx_rate_eur).toFixed(6)} EUR, ${inv.fx_source === 'bce' ? 'taux BCE' : 'taux Stripe'} du ${inv.fx_date || inv.date}) — valeur informative, montants légaux en EUR au livre des recettes`)}</ram:Content>
    </ram:IncludedNote>` : '';
  /* Séquence CII : TaxCurrencyCode (BT-6) PRÉCÈDE InvoiceCurrencyCode (BT-5). */
  const devisesXml = enEuro
    ? `<ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>`
    : `<ram:TaxCurrencyCode>EUR</ram:TaxCurrencyCode>
      <ram:InvoiceCurrencyCode>${esc(devise)}</ram:InvoiceCurrencyCode>`;
  /* BR-53 : BT-6 présent ⇒ total TVA aussi en devise de comptabilisation. */
  const tvaTotalXml = enEuro
    ? `<ram:TaxTotalAmount currencyID="EUR">0.00</ram:TaxTotalAmount>`
    : `<ram:TaxTotalAmount currencyID="${esc(devise)}">0.00</ram:TaxTotalAmount>
        <ram:TaxTotalAmount currencyID="EUR">0.00</ram:TaxTotalAmount>`;

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice
  xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"
  xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100"
  xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100"
  xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
  <rsm:ExchangedDocumentContext>
    <ram:GuidelineSpecifiedDocumentContextParameter>
      <ram:ID>urn:cen.eu:en16931:2017</ram:ID>
    </ram:GuidelineSpecifiedDocumentContextParameter>
  </rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>
    <ram:ID>${esc(inv.number)}</ram:ID>
    <ram:TypeCode>${typeCode}</ram:TypeCode>
    <ram:IssueDateTime>
      <udt:DateTimeString format="102">${dateCII(inv.date)}</udt:DateTimeString>
    </ram:IssueDateTime>
    <ram:IncludedNote>
      <ram:Content>${esc(inv.legal_mention || 'TVA non applicable, art. 293 B du CGI')}</ram:Content>
    </ram:IncludedNote>${noteContreValeur}
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>${lignesXml}
    <ram:ApplicableHeaderTradeAgreement>
      <ram:SellerTradeParty>
        <ram:ID schemeID="0002">${sirenDe(inv.seller_siret)}</ram:ID>
        <ram:Name>${esc(inv.seller_name || '')}</ram:Name>
        <ram:SpecifiedLegalOrganization>
          <ram:ID schemeID="0002">${sirenDe(inv.seller_siret)}</ram:ID>
        </ram:SpecifiedLegalOrganization>
        <ram:PostalTradeAddress>
          <ram:LineOne>${esc(inv.seller_address || '')}</ram:LineOne>
          <ram:CountryID>FR</ram:CountryID>
        </ram:PostalTradeAddress>
        ${inv.seller_email ? `<ram:URIUniversalCommunication><ram:URIID schemeID="EM">${esc(inv.seller_email)}</ram:URIID></ram:URIUniversalCommunication>` : ''}
      </ram:SellerTradeParty>
      <ram:BuyerTradeParty>
        <ram:Name>${esc(inv.client_name || 'Client')}</ram:Name>${inv.client_email ? `
        <ram:DefinedTradeContact>
          <ram:EmailURIUniversalCommunication><ram:URIID>${esc(inv.client_email)}</ram:URIID></ram:EmailURIUniversalCommunication>
        </ram:DefinedTradeContact>` : ''}
        ${adresseXml(inv.client_address, paysAcheteur(inv))}
        ${inv.client_email ? `<ram:URIUniversalCommunication><ram:URIID schemeID="EM">${esc(inv.client_email)}</ram:URIID></ram:URIUniversalCommunication>` : ''}
      </ram:BuyerTradeParty>
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeDelivery/>
    <ram:ApplicableHeaderTradeSettlement>
      ${devisesXml}
      <ram:ApplicableTradeTax>
        <ram:CalculatedAmount>0.00</ram:CalculatedAmount>
        <ram:TypeCode>VAT</ram:TypeCode>
        <ram:ExemptionReason>TVA non applicable, art. 293 B du CGI</ram:ExemptionReason>
        <ram:BasisAmount>${totalHt}</ram:BasisAmount>
        <ram:CategoryCode>E</ram:CategoryCode>
        <ram:ExemptionReasonCode>VATEX-FR-FRANCHISE</ram:ExemptionReasonCode>
        <ram:RateApplicablePercent>0</ram:RateApplicablePercent>
      </ram:ApplicableTradeTax>${remisePied ? pied(remisePied, false) : ''}${chargePied ? pied(chargePied, true) : ''}
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>${sommeLignes.toFixed(2)}</ram:LineTotalAmount>${chargePied ? `
        <ram:ChargeTotalAmount>${chargePied.toFixed(2)}</ram:ChargeTotalAmount>` : ''}${remisePied ? `
        <ram:AllowanceTotalAmount>${remisePied.toFixed(2)}</ram:AllowanceTotalAmount>` : ''}
        <ram:TaxBasisTotalAmount>${totalHt}</ram:TaxBasisTotalAmount>
        ${tvaTotalXml}
        <ram:GrandTotalAmount>${totalTtc}</ram:GrandTotalAmount>${payee ? `
        <ram:TotalPrepaidAmount>${totalTtc}</ram:TotalPrepaidAmount>` : ''}
        <ram:DuePayableAmount>${payee ? '0.00' : totalTtc}</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>${estAvoir && origine?.number ? `
      <ram:InvoiceReferencedDocument>
        <ram:IssuerAssignedID>${esc(origine.number)}</ram:IssuerAssignedID>${origine.date ? `
        <ram:FormattedIssueDateTime>
          <qdt:DateTimeString format="102">${dateCII(origine.date)}</qdt:DateTimeString>
        </ram:FormattedIssueDateTime>` : ''}
      </ram:InvoiceReferencedDocument>` : ''}
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;

  return { xml, filename: 'factur-x.xml' };
}

/** Facture d'origine d'un avoir : celle que cite la note (« Avoir sur
 *  FAC-… », « Annulation de la facture FAC-… »), sinon la première
 *  facture de la même commande. La note d'abord : l'avoir qui annule une
 *  facture en double vise la seconde facture, pas la première. Rien pour
 *  une facture, ni si on ne la retrouve pas. */
export async function factureOrigineDe(inv: any): Promise<FactureOrigine | null> {
  if (!(inv?.status === 'avoir' || Number(inv?.total_ttc) < 0)) return null;
  const cite = String(inv.note || '').match(/FAC-\d{4}-\d+/)?.[0];
  if (cite) {
    const { data } = await supabaseAdmin.from('invoices').select('number, date').eq('number', cite).maybeSingle();
    if (data?.number || !inv.order_id) return { number: cite, date: data?.date ?? null };
  }
  if (inv.order_id) {
    const { data } = await supabaseAdmin.from('invoices')
      .select('number, date').eq('order_id', inv.order_id).neq('status', 'avoir')
      .like('number', 'FAC-%').order('created_at', { ascending: true }).limit(1).maybeSingle();
    if (data?.number) return { number: data.number, date: data.date };
  }
  return null;
}

/** Charge la facture et construit son XML — utilisé par la route et le PDF. */
export async function facturXDe(invoiceId: string): Promise<FacturXResult | null> {
  const { data: inv } = await supabaseAdmin
    .from('invoices').select('*').eq('id', invoiceId).maybeSingle();
  if (!inv) return null;
  /* Repli vendeur : la config de la boutique qui a émis la facture.
     Une lecture ratée donne un repli vide, comme avant. */
  const codeFac = inv.boutique_id ?? BOUTIQUE_DEFAUT;
  /* Une seule entreprise : à défaut de config propre, l'identité commune. */
  const cfg = (await configBoutique(codeFac, '*').catch(() => null))
    ?? (codeFac !== BOUTIQUE_DEFAUT ? await configBoutique(BOUTIQUE_DEFAUT, '*').catch(() => null) : null);
  return construireFacturX(inv, vendeurDeConfig(cfg), await factureOrigineDe(inv).catch(() => null));
}
