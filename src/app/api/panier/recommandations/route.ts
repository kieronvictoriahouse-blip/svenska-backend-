import { NextResponse } from 'next/server';
import { boutiqueDeRequete, configBoutique } from '@/lib/boutique';
import { lireCatalogueOffres, recetteOffresAutorisee, recetteTransportOffresAutorisee } from '@/lib/conversion/catalogue-offres';
import { chargerDevis } from '@/lib/conversion/charger-devis';
import { CorpsTropGrand, corpsJson } from '@/lib/conversion/corps-devis';
import { lireDemandeDevis } from '@/lib/conversion/devis-public';
import { chercherOffresContextuelles, type ContexteTransportOffres } from '@/lib/conversion/offres-recette';
import { destinationOffres, lireTransportOffres } from '@/lib/conversion/transport-offres';
import { lireTarifTransportOffres } from '@/lib/logspher';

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
  if (!corps || typeof corps !== 'object' || Array.isArray(corps)) return reponse(VIDE, 400);
  const { livraison, ...panier } = corps as Record<string, unknown>;
  const demande = lireDemandeDevis(panier);
  const transportDemande = livraison === undefined ? null : lireTransportOffres(livraison);
  if (livraison !== undefined && (!transportDemande || transportDemande.mode !== demande?.delivery_mode)) return reponse(VIDE, 400);
  if (!demande) return reponse(VIDE, 400);

  try {
    const at = new Date();
    const catalogue = lireCatalogueOffres(JSON.parse(process.env.CONVERSION_CATALOGUE_OFFRES || 'null'), at);
    if (!catalogue) return reponse(VIDE);
    const boutique = boutiqueDeRequete(req);
    let contexte: ContexteTransportOffres | undefined;
    if (transportDemande && demande.country && catalogue.devise === 'EUR' && catalogue.boutique === boutique &&
        recetteTransportOffresAutorisee(process.env)) {
      const destination = destinationOffres(transportDemande, boutique, demande.country, process.env.CONVERSION_TRANSPORT_PREUVE_CLE, at);
      const colis = catalogue.colisParMode[transportDemande.mode];
      if (destination && colis) {
        contexte = {
          mode: transportDemande.mode, colis,
          async verifierTarif(poids) {
            const fiche = await configBoutique(boutique, 'address');
            return typeof fiche?.address === 'string'
              ? lireTarifTransportOffres(destination, fiche.address, poids, at) : null;
          },
        };
      }
    }
    return reponse(await chercherOffresContextuelles(demande, boutique, at, catalogue, chargerDevis, contexte));
  } catch {
    // Une indisponibilité du catalogue ou du devis laisse le parcours normal navigable.
    return reponse(VIDE);
  }
}
