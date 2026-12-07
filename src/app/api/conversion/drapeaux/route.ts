import { NextResponse } from 'next/server';
import { etatVitrine } from '@/lib/conversion/interrupteurs';

export const dynamic = 'force-dynamic';

/* Route publique lue par la vitrine : l'interrupteur commercial de chaque
   fonction de vitrine (achat direct, racheter…), en booléens seulement.
   La vitrine ne montre une fonction que si son propre drapeau SD_SITE
   (clé technique) ET ce booléen sont vrais. Erreur = tout à faux. */

const ENTETES = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Cache-Control': 'public, max-age=60, s-maxage=60',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: ENTETES });
}

export async function GET() {
  let fonctions: Record<string, boolean> = {};
  try { fonctions = await etatVitrine(); } catch { fonctions = {}; }
  return NextResponse.json({ version: 1, fonctions }, { headers: ENTETES });
}
