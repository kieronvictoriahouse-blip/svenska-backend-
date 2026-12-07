import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { lancerDetection } from '@/lib/growth/marche/taches';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/* Recalcul immédiat des opportunités MIE (sans attendre le lundi), sur
   les points déjà collectés. Propose seulement : aucune action n'est
   exécutée, rien ne sort du schéma growth. */
export async function POST(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  try {
    return NextResponse.json({ ok: true, ...(await lancerDetection(boutiqueDeRequete(req), new Date())) });
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Détection impossible' }, { status: 500 });
  }
}
