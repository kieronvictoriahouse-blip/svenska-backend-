import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { jetonRetourValide, lireConfigOdoo, noterPassageRetour } from '@/lib/odoo/config';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* ═══════════════════════════════════════════════════════════════
   RETOUR ODOO → BACK-OFFICE

   L'abonnement Odoo gratuit n'a pas d'API : c'est une tâche Claude,
   connectée à Odoo, qui fait le trajet retour. Elle lit ici ce qu'il
   faut vérifier (GET), cherche ces pièces dans Odoo, puis renvoie ce
   qu'elle a trouvé (POST) : état des pièces envoyées et factures
   fournisseurs présentes dans Odoo.

   Accès par jeton (Bearer), généré dans Comptabilité → Odoo. Les
   données reçues sont validées champ par champ : elles viennent d'un
   agent, pas d'un humain du back-office.
   ═══════════════════════════════════════════════════════════════ */

async function autorise(req: NextRequest) {
  const h = req.headers.get('authorization') || '';
  return h.startsWith('Bearer ') && await jetonRetourValide(h.slice(7).trim());
}

export async function GET(req: NextRequest) {
  if (!await autorise(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const cfg = await lireConfigOdoo();
  /* À vérifier : tout ce qui est parti et qu'Odoo n'a pas encore
     confirmé ET soldé. Une pièce confirmée et payée ne bouge plus. */
  const { data, error } = await supabaseAdmin.from('odoo_envois')
    .select('type_piece, numero, date_piece, montant, envoye_le, odoo_id, odoo_numero, odoo_etat, odoo_paiement')
    .eq('statut', 'envoye')
    .or('odoo_id.is.null,odoo_etat.is.null,odoo_etat.neq.posted,odoo_paiement.is.null,odoo_paiement.not.in.(paid,reversed)')
    .order('date_piece', { ascending: true }).limit(400);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({
    odoo_url: cfg.url,
    depuis: cfg.depuis,
    dernier_retour: cfg.dernierRetour,
    a_verifier: data || [],
  });
}

const txt = (v: any, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : null) || null;
const date = (v: any) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const horodatage = (v: any) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
const montant = (v: any) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Math.round(Number(v) * 100) / 100 : null);
const entier = (v: any) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null);
const parmi = <T extends string>(v: any, autorises: readonly T[]): T | null => (autorises.includes(v) ? v : null);

const ETATS = ['draft', 'posted', 'cancel'] as const;
const PAIEMENTS = ['not_paid', 'in_payment', 'paid', 'partial', 'reversed', 'blocked', 'invoicing_legacy'] as const;
const ORIGINES = ['plateforme', 'email', 'manuel', 'back-office'] as const;

export async function POST(req: NextRequest) {
  if (!await autorise(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Corps JSON attendu' }, { status: 400 });
  const pieces: any[] = Array.isArray(body.pieces) ? body.pieces.slice(0, 500) : [];
  const fournisseurs: any[] = Array.isArray(body.fournisseurs) ? body.fournisseurs.slice(0, 500) : [];
  const vu = new Date().toISOString();

  let piecesMaj = 0;
  const rejets: string[] = [];
  for (const p of pieces) {
    const type = parmi(p?.type_piece, ['facture', 'avoir', 'achat'] as const);
    const numero = txt(p?.numero, 40);
    if (!type || !numero) { rejets.push(`pièce sans type ou numéro : ${JSON.stringify(p).slice(0, 80)}`); continue; }
    const { data, error } = await supabaseAdmin.from('odoo_envois').update({
      odoo_id: entier(p.odoo_id),
      odoo_numero: txt(p.odoo_numero, 60),
      odoo_etat: parmi(p.odoo_etat, ETATS),
      odoo_paiement: parmi(p.odoo_paiement, PAIEMENTS),
      odoo_anomalie: txt(p.anomalie, 500),
      odoo_vu_le: vu,
      updated_at: vu,
    }).eq('type_piece', type).eq('numero', numero).eq('statut', 'envoye').select('id');
    if (error) rejets.push(`${numero} : ${error.message}`);
    else if (!data?.length) rejets.push(`${numero} : aucune pièce envoyée à ce numéro`);
    else piecesMaj++;
  }

  const lignes = fournisseurs.map(f => ({
    odoo_id: entier(f?.odoo_id),
    type_piece: parmi(f?.type_piece, ['facture', 'avoir'] as const) || 'facture',
    fournisseur: txt(f?.fournisseur),
    fournisseur_siren: txt(f?.fournisseur_siren, 20),
    numero: txt(f?.numero, 80),
    odoo_numero: txt(f?.odoo_numero, 80),
    date_facture: date(f?.date_facture),
    echeance: date(f?.echeance),
    montant: montant(f?.montant),
    devise: (txt(f?.devise, 3) || 'EUR').toUpperCase(),
    montant_eur: montant(f?.montant_eur),
    etat: parmi(f?.etat, ETATS),
    paiement: parmi(f?.paiement, PAIEMENTS),
    origine: parmi(f?.origine, ORIGINES),
    recu_le: horodatage(f?.recu_le),
    maj_le: vu,
  })).filter(f => {
    if (!f.odoo_id) rejets.push('facture fournisseur sans odoo_id');
    return !!f.odoo_id;
  });
  if (lignes.length) {
    const { error } = await supabaseAdmin.from('odoo_factures_fournisseurs').upsert(lignes, { onConflict: 'odoo_id' });
    if (error) return NextResponse.json({ error: error.message, piecesMaj, rejets }, { status: 500 });
  }

  await noterPassageRetour();
  return NextResponse.json({ ok: true, piecesMaj, fournisseurs: lignes.length, rejets });
}
