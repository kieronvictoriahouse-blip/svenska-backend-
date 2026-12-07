import { NextRequest, NextResponse } from 'next/server';
import { logSystemEvent } from '@/lib/system-events';
import { rafraichirVitrine } from '@/lib/vitrine-rafraichir';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* Reconstruction nocturne de la vitrine : fiches, sitemap et flux Google
   Shopping à jour avant la lecture du flux par Merchant (minuit, Paris).
   Détails : src/lib/vitrine-rafraichir.ts. */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET non configuré' }, { status: 500 });
  if (req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  }
  const r = await rafraichirVitrine(process.env.FRONT_DEPLOY_HOOK_URL, (url, init) => fetch(url, init));
  if (r.statut === 'erreur') {
    await logSystemEvent({ level: 'error', source: 'cron.vitrine', message: `Reconstruction de la vitrine : ${r.raison}` }).catch(() => {});
    return NextResponse.json(r, { status: 502, headers: { 'Cache-Control': 'no-store' } });
  }
  return NextResponse.json(r, { headers: { 'Cache-Control': 'no-store' } });
}
