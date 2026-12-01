import { NextRequest, NextResponse } from 'next/server';
import { adminOuConnecteur } from '@/lib/odoo/acces';
import { envoyerLot } from '@/lib/odoo/envoi';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/* Envoie le prochain lot de pièces vers Odoo. Appelé par le cron
   quotidien (Bearer CRON_SECRET), par le bouton « Envoyer maintenant »
   du back-office et par la tâche Claude (jeton du connecteur), qui
   rappellent tant qu'il en reste. */
export async function POST(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  const cronOk = !!cronSecret && req.headers.get('authorization') === `Bearer ${cronSecret}`;
  if (!cronOk && !await adminOuConnecteur(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const limite = Math.min(40, Math.max(1, Number(body?.limite) || 15));
  try {
    return NextResponse.json(await envoyerLot(limite, 45000));
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || String(e) }, { status: 500 });
  }
}
