import { supabaseAdmin } from '@/lib/supabase';
import { sendEmail } from '@/lib/email-send';
import { getWlConfig } from '@/lib/mailer';
import { dateParis } from '@/lib/invoice-utils';
import { logSystemEvent } from '@/lib/system-events';
import { lireConfigOdoo } from './config';
import { lignesReleve, lireMouvementsStripe, soldeStripeAu, type LigneReleve } from './stripe-mouvements';

/* ═══════════════════════════════════════════════════════════════
   RELEVÉ STRIPE QUOTIDIEN → JOURNAL « STRIPE » D'ODOO

   Chaque nuit, le back-office envoie à l'adresse d'import du journal
   Stripe d'Odoo un relevé bancaire au format ISO 20022 (CAMT.053) des
   mouvements Stripe depuis le dernier envoi. Odoo l'importe comme un
   relevé de banque, puis lettre chaque encaissement avec sa facture
   (numéro dans le libellé), les frais sur 627800 et les virements sur
   le compte de virements internes. Rien à faire à la main.

   Curseur : company_settings.odoo_stripe_jusqua (jour exclu du dernier
   relevé envoyé). Il n'avance qu'une fois le relevé parti. La reprise
   2026 a été chargée jusqu'au 2 décembre inclus : départ au 3.
   ═══════════════════════════════════════════════════════════════ */

const CLE_CURSEUR = 'odoo_stripe_jusqua';
const DEPART = '2026-12-03';
const r2 = (n: number) => Math.round(n * 100) / 100;
const esc = (s: any) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const montantCamt = (n: number) => Math.abs(n).toFixed(2);
const plusJours = (jour: string, n: number) => new Date(Date.parse(`${jour}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

export function construireCamt(p: { id: string; depuis: string; jusqua: string; ouverture: number; lignes: LigneReleve[] }): string {
  const cloture = r2(p.ouverture + p.lignes.reduce((s, l) => s + l.montant, 0));
  const dernierJour = plusJours(p.jusqua, -1) < p.depuis ? p.depuis : plusJours(p.jusqua, -1);
  const solde = (code: string, montant: number, jour: string) => `
      <Bal>
        <Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp>
        <Amt Ccy="EUR">${montantCamt(montant)}</Amt>
        <CdtDbtInd>${montant < 0 ? 'DBIT' : 'CRDT'}</CdtDbtInd>
        <Dt><Dt>${jour}</Dt></Dt>
      </Bal>`;
  const entrees = p.lignes.map(l => {
    const credit = l.montant >= 0;
    const partie = l.partenaire
      ? `<RltdPties><${credit ? 'Dbtr' : 'Cdtr'}><Nm>${esc(l.partenaire)}</Nm></${credit ? 'Dbtr' : 'Cdtr'}></RltdPties>` : '';
    return `
      <Ntry>
        <Amt Ccy="EUR">${montantCamt(l.montant)}</Amt>
        <CdtDbtInd>${credit ? 'CRDT' : 'DBIT'}</CdtDbtInd>
        <Sts>BOOK</Sts>
        <BookgDt><Dt>${l.date}</Dt></BookgDt>
        <ValDt><Dt>${l.date}</Dt></ValDt>
        <AcctSvcrRef>${esc(l.ref)}</AcctSvcrRef>
        <BkTxCd><Prtry><Cd>STRIPE</Cd></Prtry></BkTxCd>
        <NtryDtls><TxDtls>
          <Refs><AcctSvcrRef>${esc(l.ref)}</AcctSvcrRef><EndToEndId>${esc(l.ref)}</EndToEndId></Refs>
          ${partie}
          <RmtInf><Ustrd>${esc(l.libelle)}</Ustrd></RmtInf>
        </TxDtls></NtryDtls>
        <AddtlNtryInf>${esc(l.libelle)}</AddtlNtryInf>
      </Ntry>`;
  }).join('');
  const maintenant = new Date().toISOString().slice(0, 19);
  return `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02">
  <BkToCstmrStmt>
    <GrpHdr><MsgId>${esc(p.id)}</MsgId><CreDtTm>${maintenant}</CreDtTm></GrpHdr>
    <Stmt>
      <Id>${esc(p.id)}</Id>
      <ElctrncSeqNb>${p.depuis.replace(/-/g, '')}</ElctrncSeqNb>
      <CreDtTm>${maintenant}</CreDtTm>
      <FrToDt><FrDtTm>${p.depuis}T00:00:00</FrDtTm><ToDtTm>${dernierJour}T23:59:59</ToDtTm></FrToDt>
      <Acct><Id><Othr><Id>STRIPE</Id></Othr></Id><Ccy>EUR</Ccy><Nm>Solde Stripe</Nm></Acct>${solde('OPBD', p.ouverture, p.depuis)}${solde('CLBD', cloture, dernierJour)}${entrees}
    </Stmt>
  </BkToCstmrStmt>
</Document>`;
}

export type BilanReleve = { envoye: boolean; message: string; depuis?: string; jusqua?: string; lignes?: number; ignores?: string[] };

/** Envoie le relevé des jours écoulés depuis le dernier envoi (31 jours
 *  au plus par relevé). `essai` : relevé vide, pour vérifier l'import,
 *  sans toucher au curseur. */
export async function envoyerReleveStripe({ essai = false } = {}): Promise<BilanReleve> {
  const cfg = await lireConfigOdoo();
  if (!cfg.actif) return { envoye: false, message: 'Connecteur Odoo désactivé' };
  if (!cfg.aliasStripe) return { envoye: false, message: 'Adresse d’import du journal Stripe non renseignée' };

  const { data: c } = await supabaseAdmin.from('company_settings').select('value').eq('key', CLE_CURSEUR).maybeSingle();
  const depuis = /^\d{4}-\d{2}-\d{2}$/.test(String(c?.value || '')) ? String(c!.value) : DEPART;
  const aujourdhui = dateParis();
  const jusqua = essai ? depuis : (plusJours(depuis, 31) < aujourdhui ? plusJours(depuis, 31) : aujourdhui);
  if (!essai && jusqua <= depuis) return { envoye: false, message: 'Rien de nouveau : relevé à jour', depuis };

  const ouverture = await soldeStripeAu(depuis);
  const { lignes, ignores } = essai ? { lignes: [], ignores: [] } : await lignesReleve(await lireMouvementsStripe(depuis, jusqua));
  const id = `STRIPE-${depuis.replace(/-/g, '')}-${jusqua.replace(/-/g, '')}${essai ? '-ESSAI' : ''}`;
  const xml = construireCamt({ id, depuis, jusqua: essai ? plusJours(depuis, 1) : jusqua, ouverture, lignes });

  const wl = await getWlConfig();
  const from = wl.smtp_from || process.env.SMTP_FROM || process.env.RESEND_FROM || '';
  try {
    await sendEmail({
      from, to: cfg.aliasStripe,
      subject: essai ? 'Relevé Stripe — essai d’import' : `Relevé Stripe du ${depuis} au ${plusJours(jusqua, -1)}`,
      html: `<p>Relevé Stripe (CAMT.053) envoyé automatiquement par le back-office : ${lignes.length} mouvement(s).</p>`,
      attachments: [{ filename: `${id.toLowerCase()}.xml`, content: Buffer.from(xml, 'utf8') }],
    }, wl);
  } catch (e: any) {
    await logSystemEvent({ source: 'odoo-releve-stripe', message: 'Relevé Stripe non envoyé à Odoo', error: e, context: { depuis, jusqua } });
    return { envoye: false, message: e?.message || String(e), depuis, jusqua };
  }
  if (!essai) {
    await supabaseAdmin.from('company_settings').upsert({ key: CLE_CURSEUR, value: jusqua }, { onConflict: 'key' });
  }
  return { envoye: true, message: essai ? 'Relevé d’essai envoyé' : 'Relevé envoyé', depuis, jusqua, lignes: lignes.length, ignores };
}
