import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { donneesEcranMarche } from '@/lib/growth/marche/api';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* Croissance → Marché (MIE) : opportunités ouvertes, état des sources,
   imports Trends, sujets à confirmer. Lecture seule. */
export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  try {
    return NextResponse.json(await donneesEcranMarche(boutiqueDeRequete(req)));
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Lecture impossible' }, { status: 500 });
  }
}
