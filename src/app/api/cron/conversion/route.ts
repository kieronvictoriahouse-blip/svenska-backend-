import { NextRequest, NextResponse } from 'next/server';
import { traiterTravauxPaiement, verifierSessionsEchues } from '@/lib/conversion/travaux-paiement';
import { purgerReprisesExpirees } from '@/lib/conversion/reprise-stockage';

export const dynamic = 'force-dynamic';
export const maxDuration = 180;

export async function POST(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== 'Bearer ' + secret) {
    return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  }
  const reprise = process.env.CONVERSION_CART_RECOVERY_MODE;
  const repriseActive = reprise === 'test' || reprise === 'live';
  if (process.env.CONVERSION_PAYMENT_WORKER !== '1' && !repriseActive) return NextResponse.json({ ok: true, disabled: true });

  const isTest = process.env.CONVERSION_RECIPE_MODE === '1';
  try {
    const sessions = await verifierSessionsEchues(isTest);
    const jobs = await traiterTravauxPaiement(isTest);
    const reprisesPurgees = repriseActive && (!isTest || reprise === 'test')
      ? await purgerReprisesExpirees(reprise === 'test') : 0;
    const ok = !jobs.unavailable && sessions.erreurs === 0 && jobs.review === 0;
    return NextResponse.json({ ok, sessions, jobs, reprisesPurgees }, { status: ok ? 200 : 502 });
  } catch {
    return NextResponse.json({ ok: false, code: 'CONVERSION_WORK_UNAVAILABLE' }, { status: 503 });
  }
}
