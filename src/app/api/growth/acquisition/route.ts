import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { boutiqueDeRequete } from '@/lib/boutique';
import { donneesEcranAcquisition } from '@/lib/growth/moteurs/seo/api';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* Croissance → Acquisition (moteurs SEO et SHP) : Search Console,
   Google Shopping, GA4, couverture de l'index, propositions ouvertes et
   contrat SEO de la MIE. Lecture seule. */
export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  try {
    return NextResponse.json(await donneesEcranAcquisition(boutiqueDeRequete(req)));
  } catch (e: any) {
    return NextResponse.json({ error: e?.message || 'Lecture impossible' }, { status: 500 });
  }
}
