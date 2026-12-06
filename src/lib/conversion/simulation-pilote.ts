import { createHmac } from 'node:crypto';
import type { calculerContribution } from './contribution';

const POINTS_DE_BASE = 10_000;

export type ReglePiloteSimulation = {
  version: string;
  devise: string;
  partTemoinPb: number;
  plancherContributionMinor: number;
  plafondPanierMinor: number;
  budgetPeriodeMinor: number;
};

type AffectationPilote = {
  version: string;
  bras: 'temoin' | 'traitement';
};

type ContributionPilote = Pick<ReturnType<typeof calculerContribution>, 'devise' | 'etat' | 'contributionMinor'>;

const montantPositifOuNul = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const tauxValide = (taux: number) => montantPositifOuNul(taux) && taux <= POINTS_DE_BASE;

function regleValide(regle: ReglePiloteSimulation): boolean {
  return typeof regle.version === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/.test(regle.version) &&
    typeof regle.devise === 'string' && /^[A-Z]{3}$/.test(regle.devise) &&
    tauxValide(regle.partTemoinPb) && regle.partTemoinPb > 0 && regle.partTemoinPb < POINTS_DE_BASE &&
    montantPositifOuNul(regle.plancherContributionMinor) && montantPositifOuNul(regle.plafondPanierMinor) &&
    montantPositifOuNul(regle.budgetPeriodeMinor);
}

function contributionChiffree(contribution: ContributionPilote, devise: string): number | null {
  const { etat, contributionMinor } = contribution;
  return contribution.devise === devise && (etat === 'realized' || etat === 'estimated') &&
    contributionMinor !== null && Number.isSafeInteger(contributionMinor) ? contributionMinor : null;
}

function groupeValide(affectation: AffectationPilote, version: string): boolean {
  return affectation.version === version && (affectation.bras === 'temoin' || affectation.bras === 'traitement');
}

/** L'appelant fournit un jeton de panier dédié au pilote et une éventuelle affectation antérieure vérifiée. */
export function simulerAffectationPilote(
  regle: ReglePiloteSimulation,
  entree: {
    jeton: string;
    cleAffectation: Uint8Array;
    affectationExistante?: AffectationPilote | null;
  },
): AffectationPilote | null {
  if (!regleValide(regle)) return null;
  const { jeton, cleAffectation, affectationExistante } = entree;
  if (affectationExistante) return groupeValide(affectationExistante, regle.version) ? affectationExistante : null;
  if (!/^[a-zA-Z0-9_-]{22,128}$/.test(jeton) || cleAffectation.byteLength < 32) return null;

  const hash = createHmac('sha256', cleAffectation)
    .update(JSON.stringify(['swedish-cravings:conversion:pilote:v1', regle.version, jeton]))
    .digest();
  const tranchePb = Math.floor(hash.readUInt32BE(0) * POINTS_DE_BASE / 2 ** 32);
  return { version: regle.version, bras: tranchePb < regle.partTemoinPb ? 'temoin' : 'traitement' };
}

/**
 * Compare une concession hypothétique aux plafonds sans modifier les compteurs.
 * Les deux compteurs incluent les montants réservés et consommés, comptés une seule fois.
 */
export function simulerEngagementPilote(
  regle: ReglePiloteSimulation,
  entree: {
    affectation: AffectationPilote;
    eligibiliteConfirmee: boolean;
    contributionBasseAvecOffre: ContributionPilote;
    engagementMinor: number;
    engagePanierMinor: number;
    engagePeriodeMinor: number;
  },
) {
  const { affectation, contributionBasseAvecOffre, engagementMinor, engagePanierMinor, engagePeriodeMinor } = entree;
  if (!regleValide(regle) || !groupeValide(affectation, regle.version) ||
      ![engagementMinor, engagePanierMinor, engagePeriodeMinor].every(montantPositifOuNul) ||
      engagePanierMinor > engagePeriodeMinor) return { etat: 'bloque', motif: 'donnees_invalides' } as const;
  if (affectation.bras === 'temoin' || entree.eligibiliteConfirmee !== true) {
    return { etat: 'bloque', motif: 'hors_traitement' } as const;
  }
  const contribution = contributionChiffree(contributionBasseAvecOffre, regle.devise);
  if (contribution === null || contribution <= 0 || contribution < regle.plancherContributionMinor) {
    return { etat: 'bloque', motif: 'plancher_contribution' } as const;
  }
  if (engagementMinor > regle.plafondPanierMinor - engagePanierMinor) {
    return { etat: 'bloque', motif: 'plafond_panier' } as const;
  }
  if (engagementMinor > regle.budgetPeriodeMinor - engagePeriodeMinor) {
    return { etat: 'bloque', motif: 'budget_periode' } as const;
  }
  return {
    etat: 'admissible_en_simulation',
    engagePanierProjeteMinor: engagePanierMinor + engagementMinor,
    engagePeriodeProjeteMinor: engagePeriodeMinor + engagementMinor,
  } as const;
}

/** Les deux taux ont pour dénominateur tous les paniers assignés, y compris les paniers non exposés. */
export function projeterContributionPilote(
  regle: ReglePiloteSimulation,
  hypotheses: {
    tauxTemoinPb: number;
    tauxTraitementPb: number;
    sansOffre: ContributionPilote;
    avecOffre: ContributionPilote;
    coutSpecifiqueTraitementParPanierMinor: number;
  },
) {
  const { tauxTemoinPb, tauxTraitementPb, sansOffre, avecOffre, coutSpecifiqueTraitementParPanierMinor } = hypotheses;
  if (!regleValide(regle) || !tauxValide(tauxTemoinPb) || !tauxValide(tauxTraitementPb) ||
      !montantPositifOuNul(coutSpecifiqueTraitementParPanierMinor)) return null;
  const m0 = contributionChiffree(sansOffre, regle.devise);
  const m1 = contributionChiffree(avecOffre, regle.devise);
  if (m0 === null || m1 === null) return null;

  const temoin = tauxTemoinPb * m0;
  const traitementBrut = tauxTraitementPb * m1;
  const coutTraitement = coutSpecifiqueTraitementParPanierMinor * POINTS_DE_BASE;
  const traitement = traitementBrut - coutTraitement;
  const difference = traitement - temoin;
  const differenceCommandeSpontaneeMinor = m1 - m0;
  const cible = temoin + coutTraitement;
  if (![temoin, traitementBrut, coutTraitement, traitement, difference, differenceCommandeSpontaneeMinor, cible]
    .every(Number.isSafeInteger)) return null;

  const estimationTaux = m1 > 0 ? Math.max(0, Math.ceil(cible / m1)) : null;
  const tauxEquilibre = estimationTaux !== null && estimationTaux * m1 < cible ? estimationTaux + 1 : estimationTaux;
  return {
    devise: regle.devise,
    differenceCommandeSpontaneeMinor,
    contributionCommandeRecupereeMinor: m1,
    contributionTemoinParPanierMinor: temoin / POINTS_DE_BASE,
    contributionTraitementParPanierMinor: traitement / POINTS_DE_BASE,
    differenceParPanierAssigneMinor: difference / POINTS_DE_BASE,
    tauxTraitementEquilibrePb: tauxEquilibre !== null && tauxEquilibre <= POINTS_DE_BASE ? tauxEquilibre : null,
  };
}
