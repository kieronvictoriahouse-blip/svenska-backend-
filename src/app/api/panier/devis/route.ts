import { NextRequest, NextResponse } from 'next/server';
import { boutiqueDeRequete } from '@/lib/boutique';
import { chargerDevis } from '@/lib/conversion/charger-devis';
import { CorpsTropGrand, corpsJson } from '@/lib/conversion/corps-devis';
import { lireDemandeDevis } from '@/lib/conversion/devis-public';

export const dynamic = 'force-dynamic';

const ENTETES = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Boutique',
  'Cache-Control': 'no-store',
};
function refus(code: string, status: number, suite: Record<string, unknown> = {}) {
  return NextResponse.json({ code, ...suite }, { status, headers: ENTETES });
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: ENTETES });
}

export async function POST(req: NextRequest) {
  let corps: unknown;
  try {
    corps = await corpsJson(req);
  } catch (error) {
    return error instanceof CorpsTropGrand
      ? refus('QUOTE_REQUEST_TOO_LARGE', 413)
      : refus('INVALID_QUOTE_REQUEST', 400);
  }
  const demande = lireDemandeDevis(corps);
  if (!demande) return refus('INVALID_QUOTE_REQUEST', 400);

  try {
    const resultat = await chargerDevis(demande, boutiqueDeRequete(req), new Date());
    if (!resultat.ok) return refus(resultat.code, resultat.status, resultat.details);
    return NextResponse.json(resultat.quote, { headers: ENTETES });
  } catch {
    // Aucun détail de requête, identifiant, code promotionnel ou message amont ne part dans la réponse.
    return refus('QUOTE_UNAVAILABLE', 503);
  }
}
