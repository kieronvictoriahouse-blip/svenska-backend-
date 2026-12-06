import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { etatCroissance } from '@/lib/growth/admin';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* Croissance : vue d'ensemble (moteurs, arrêts, budgets, politiques,
   sources, tâches, alertes, file d'actions). Lecture seule. */
export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  try {
    return NextResponse.json(await etatCroissance(boutiqueDeRequete(req)));
  } catch (e: any) {
    return NextResponse.json({ error: String(e?.message || e) }, { status: 500 });
  }
}
