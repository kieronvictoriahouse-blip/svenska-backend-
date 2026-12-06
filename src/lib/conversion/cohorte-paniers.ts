import { versMinor } from '../devise';
import { calculerContribution, type EntreeContribution, type MontantJustifie, type MouvementContribution } from './contribution';

type Decimal = number | string | null;
export type LigneCohorte = {
  cart_id: string;
  cart_created_at: string | null;
  attempt_id: string | null;
  attempt_status: string | null;
  order_id: string | null;
  order_status: string | null;
  exclude_from_stats: boolean | null;
  scope_conflict: boolean;
  session_rapprochee: boolean;
  order_currency: string | null;
  delivery_mode: string | null;
  refunded_amount: Decimal;
  transport_cost_real: Decimal;
  packaging_cost: Decimal;
  stripe_fee_eur: Decimal;
  stripe_fee_verified: boolean;
  capture_currency: string | null;
  capture_amount: Decimal;
  taxe_facture: Decimal;
  pmp_marchandises_minor: Decimal;
  pmp_cadeaux_minor: Decimal;
  couts_justifies: EntreeContribution['couts'] | null;
  remboursements_rapproches: MouvementContribution[] | null;
};

const PAYES = new Set(['paid', 'confirmed', 'preparing', 'partial', 'shipped', 'delivered', 'refunded']);
const OUVERTS = new Set(['creating', 'open', 'pending', 'reconciliation']);
const MATURE_APRES_JOURS = 30;
const JOUR_MS = 86_400_000;

function montantStocke(valeur: Decimal, devise?: string): number | null {
  if (valeur === null || (typeof valeur === 'string' && !/^\d+(?:\.\d+)?$/.test(valeur))) return null;
  const nombre = Number(valeur);
  const minor = devise ? versMinor(nombre, devise) : nombre;
  return Number.isSafeInteger(minor) && minor >= 0 ? minor : null;
}

function source(minor: number | null, provenance: string, etat: 'estimated' | 'realized' = 'realized'): MontantJustifie {
  return minor === null ? { etat: 'missing', minor: null } : { etat, minor, source: provenance };
}

function contributionCohorte(commande: LigneCohorte) {
  const devise = commande.order_currency;
  if (!devise || devise !== commande.capture_currency) return null;
  const capture = montantStocke(commande.capture_amount, devise);
  const cumulRembourse = montantStocke(commande.refunded_amount, devise);
  if (capture === null || capture === 0 || cumulRembourse === null ||
      (commande.order_status === 'refunded' && cumulRembourse === 0)) return null;
  const transport = montantStocke(commande.transport_cost_real, devise);
  const emballage = montantStocke(commande.packaging_cost, devise);
  const remboursements = commande.remboursements_rapproches ?? [];
  // Le snapshot stocke uniquement des mouvements Stripe de remboursement rapprocheables.
  if (!Array.isArray(remboursements) || remboursements.some((mouvement) => mouvement?.type !== 'refund')) return null;

  const couts: EntreeContribution['couts'] = {
    creditRetourStock: source(cumulRembourse === 0 ? 0 : null, 'aucun_remboursement_rapproche', 'estimated'),
    // Transport, emballage et frais Stripe sont comptabilisés en EUR dans les sources opérationnelles.
    ...(devise === 'EUR' && {
      marchandises: source(montantStocke(commande.pmp_marchandises_minor), 'pmp_fige_au_paiement', 'estimated'),
      cadeaux: source(montantStocke(commande.pmp_cadeaux_minor), 'pmp_fige_au_paiement', 'estimated'),
      transport: source(transport || (commande.delivery_mode === 'pickup' ? 0 : null), 'transport_commande'),
      emballage: source(emballage || null, 'emballage_commande'),
      fraisPaiement: source(commande.stripe_fee_verified && cumulRembourse === 0
        ? montantStocke(commande.stripe_fee_eur, devise) : null, 'balance_stripe'),
    }),
    ...commande.couts_justifies,
  };
  return calculerContribution({
    devise, tentativeWebRattachee: true, encaissementInitialMinor: capture,
    remboursementsAttendusMinor: cumulRembourse, taxeInitialeMinor: montantStocke(commande.taxe_facture, devise),
    couts, mouvements: [{ type: 'capture', etat: 'settled', reference: 'checkout:' + commande.attempt_id, devise, minor: capture },
      ...remboursements],
  });
}

function mesurerContributions(
  contributions: ReturnType<typeof contributionCohorte>[], matures: number, deviseSansVente?: string,
) {
  const deviseUnique = new Set(contributions.flatMap((c) => c ? [c.devise] : []));
  const devise = deviseUnique.size === 1 ? contributions.find((c) => c !== null)?.devise ?? null
    : contributions.length === 0 && deviseSansVente && /^[A-Z]{3}$/.test(deviseSansVente) ? deviseSansVente : null;
  const items = contributions.filter((c) => c !== null);
  const connue = items.filter((c) => c.contributionMinor !== null);
  const enEstimation = connue.filter((c) => c.etat === 'estimated').length;
  const manquante = contributions.length - connue.length;
  const somme = connue.reduce((total, c) => total + c.contributionMinor!, 0);
  const montantMinor = devise && matures && !manquante && Number.isSafeInteger(somme) ? somme : null;
  return {
    devise, montantMinor, paniersCouverts: connue.length, paniersCouvertsEstimes: enEstimation, paniersAvecCoutsManquants: manquante,
    contributionParPanierMinor: montantMinor === null ? null : montantMinor / matures,
    etat: montantMinor === null ? 'indisponible' as const : enEstimation ? 'estimee' as const : 'realisee' as const,
  };
}

export function synthetiserCohortePaniers(lignes: readonly LigneCohorte[], maintenant: Date, deviseSansVente?: string) {
  const paniers = new Map<string, LigneCohorte[]>();
  const sansInscription = new Set<string>();
  const finObservation = maintenant.getTime() - MATURE_APRES_JOURS * JOUR_MS;
  for (const ligne of lignes) {
    if (!ligne.cart_created_at) {
      if (!ligne.exclude_from_stats && !ligne.scope_conflict) sansInscription.add(ligne.cart_id);
      continue;
    }
    const panier = paniers.get(ligne.cart_id) ?? [];
    panier.push(ligne);
    paniers.set(ligne.cart_id, panier);
  }

  let exclus = 0;
  let matures = 0;
  let recents = 0;
  let avecTentative = 0;
  let payesRapproches = 0;
  let maturesPayesRapproches = 0;
  let maturesNonResolus = 0;
  let capturesSansCommande = 0;
  let nombreTentatives = 0;
  const contributions: ReturnType<typeof contributionCohorte>[] = [];
  for (const panier of Array.from(paniers.values())) {
    if (panier.some((ligne) => ligne.exclude_from_stats)) {
      exclus++;
      continue;
    }
    const tentatives = panier.filter((ligne) => ligne.attempt_id);
    const payees = tentatives.filter((ligne) => ligne.order_status && PAYES.has(ligne.order_status) &&
      ligne.attempt_status === 'paid' && ligne.session_rapprochee && !ligne.scope_conflict);
    const preuveIncoherente = tentatives.some((ligne) => ligne.scope_conflict ||
      (ligne.attempt_status === 'paid' && !payees.includes(ligne)) ||
      (ligne.order_status && PAYES.has(ligne.order_status) && !payees.includes(ligne)));
    const enCours = tentatives.some((ligne) => ligne.attempt_status && OUVERTS.has(ligne.attempt_status));
    const mature = Date.parse(panier[0].cart_created_at!) <= finObservation;
    avecTentative += Number(tentatives.length > 0);
    nombreTentatives += tentatives.length;
    payesRapproches += Number(payees.length > 0);
    capturesSansCommande += tentatives.filter((ligne) => ligne.attempt_status === 'paid' && !ligne.order_id).length;
    if (!mature) {
      recents++;
      continue;
    }
    matures++;
    maturesPayesRapproches += Number(payees.length > 0);
    if (preuveIncoherente || enCours || payees.length > 1) {
      maturesNonResolus++;
    } else if (payees.length === 1) {
      contributions.push(contributionCohorte(payees[0]));
    }
  }

  const contribution = mesurerContributions(contributions, matures, deviseSansVente);
  const couvertureInscriptionInconnue = sansInscription.size > 0;
  const calculable = maturesNonResolus === 0 && !couvertureInscriptionInconnue;
  return {
    schemaVersion: 1 as const,
    maturationJours: MATURE_APRES_JOURS,
    paniersCrees: paniers.size - exclus,
    paniersExclus: exclus,
    paniersRecents: recents,
    paniersMatures: matures,
    paniersAvecTentative: avecTentative,
    tentatives: nombreTentatives,
    paniersPayesRapproches: payesRapproches,
    paniersMaturesPayesRapproches: maturesPayesRapproches,
    paniersMaturesNonResolus: maturesNonResolus,
    capturesSansCommande,
    paniersAvecTentativeSansInscription: sansInscription.size,
    tauxPayeCohorteMature: calculable && matures ? maturesPayesRapproches / matures : null,
    contribution: calculable ? contribution : {
      ...contribution, montantMinor: null, contributionParPanierMinor: null, etat: 'indisponible' as const,
    },
  };
}
