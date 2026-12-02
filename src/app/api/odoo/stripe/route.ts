import { NextRequest, NextResponse } from 'next/server';
import { adminOuConnecteur } from '@/lib/odoo/acces';
import { stripeConfigured } from '@/lib/finance/stripe-payout';
import { lignesReleve, lireMouvementsStripe } from '@/lib/odoo/stripe-mouvements';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/* Mouvements Stripe d'une période, avec leur commande et leur pièce,
   et les lignes de relevé qu'en tire le connecteur (lib/odoo/stripe-
   mouvements). GET ?depuis=AAAA-MM-JJ&jusqua=AAAA-MM-JJ (jusqua exclu,
   31 jours au plus). Lecture seule, côté Stripe comme côté base. */

const valide = (s: string | null) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);

export async function GET(req: NextRequest) {
  if (!await adminOuConnecteur(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  if (!stripeConfigured()) return NextResponse.json({ error: 'Stripe non configuré' }, { status: 503 });
  const depuis = req.nextUrl.searchParams.get('depuis');
  const jusqua = req.nextUrl.searchParams.get('jusqua');
  if (!valide(depuis) || !valide(jusqua) || jusqua! <= depuis!) {
    return NextResponse.json({ error: 'depuis et jusqua (AAAA-MM-JJ) requis' }, { status: 400 });
  }
  if ((Date.parse(jusqua!) - Date.parse(depuis!)) / 86400000 > 31) {
    return NextResponse.json({ error: '31 jours au plus par appel' }, { status: 400 });
  }
  try {
    const mouvements = await lireMouvementsStripe(depuis!, jusqua!);
    const { lignes, ignores } = await lignesReleve(mouvements);
    return NextResponse.json({ depuis, jusqua, mouvements, lignes, ignores });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || String(e) }, { status: 500 });
  }
}
