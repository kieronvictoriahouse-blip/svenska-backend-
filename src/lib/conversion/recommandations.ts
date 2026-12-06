import type { Ajustement } from '../panier-dispo';
import type { MontantJustifie } from './contribution';
import type { ArticleDevis, TotauxDevis } from './devis';

type MotifRecommandation = 'recette' | 'remplacement' | 'quantite' | 'association';

export type DevisComparable = Pick<TotauxDevis, 'mode' | 'pays' | 'totalMinor'
  | 'portBaseMinor' | 'supplementFraisMinor' | 'shippingMinor'> & {
  devise: string;
  status: 'firm' | 'estimate';
  /** Colis et destination vérifiés pour un montant indicatif. */
  transportVerifie?: true;
  contientFrais: boolean;
  /** Date englobant les précommandes et le délai supplémentaire éventuel. */
  expeditionLe: string | null;
};

type EvaluationPanier = {
  devis: DevisComparable | null;
  /** Après bons, cadeaux et livraison. Les coûts estimés sont validés en borne haute par l'appelant. */
  contributionBasse: MontantJustifie;
};

export type CandidatRecommandation = EvaluationPanier & {
  id: string;
  motif: MotifRecommandation;
  /** Rang éditorial positif, par intention exprimée, du moins au plus pertinent. */
  pertinence: number;
  ajouter: readonly ArticleDevis[];
  retirer?: readonly ArticleDevis[];
  controles: {
    /** Résultat de verifierPanier sur le panier complet simulé, lots et quantités partagées compris. */
    ajustements: readonly Ajustement[];
    offreEligible: boolean;
    colisCompatible: boolean;
  } | null;
  /** Dépense supplémentaire imputable au pilote, déjà comprise dans la contribution basse. */
  engagementMinor: number;
};

export type ContexteRecommandation = {
  panier: EvaluationPanier;
  actif: boolean;
  budgetClientMinor?: number | null;
  plancherContributionMinor: number;
  pilote?: {
    autorise: boolean;
    budgetRestantMinor: number;
    plafondParPanierMinor: number;
  } | null;
};

type Recommandation = {
  choix: {
    id: string;
    motif: MotifRecommandation;
    ajouter: readonly ArticleDevis[];
    retirer: readonly ArticleDevis[];
    devise: string;
    totalLivreMinor: number;
    economieLivreeMinor: number;
    surcoutLivreMinor: number;
    portBaseMinor: number;
    supplementFraisMinor: number;
    expeditionLe: string | null;
  };
  /** Réservé au serveur. Pour un pilote, vérifier le bras et réserver atomiquement avant toute exposition. */
  decisionInterne: {
    pertinence: number;
    contributionBasseMinor: number;
    deltaContributionBasseMinor: number | null;
    engagementMinor: number;
    reservationPiloteRequise: boolean;
  };
};

const montantPositifOuNul = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;

function contributionChiffree(contribution: MontantJustifie): number | null {
  return (contribution.etat === 'realized' || contribution.etat === 'estimated') &&
    Number.isSafeInteger(contribution.minor) && typeof contribution.source === 'string' &&
    contribution.source.trim() !== '' ? contribution.minor : null;
}

function devisCertain(devis: DevisComparable | null): devis is DevisComparable {
  return devis !== null && (devis.status === 'firm' ||
    (devis.transportVerifie === true && (devis.mode === 'mondial_relay' || devis.mode === 'domicile_frais'))) &&
    montantPositifOuNul(devis.totalMinor) &&
    montantPositifOuNul(devis.portBaseMinor) && montantPositifOuNul(devis.supplementFraisMinor) &&
    montantPositifOuNul(devis.shippingMinor) &&
    devis.portBaseMinor + devis.supplementFraisMinor === devis.shippingMinor &&
    devis.shippingMinor <= devis.totalMinor;
}

function memePromesseLivraison(avant: DevisComparable, apres: DevisComparable): boolean {
  return avant.devise === apres.devise && avant.mode === apres.mode && avant.pays === apres.pays &&
    avant.contientFrais === apres.contientFrais && avant.expeditionLe === apres.expeditionLe;
}

function engagementAdmissible(engagementMinor: number, pilote: ContexteRecommandation['pilote']): boolean {
  if (!montantPositifOuNul(engagementMinor)) return false;
  return engagementMinor === 0 || (pilote?.autorise === true &&
    montantPositifOuNul(pilote.budgetRestantMinor) && montantPositifOuNul(pilote.plafondParPanierMinor) &&
    engagementMinor <= pilote.budgetRestantMinor && engagementMinor <= pilote.plafondParPanierMinor);
}

/**
 * Classe des paniers déjà cotés et vérifiés. Une panne ou un devis incertain ne produit aucun choix de secours.
 * Une baisse de contribution par rapport au panier initial n'annule pas une option rentable.
 */
export function recommanderPanier(
  contexte: ContexteRecommandation,
  candidats: readonly CandidatRecommandation[],
): Recommandation[] {
  const avant = contexte.panier.devis;
  const { budgetClientMinor, plancherContributionMinor, pilote } = contexte;
  if (contexte.actif !== true || !devisCertain(avant) || !montantPositifOuNul(plancherContributionMinor) ||
      (budgetClientMinor != null && !montantPositifOuNul(budgetClientMinor))) return [];

  const contributionAvant = contributionChiffree(contexte.panier.contributionBasse);
  const nombreParId = new Map<string, number>();
  for (const candidat of candidats) {
    nombreParId.set(candidat.id, (nombreParId.get(candidat.id) ?? 0) + 1);
  }

  const admissibles: Recommandation[] = [];
  for (const candidat of candidats) {
    const { id, motif, pertinence, ajouter, retirer = [], controles, engagementMinor } = candidat;
    const apres = candidat.devis;
    if (!id || nombreParId.get(id) !== 1 || !montantPositifOuNul(pertinence) || pertinence === 0 ||
        ajouter.length < 1 || ajouter.length > 2 || controles?.offreEligible !== true ||
        controles.colisCompatible !== true || controles.ajustements.length > 0 ||
        !devisCertain(apres) || !memePromesseLivraison(avant, apres) ||
        (budgetClientMinor != null && apres.totalMinor > budgetClientMinor) ||
        !engagementAdmissible(engagementMinor, pilote)) continue;

    const contributionApres = contributionChiffree(candidat.contributionBasse);
    if (contributionApres === null || contributionApres <= 0 ||
        contributionApres < plancherContributionMinor) continue;
    const delta = contributionAvant === null ? null : contributionApres - contributionAvant;

    admissibles.push({
      choix: {
        id, motif, ajouter, retirer, devise: apres.devise, totalLivreMinor: apres.totalMinor,
        economieLivreeMinor: Math.max(0, avant.totalMinor - apres.totalMinor),
        surcoutLivreMinor: Math.max(0, apres.totalMinor - avant.totalMinor),
        portBaseMinor: apres.portBaseMinor, supplementFraisMinor: apres.supplementFraisMinor,
        expeditionLe: apres.expeditionLe,
      },
      decisionInterne: {
        pertinence,
        contributionBasseMinor: contributionApres,
        deltaContributionBasseMinor: Number.isSafeInteger(delta) ? delta : null,
        engagementMinor,
        reservationPiloteRequise: engagementMinor > 0,
      },
    });
  }

  return admissibles.sort((a, b) =>
    b.decisionInterne.pertinence - a.decisionInterne.pertinence ||
    a.choix.totalLivreMinor - b.choix.totalLivreMinor ||
    (a.choix.id < b.choix.id ? -1 : a.choix.id > b.choix.id ? 1 : 0)
  ).slice(0, 2);
}
