import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { jourParis } from '@/lib/growth/cadence';
import { donneesEcranRedaction } from '@/lib/growth/moteurs/redaction/api';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* Croissance → Rédaction : rapport du jour, calendrier éditorial, liste
   des brouillons d'un statut (sans leur texte), tâches et enveloppe IA.
   Lecture seule. */
export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  try {
    const statut = req.nextUrl.searchParams.get('statut') || 'brouillon';
    return NextResponse.json(await donneesEcranRedaction(boutiqueDeRequete(req), jourParis(new Date()), statut));
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Lecture impossible' }, { status: 500 });
  }
}
