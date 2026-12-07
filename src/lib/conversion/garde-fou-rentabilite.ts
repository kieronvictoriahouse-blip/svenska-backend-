import { calculerContribution, type MontantJustifie, type PosteContribution } from './contribution';
import { entreeCommande, type CommandeEco, type LigneCommandeEco, type ProduitEco, type ReglagesEco } from '@/lib/supply/rentabilite/economie';

/* ═══════════════════════════════════════════════════════════════
   GARDE-FOU DE RENTABILITÉ DES OFFRES (mission finale § 4)

   « Optimiser la rentabilité, pas simplement le chiffre d'affaires. »
   Une offre (remise, livraison offerte, article ajouté) n'est permise
   que si la commande APRÈS l'offre garde une contribution au-dessus du
   plancher fixé par le titulaire.

   Aucun coût en double, aucun pourcentage fixé à la main :
     - le calcul est celui de Supply et de Conversion (entreeCommande
       puis calculerContribution), appliqué à une commande hypothétique ;
     - prix d'achat, forfaits, taux de cotisations et franchise de TVA
       viennent des mêmes sources que supply.economie_lignes ;
     - transport : quantile 90 % des coûts réels d'étiquette du même mode
       sur 90 jours (au moins 10 envois) ;
     - frais Stripe : droite des moindres carrés sur les frais réels lus
       par Supply (au moins 30 ventes web), relevée du plus grand écart
       observé, donc jamais sous un frais réel de l'échantillon.

   Refus par défaut : un coût inconnu, un échantillon trop petit, un
   plancher non fixé ou une devise autre que l'euro refusent l'offre.
   Le garde-fou ne décide jamais d'allumer une offre : il ne fait que
   dire non.
   ═══════════════════════════════════════════════════════════════ */

export const POINTS_MIN_FRAIS = 30;
export const POINTS_MIN_TRANSPORT = 10;
export const QUANTILE_TRANSPORT = 0.9;

export type FraisStripeEstimes = { fixeMinor: number; taux: number; points: number };
export type TransportEstime = { minor: number; points: number };

export type SourcesRentabilite = {
  devise: 'EUR';
  produits: Map<string, ProduitEco>;
  reglages: ReglagesEco;
  franchiseTva: boolean;
  /** Par mode de livraison (même valeur que orders.delivery_mode). */
  transport: Partial<Record<string, TransportEstime>>;
  frais: FraisStripeEstimes | null;
  /** Plancher de contribution avant acquisition, en centimes : null = non fixé, tout est refusé. */
  plancherMinor: number | null;
  /** Taux de contribution minimal (contribution / encaissement), facultatif. */
  tauxMin: number | null;
};

export type CommandeHypothetique = {
  devise: string;
  mode: string;
  totalMinor: number;
  portMinor: number;
  lignes: LigneCommandeEco[];
};

export type MotifRefus = 'devise' | 'taxe_inconnue' | 'couts_manquants' | 'plancher_non_fixe' | 'sous_plancher' | 'sous_taux';

export type VerdictRentabilite =
  | { ok: true; contributionMinor: number; taux: number; couts: Record<PosteContribution, MontantJustifie> }
  | { ok: false; motif: MotifRefus; contributionMinor: number | null; manquants: string[] };

/** Quantile haut au rang le plus proche : toujours une valeur réellement observée, jamais interpolée vers le bas. */
export function quantileHaut(valeurs: number[], q: number): number | null {
  const v = valeurs.filter(x => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length || !(q > 0 && q <= 1)) return null;
  return v[Math.min(v.length - 1, Math.ceil(q * v.length) - 1)];
}

/**
 * Frais Stripe ≈ fixe + taux × montant, par moindres carrés sur les ventes
 * réelles. La partie fixe est relevée du plus grand écart positif : pour
 * chaque vente de l'échantillon, l'estimation est ≥ au frais réellement payé.
 */
export function ajusterFraisStripe(points: Array<{ montantMinor: number; fraisMinor: number }>): FraisStripeEstimes | null {
  const p = points.filter(x => Number.isSafeInteger(x.montantMinor) && x.montantMinor > 0 &&
    Number.isSafeInteger(x.fraisMinor) && x.fraisMinor >= 0);
  if (p.length < POINTS_MIN_FRAIS) return null;
  const n = p.length;
  const mx = p.reduce((s, x) => s + x.montantMinor, 0) / n;
  const my = p.reduce((s, x) => s + x.fraisMinor, 0) / n;
  let sxx = 0;
  let sxy = 0;
  for (const x of p) {
    sxx += (x.montantMinor - mx) ** 2;
    sxy += (x.montantMinor - mx) * (x.fraisMinor - my);
  }
  if (!(sxx > 0)) return null;
  const taux = sxy / sxx;
  // Un taux négatif ou absurde trahit un échantillon faux (remboursements, devises) : refus.
  if (!(taux >= 0 && taux < 0.2)) return null;
  const base = my - taux * mx;
  const ecartMax = Math.max(0, ...p.map(x => x.fraisMinor - (base + taux * x.montantMinor)));
  return { fixeMinor: Math.max(0, Math.ceil(base + ecartMax)), taux, points: n };
}

/** Transport par mode : quantile 90 % des coûts réels positifs, au moins 10 envois par mode. */
export function transportParMode(envois: Array<{ mode: string | null; coutMinor: number | null }>): Partial<Record<string, TransportEstime>> {
  const groupes = new Map<string, number[]>();
  for (const e of envois) {
    if (!e.mode || e.mode === 'pickup' || !(typeof e.coutMinor === 'number' && Number.isSafeInteger(e.coutMinor) && e.coutMinor > 0)) continue;
    groupes.set(e.mode, [...(groupes.get(e.mode) || []), e.coutMinor]);
  }
  const out: Partial<Record<string, TransportEstime>> = {};
  for (const [mode, couts] of Array.from(groupes.entries())) {
    const q = couts.length >= POINTS_MIN_TRANSPORT ? quantileHaut(couts, QUANTILE_TRANSPORT) : null;
    if (q !== null) out[mode] = { minor: q, points: couts.length };
  }
  return out;
}

/** Commande hypothétique depuis un devis chargé (lignes au prix payé, total après remise, port facturé). */
export function commandeDepuisDevis(quote: {
  currency: string;
  lines: ReadonlyArray<{ product_id: string; quantity: number; unitMinor: number }>;
  selected?: { mode: string; totalMinor: number; shippingMinor: number } | null;
}): CommandeHypothetique | null {
  const s = quote.selected;
  if (!s || !Number.isSafeInteger(s.totalMinor) || s.totalMinor <= 0 || !Number.isSafeInteger(s.shippingMinor) || s.shippingMinor < 0) return null;
  return {
    devise: quote.currency, mode: s.mode, totalMinor: s.totalMinor, portMinor: s.shippingMinor,
    lignes: quote.lines.map(l => ({ productId: l.product_id.toLowerCase(), quantite: l.quantity, prixUnitaireMinor: l.unitMinor })),
  };
}

const refus = (motif: MotifRefus, contributionMinor: number | null = null, manquants: string[] = []): VerdictRentabilite =>
  ({ ok: false, motif, contributionMinor, manquants });

/** Contribution avant acquisition d'une commande hypothétique, puis verdict contre le plancher. */
export function evaluerRentabilite(c: CommandeHypothetique, s: SourcesRentabilite): VerdictRentabilite {
  if (c.devise !== s.devise) return refus('devise');
  // Hors franchise, la TVA d'une commande non facturée n'est pas connue ici : refus plutôt qu'une estimation.
  if (!s.franchiseTva) return refus('taxe_inconnue');

  const transport = c.mode === 'pickup' ? null : s.transport[c.mode] ?? null;
  const fraisMinor = s.frais ? s.frais.fixeMinor + Math.ceil(c.totalMinor * s.frais.taux) : null;
  const commande: CommandeEco = {
    id: 'hypothetique', numero: null, jour: '1970-01-01', canal: 'web', devise: c.devise,
    totalMinor: c.totalMinor, portMinor: c.portMinor, rembourseMinor: 0, livraison: c.mode,
    transportMinor: transport ? transport.minor : null,
    emballageMinor: null,
    frais: fraisMinor !== null ? { minor: fraisMinor, source: 'frais_stripe_ajustes' } : null,
    taxeMinor: 0,
    lignes: c.lignes,
  };
  const entree = entreeCommande(commande, null, s.produits, s.reglages);
  // Ces deux postes sont estimés d'après l'historique, pas constatés : la justification le dit.
  if (transport) entree.couts.transport = { etat: 'estimated', minor: transport.minor, source: `transport_q90_${c.mode}_${transport.points}_envois` };
  if (fraisMinor !== null) entree.couts.fraisPaiement = { etat: 'estimated', minor: fraisMinor, source: `frais_stripe_ajustes_${s.frais!.points}_ventes` };

  const r = calculerContribution(entree);
  const manquants = r.couverture.manquants.filter(p => p !== 'acquisition');
  const contribution = r.contributionAvantAcquisitionMinor;
  if (contribution === null || manquants.length) return refus('couts_manquants', null, manquants.length ? manquants : ['encaissement']);
  if (s.plancherMinor === null) return refus('plancher_non_fixe', contribution);
  if (contribution < s.plancherMinor) return refus('sous_plancher', contribution);
  const taux = contribution / c.totalMinor;
  if (s.tauxMin !== null && taux < s.tauxMin) return refus('sous_taux', contribution);
  return { ok: true, contributionMinor: contribution, taux, couts: r.couts };
}

/** Réglage du titulaire (supply.parametres, clé conversion.garde_fou_rentabilite). Absent ou invalide : null, donc refus. */
export function lireReglageGardeFou(valeur: unknown): { plancherMinor: number | null; tauxMin: number | null } {
  const v = valeur && typeof valeur === 'object' ? valeur as Record<string, unknown> : {};
  const eur = v.plancher_contribution_eur;
  const taux = v.taux_contribution_min;
  return {
    plancherMinor: typeof eur === 'number' && Number.isFinite(eur) && eur > 0 && eur < 1000 ? Math.round(eur * 100) : null,
    tauxMin: typeof taux === 'number' && Number.isFinite(taux) && taux > 0 && taux < 1 ? taux : null,
  };
}
