import { NextResponse } from 'next/server';
import { boutiqueDeRequete } from '@/lib/boutique';
import { lireCatalogueOffres, recetteOffresAutorisee } from '@/lib/conversion/catalogue-offres';
import { chargerDevis } from '@/lib/conversion/charger-devis';
import { CorpsTropGrand, corpsJson } from '@/lib/conversion/corps-devis';
import { lireDemandeDevis } from '@/lib/conversion/devis-public';
import { chercherOffresContextuelles } from '@/lib/conversion/offres-recette';

export const dynamic = 'force-dynamic';

const ENTETES = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Boutique',
  'Cache-Control': 'no-store',
};
const VIDE = { quote_id: null, offers: [] };

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: ENTETES });
}

export async function POST(req: Request) {
  const reponse = (data: unknown, status = 200) => NextResponse.json(data, { headers: ENTETES, status });
  if (!recetteOffresAutorisee(process.env)) return reponse(VIDE);

  let corps: unknown;
  try {
    corps = await corpsJson(req);
  } catch (error) {
    return reponse(VIDE, error instanceof CorpsTropGrand ? 413 : 400);
  }
  const demande = lireDemandeDevis(corps);
  if (!demande) return reponse(VIDE, 400);

  try {
    const at = new Date();
    const catalogue = lireCatalogueOffres(JSON.parse(process.env.CONVERSION_CATALOGUE_OFFRES || 'null'), at);
    if (!catalogue) return reponse(VIDE);
    return reponse(await chercherOffresContextuelles(demande, boutiqueDeRequete(req), at, catalogue, chargerDevis));
  } catch {
    // Une indisponibilité du catalogue ou du devis laisse le parcours normal navigable.
    return reponse(VIDE);
  }
}
