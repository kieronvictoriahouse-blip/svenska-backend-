import { NextRequest, NextResponse } from 'next/server';
import { boutiquesActives, passage } from '@/lib/growth/orchestrateur';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/* Passage quotidien de la Growth Machine. Toute action réelle reste
   simulée tant que GROWTH_MODE n'est pas « production » ET que le moteur
   concerné n'est pas sorti de simulation dans le back-office. Les tâches
   de calcul suivent le seul réglage de leur moteur. */
export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret) return NextResponse.json({ error: 'CRON_SECRET non configuré' }, { status: 500 });
  if (req.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const bilans = [];
    const boutiques = await boutiquesActives();
    // Le budget de temps du passage est partagé entre les boutiques actives.
    const budgetMs = Math.floor(250_000 / Math.max(1, boutiques.length));
    for (const boutique of boutiques) bilans.push(await passage(boutique, { budgetMs }));
    return NextResponse.json({ ok: true, bilans });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Passage impossible' }, { status: 500 });
  }
}
