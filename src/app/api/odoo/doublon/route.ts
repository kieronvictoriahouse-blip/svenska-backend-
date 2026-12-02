import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { adminOuConnecteur } from '@/lib/odoo/acces';
import { dateParis, nextSequentialNumber } from '@/lib/invoice-utils';
import { toutLire } from '@/lib/finance/tout-lire';
import { normDevise } from '@/lib/devise';
import { BOUTIQUE_DEFAUT } from '@/lib/boutique';
import { logSystemEvent } from '@/lib/system-events';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* Facture émise EN DOUBLE : une seconde facture pour une commande déjà
   facturée (ancien bug : après un avoir, la facture de la commande était
   recréée). Le client n'a payé qu'une fois. Une facture émise ne se
   supprime pas (art. 242 nonies A CGI) : on l'annule par un avoir du
   même montant, SANS remboursement, sans e-mail au client. L'avoir part
   ensuite à Odoo comme les autres. */

const round2 = (n: unknown) => Math.round((Number(n) || 0) * 100) / 100;
const PREFIXE_ANNULATION = 'Annulation de la facture';

type Doublon = { facture: any; premiere: any; annulee: boolean };

async function doublons(): Promise<Doublon[]> {
  const pieces = await toutLire<any>(() => supabaseAdmin.from('invoices')
    .select('id, number, date, status, total_ttc, order_id, note, created_at')
    .not('order_id', 'is', null)
    .order('created_at', { ascending: true }).order('id', { ascending: true }));
  const parCommande = new Map<string, any[]>();
  const annulees = new Set<string>();
  for (const p of pieces) {
    if (p.status === 'avoir') {
      const cite = String(p.note || '').match(new RegExp(`^${PREFIXE_ANNULATION} (FAC-\\d{4}-\\d+)`))?.[1];
      if (cite) annulees.add(cite);
      continue;
    }
    if (['cancelled', 'draft'].includes(p.status) || !String(p.number || '').startsWith('FAC-')) continue;
    const liste = parCommande.get(p.order_id) || [];
    liste.push(p);
    parCommande.set(p.order_id, liste);
  }
  const res: Doublon[] = [];
  parCommande.forEach(liste => {
    for (const f of liste.slice(1)) res.push({ facture: f, premiere: liste[0], annulee: annulees.has(f.number) });
  });
  return res;
}

// Liste des factures en double (et si elles sont déjà annulées).
export async function GET(req: NextRequest) {
  if (!await adminOuConnecteur(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  try {
    const liste = await doublons();
    return NextResponse.json({
      doublons: liste.map(d => ({
        numero: d.facture.number, date: d.facture.date, montant: round2(d.facture.total_ttc),
        deja_facturee_par: d.premiere.number, annulee: d.annulee,
      })),
    });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || String(e) }, { status: 500 });
  }
}

// Annule UNE facture en double par un avoir du même montant : { numero: 'FAC-AAAA-NNNN' }.
export async function POST(req: NextRequest) {
  if (!await adminOuConnecteur(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  const numero = String(body?.numero || '').trim();
  if (!/^FAC-\d{4}-\d+$/.test(numero)) return NextResponse.json({ error: 'Numéro de facture invalide' }, { status: 400 });

  try {
    // Seule une facture reconnue comme doublon peut être annulée ici.
    const cas = (await doublons()).find(d => d.facture.number === numero);
    if (!cas) return NextResponse.json({ error: `${numero} n’est pas une facture en double (aucune facture antérieure pour sa commande).` }, { status: 422 });
    if (cas.annulee) return NextResponse.json({ error: `${numero} est déjà annulée par un avoir.` }, { status: 409 });

    const { data: f, error: errF } = await supabaseAdmin.from('invoices').select('*').eq('id', cas.facture.id).single();
    if (errF || !f) return NextResponse.json({ error: 'Facture introuvable' }, { status: 404 });
    if (normDevise(f.currency) !== 'EUR') {
      return NextResponse.json({ error: 'Facture hors EUR : son avoir demande une contre-valeur, à passer à la main.' }, { status: 422 });
    }
    const total = round2(f.total_ttc);
    if (!(total > 0)) return NextResponse.json({ error: 'Montant de facture invalide' }, { status: 422 });
    const { data: cmd } = await supabaseAdmin.from('orders').select('order_number').eq('id', f.order_id).maybeSingle();

    // Mêmes lignes que la facture annulée ; le total de l'avoir en est l'opposé.
    let lignes: any[] = [];
    try { lignes = typeof f.lines === 'string' ? JSON.parse(f.lines) : (f.lines || []); } catch { lignes = []; }
    if (!Array.isArray(lignes) || !lignes.length) lignes = [{ desc: `Annulation de ${numero}`, qty: 1, price: total, tva: 0 }];
    const somme = round2(lignes.reduce((s, l) => s + (Number(l?.qty) || 1) * (Number(l?.price) || 0), 0));
    if (Math.abs(somme - total) > 0.005) lignes.push({ desc: 'Ajustement', qty: 1, price: round2(total - somme), tva: 0 });

    const jour = dateParis();
    const note = `${PREFIXE_ANNULATION} ${numero} émise en double`
      + ` (commande ${cmd?.order_number || '—'}, déjà facturée par ${cas.premiere.number}) — aucun remboursement`;
    const avoir = {
      date: jour,
      status: 'avoir',
      client_name: f.client_name || '',
      client_address: f.client_address || '',
      client_email: f.client_email || '',
      lines: JSON.stringify(lignes),
      total_ht: -total, total_tva: 0, total_ttc: -total,
      note,
      order_id: f.order_id,
      legal_mention: f.legal_mention || '',
      seller_name: f.seller_name || '',
      seller_siret: f.seller_siret || '',
      seller_address: f.seller_address || '',
      seller_email: f.seller_email || '',
      seller_phone: f.seller_phone || '',
      ...(f.boutique_id && f.boutique_id !== BOUTIQUE_DEFAUT ? { boutique_id: f.boutique_id } : {}),
    };

    // Numéro séquentiel côté serveur ; un numéro pris entre-temps → on retente.
    let cree: any = null, erreur: any = null;
    for (let essai = 0; essai < 3 && !cree; essai++) {
      const res = await supabaseAdmin.from('invoices')
        .insert({ ...avoir, number: await nextSequentialNumber(`AV-${jour.slice(0, 4)}-`) }).select().single();
      if (res.data) { cree = res.data; break; }
      erreur = res.error;
      if (!/duplicate|unique/i.test(String(res.error?.message))) break;
    }
    if (!cree) return NextResponse.json({ error: erreur?.message || 'Avoir non créé' }, { status: 500 });

    const { scellerFacture } = await import('@/lib/facture-integrite');
    await scellerFacture(cree.id).catch(() => {});
    await logSystemEvent({
      source: 'odoo', level: 'info', message: `Facture en double ${numero} annulée par l’avoir ${cree.number}`,
      orderNumber: cmd?.order_number, context: { montant: total, deja_facturee_par: cas.premiere.number },
    });
    return NextResponse.json({ ok: true, facture: numero, avoir: cree.number, montant: -total, date: jour });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || String(e) }, { status: 500 });
  }
}
