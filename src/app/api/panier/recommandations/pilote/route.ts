import { NextResponse } from 'next/server';
import { boutiqueDeRequete } from '@/lib/boutique';
import { lireCatalogueOffres, recetteOffresAutorisee } from '@/lib/conversion/catalogue-offres';
import { chargerDevis } from '@/lib/conversion/charger-devis';
import { porteeOffreCheckoutRecette } from '@/lib/conversion/checkout-offres-recette';
import { CorpsTropGrand, corpsJson } from '@/lib/conversion/corps-devis';
import { lireDemandeDevis } from '@/lib/conversion/devis-public';
import { commandeDepuisDevis, evaluerRentabilite } from '@/lib/conversion/garde-fou-rentabilite';
import { chargerSourcesRentabilite } from '@/lib/conversion/garde-fou-sources';
import { contributionBasse, devisComparable } from '@/lib/conversion/offres-recette';
import { lireDemandePiloteRecette, lirePiloteOffresRecette, verifierPreuvePiloteRecette } from '@/lib/conversion/pilote-offres-recette';
import { affecterOffreRecette, reserverOffreRecette } from '@/lib/conversion/reservations-offres';

export const dynamic = 'force-dynamic';

const ENTETES = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Boutique',
  'Cache-Control': 'no-store',
};
const OFFRE = 'concession-fictive';

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: ENTETES });
}

export async function POST(req: Request) {
  const etat = (valeur: string, status = 200) => NextResponse.json({ etat: valeur }, { status, headers: ENTETES });
  if (!recetteOffresAutorisee(process.env)) return etat('indisponible', 404);

  let corps: unknown;
  try {
    corps = await corpsJson(req);
  } catch (error) {
    return etat('invalide', error instanceof CorpsTropGrand ? 413 : 400);
  }
  const action = lireDemandePiloteRecette(corps);
  const devis = action && lireDemandeDevis(action.devis);
  if (!action || !devis) return etat('invalide', 400);

  try {
    const boutique = boutiqueDeRequete(req);
    const at = new Date();
    const catalogue = lireCatalogueOffres(JSON.parse(process.env.CONVERSION_CATALOGUE_OFFRES || 'null'), at);
    const pilote = lirePiloteOffresRecette(JSON.parse(process.env.CONVERSION_PILOTE_OFFRES || 'null'));
    if (!pilote) return etat('indisponible', 404);
    if (!verifierPreuvePiloteRecette(process.env.CONVERSION_AFFECTATION_CLE || '', boutique, pilote.version, action.cartId, action.jeton, action.preuve, at)) {
      return etat('choix_non_verifie', 403);
    }
    if (!catalogue || catalogue.boutique !== boutique || catalogue.devise !== pilote.devise || catalogue.version !== pilote.version) {
      return etat('indisponible', 404);
    }
    if (devis.promo_code || devis.items.some(ligne => ligne.gift)) return etat('non_eligible');

    const base = await chargerDevis(devis, boutique, at);
    if (!base.ok || base.quote.quote_id !== action.quoteId) return etat('devis_modifie', 409);
    const avant = devisComparable(base);
    if (!avant || avant.mode !== 'pickup' || avant.devise !== pilote.devise) return etat('non_eligible');

    const scenario = await chargerDevis(
      { ...devis, promo_code: 'RECETTE-FICTIVE' }, boutique, at, { promoRecetteMinor: pilote.engagementMinor },
    );
    const apres = scenario.ok ? devisComparable(scenario) : null;
    if (!scenario.ok || !apres || apres.mode !== avant.mode || apres.pays !== avant.pays ||
        apres.shippingMinor !== avant.shippingMinor || avant.totalMinor - apres.totalMinor !== pilote.engagementMinor) {
      return etat('non_eligible');
    }
    const basse = contributionBasse(scenario, catalogue);
    if (basse.minor === null || basse.minor < Math.max(catalogue.plancherMinor, pilote.plancherContributionMinor)) {
      return etat('non_eligible');
    }
    /* Garde-fou de rentabilité (§ 4) : la commande APRÈS l'offre, jugée
       avec les coûts réels de Supply et le plancher du titulaire. Il
       s'ajoute au contrôle du catalogue, il ne le remplace pas : les deux
       doivent dire oui. Une source illisible refuse (catch plus bas). */
    const hypothese = commandeDepuisDevis(scenario.quote);
    const verdict = hypothese && evaluerRentabilite(hypothese, await chargerSourcesRentabilite(boutique, at));
    if (!verdict || !verdict.ok) return etat('non_eligible');
    const contributionRetenue = Math.min(basse.minor, verdict.contributionMinor);

    if (action.phase === 'affecter') {
      const assignation = await affecterOffreRecette({
        boutique, regle: pilote, jeton: action.jeton, cartId: action.cartId, consentementRecette: true,
      });
      if (!assignation) return etat('indisponible');
      return NextResponse.json({ etat: 'affecte', quote_id: action.quoteId, ...assignation }, { headers: ENTETES });
    }

    if (!action.cleReservation) return etat('invalide', 400);
    const liaisonHash = porteeOffreCheckoutRecette({
      boutique, version: pilote.version, quoteId: action.quoteId, cartId: action.cartId, reservationId: action.cleReservation,
    }, process.env.CONVERSION_AFFECTATION_CLE || '');
    if (!liaisonHash) return etat('invalide', 400);
    const reservation = await reserverOffreRecette({
      boutique, version: pilote.version, jeton: action.jeton, consentementRecette: true,
      cleReservation: action.cleReservation, liaisonHash, idOffre: OFFRE, devise: pilote.devise,
      engagementMinor: pilote.engagementMinor, contributionBasseMinor: contributionRetenue,
    });
    if (reservation !== 'reserved') return etat('non_disponible');

    return NextResponse.json({
      etat: 'reserve_en_recette', quote_id: action.quoteId, reservation_id: action.cleReservation, version: pilote.version,
      offre: { id: OFFRE, devise: apres.devise, totalMinor: apres.totalMinor, remiseMinor: pilote.engagementMinor },
    }, { headers: ENTETES });
  } catch {
    return etat('indisponible');
  }
}
