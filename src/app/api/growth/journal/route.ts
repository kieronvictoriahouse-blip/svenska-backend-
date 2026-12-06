import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { lireJournal } from '@/lib/growth/admin';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* Croissance : journal d'activité, du plus récent au plus ancien.
   ?avant=<id> pour la page suivante, ?limite=100. */
export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const q = req.nextUrl.searchParams;
  try {
    const evenements = await lireJournal(boutiqueDeRequete(req), {
      avant: Number(q.get('avant')) || undefined,
      limite: Number(q.get('limite')) || undefined,
    });
    return NextResponse.json({ evenements });
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}
