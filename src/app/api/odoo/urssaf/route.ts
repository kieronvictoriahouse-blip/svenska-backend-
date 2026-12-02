import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { adminOuConnecteur } from '@/lib/odoo/acces';
import { toutLire } from '@/lib/finance/tout-lire';

export const dynamic = 'force-dynamic';

/* ═══════════════════════════════════════════════════════════════
   CHIFFRES DE LA DÉCLARATION URSSAF (micro-entreprise, vente de
   marchandises, franchise de TVA)

   GET ?mois=AAAA-MM ou ?trimestre=AAAA-T1..T4. Le chiffre d'affaires
   déclaré est celui ENCAISSÉ sur la période (livre des recettes :
   ventes moins remboursements, hors écritures personnelles), arrondi à
   l'euro comme sur le site de l'Urssaf. Lecture seule : la déclaration
   et le paiement restent faits par la représentante légale.

   Taux 2026 : cotisations 12,3 % (6,2 % avec l'ACRE à 50 %, créations
   d'avant le 1er juillet 2026), formation professionnelle 0,1 %,
   versement libératoire facultatif 1 %.
   ═══════════════════════════════════════════════════════════════ */

const TAUX = { cotisations: 0.123, cotisationsAcre: 0.062, cfp: 0.001, versementLiberatoire: 0.01 };
const r2 = (n: number) => Math.round(n * 100) / 100;
const finDeMois = (annee: number, mois: number) => new Date(Date.UTC(annee, mois, 0)).toISOString().slice(0, 10);

export async function GET(req: NextRequest) {
  if (!await adminOuConnecteur(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const mois = req.nextUrl.searchParams.get('mois');
  const trimestre = req.nextUrl.searchParams.get('trimestre');
  let debut: string, fin: string, libelle: string, echeance: string;
  if (mois && /^\d{4}-(0[1-9]|1[0-2])$/.test(mois)) {
    const [a, m] = mois.split('-').map(Number);
    debut = `${mois}-01`; fin = finDeMois(a, m); libelle = mois;
    echeance = m === 12 ? finDeMois(a + 1, 1) : finDeMois(a, m + 1);
  } else if (trimestre && /^\d{4}-T[1-4]$/.test(trimestre)) {
    const a = Number(trimestre.slice(0, 4)); const t = Number(trimestre.slice(-1));
    debut = `${a}-${String(t * 3 - 2).padStart(2, '0')}-01`; fin = finDeMois(a, t * 3); libelle = trimestre;
    echeance = t === 4 ? finDeMois(a + 1, 1) : finDeMois(a, t * 3 + 1);
  } else {
    return NextResponse.json({ error: 'mois=AAAA-MM ou trimestre=AAAA-T1..T4 requis' }, { status: 400 });
  }

  const recettes = await toutLire<any>(() => supabaseAdmin.from('accounting_entries')
    .select('amount, is_personal, reference_type').eq('type', 'income').gte('date', debut).lte('date', fin)
    .order('date').order('id'));
  const retenues = recettes.filter(e => !e.is_personal);
  const ca = r2(retenues.reduce((s, e) => s + Number(e.amount), 0));
  const declare = Math.round(ca);
  const remboursements = r2(retenues.filter(e => e.reference_type === 'refund').reduce((s, e) => s + Number(e.amount), 0));
  const cfp = r2(declare * TAUX.cfp);
  return NextResponse.json({
    periode: libelle, debut, fin, echeance,
    chiffre_affaires: ca, chiffre_affaires_a_declarer: declare, dont_remboursements: remboursements,
    ecritures: retenues.length,
    a_payer: {
      sans_acre: r2(r2(declare * TAUX.cotisations) + cfp),
      avec_acre: r2(r2(declare * TAUX.cotisationsAcre) + cfp),
      formation_professionnelle: cfp,
      versement_liberatoire_si_choisi: r2(declare * TAUX.versementLiberatoire),
    },
    taux: TAUX,
  });
}
