import { NextRequest, NextResponse } from 'next/server';
import { adminOuConnecteur } from '@/lib/odoo/acces';
import { stripeConfigured } from '@/lib/finance/stripe-payout';
import { envoyerReleveStripe } from '@/lib/odoo/releve-stripe';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/* Relevé Stripe → journal Stripe d'Odoo (lib/odoo/releve-stripe).
   Appelé chaque nuit par le cron (Bearer CRON_SECRET), ou à la main
   (admin, tâche Claude). Corps { essai: true } : relevé vide, pour
   vérifier qu'Odoo l'importe, sans avancer le curseur. */
export async function POST(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  const cronOk = !!cronSecret && req.headers.get('authorization') === `Bearer ${cronSecret}`;
  if (!cronOk && !await adminOuConnecteur(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  if (!stripeConfigured()) return NextResponse.json({ error: 'Stripe non configuré' }, { status: 503 });
  const body = await req.json().catch(() => ({}));
  try {
    return NextResponse.json(await envoyerReleveStripe({ essai: body?.essai === true }));
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || String(e) }, { status: 500 });
  }
}
