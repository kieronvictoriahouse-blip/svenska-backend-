import { calculerContribution, type MontantJustifie } from './contribution';
import type { chargerDevis } from './charger-devis';
import { lireDemandeDevis } from './devis-public';
import type { CatalogueOffres } from './catalogue-offres';
import { recommanderPanier, type CandidatRecommandation, type DevisComparable } from './recommandations';

type ResultatDevis = Awaited<ReturnType<typeof chargerDevis>>;
type DevisCharge = Extract<ResultatDevis, { ok: true }>;
type DemandeDevis = NonNullable<ReturnType<typeof lireDemandeDevis>>;
const COUT_MANQUANT = { etat: 'missing', minor: null } as const;

export function devisComparable(base: DevisCharge): DevisComparable | null {
  const { quote, contientFrais, precommande } = base;
  if (precommande || quote.selected?.status !== 'firm' || quote.selected.requires.length) return null;
  return { ...quote.selected, devise: quote.currency, contientFrais, expeditionLe: null };
}

export function contributionBasse(devis: DevisCharge, catalogue: CatalogueOffres): MontantJustifie {
  const { quote } = devis;
  const option = quote.selected;
  if (!option || option.totalMinor > 2_000_000_000 || quote.currency !== catalogue.devise) return COUT_MANQUANT;
  const bornes = catalogue.coutsParMode[option.mode];
  if (!bornes) return COUT_MANQUANT;

  let marchandises = 0;
  for (const ligne of quote.lines) {
    const unitaire = catalogue.coutUnitaireParProduit[ligne.product_id.toLowerCase()];
    if (!Number.isSafeInteger(unitaire) || unitaire <= 0) return COUT_MANQUANT;
    marchandises += unitaire * ligne.quantity;
  }

  const partPlafond = (bpt: number) => Math.ceil(option.totalMinor * bpt / 10_000);
  const ttcHorsPort = option.totalMinor - option.shippingMinor;
  const taxe = partPlafond(bornes.taxePb);
  // L'imputation de la taxe par poste est conservatrice. Seul le total HT alimente la contribution basse.
  const taxeMarchandise = Math.min(taxe, ttcHorsPort);
  const source = catalogue.source;
  const estime = (minor: number) => ({ etat: 'estimated', minor, source } as const);
  const contribution = calculerContribution({
    devise: catalogue.devise, sourceEnregistree: 'web',
    encaissementInitialMinor: option.totalMinor, remboursementsAttendusMinor: 0,
    ventilationInitiale: {
      marchandisesHtMinor: ttcHorsPort - taxeMarchandise,
      portHtMinor: option.shippingMinor - (taxe - taxeMarchandise),
      taxeMinor: taxe,
    },
    // Cas hypothétique en mémoire uniquement, jamais publié ni joint aux captures réelles.
    mouvements: [{ reference: 'devis-hypothetique', type: 'capture', etat: 'settled', devise: catalogue.devise, minor: option.totalMinor }],
    couts: {
      marchandises: estime(marchandises), cadeaux: estime(0), creditRetourStock: estime(0),
      transport: estime(bornes.transportMinor),
      emballage: estime(bornes.emballageMinor), preparation: estime(bornes.preparationMinor),
      fraisPaiement: estime(bornes.fraisPaiementFixeMinor + partPlafond(bornes.fraisPaiementPb)),
      cotisations: estime(partPlafond(bornes.cotisationsPb)), autresVariables: estime(bornes.autresVariablesMinor),
      acquisition: estime(bornes.acquisitionMinor),
    },
  });
  return contribution.contributionMinor === null ? COUT_MANQUANT : estime(contribution.contributionMinor);
}

export async function chercherOffresContextuelles(
  demande: DemandeDevis,
  boutique: string,
  at: Date,
  catalogue: CatalogueOffres,
  charger: typeof chargerDevis,
) {
  const vide = { quote_id: null, offers: [] };
  if (catalogue.boutique !== boutique) return vide;

  const base = await charger(demande, boutique, at);
  if (!base.ok) return vide;
  const devis = devisComparable(base);
  if (!devis || base.quote.currency !== catalogue.devise || !catalogue.coutsParMode[devis.mode]) {
    return { quote_id: base.quote.quote_id, offers: [] };
  }

  const source = new Set(base.quote.lines.map(ligne => ligne.product_id.toLowerCase()));
  const candidats: CandidatRecommandation[] = [];
  for (const regle of catalogue.regles) {
    if (!source.has(regle.declencheur) || regle.ajouter.some(ligne => source.has(ligne.id))) continue;
    const cible = lireDemandeDevis({ ...demande, items: [...demande.items, ...regle.ajouter] });
    if (!cible) continue;
    const candidat = await charger(cible, boutique, at);
    if (!candidat.ok) continue;
    candidats.push({
      id: regle.id, pertinence: regle.pertinence, motif: regle.motif, ajouter: regle.ajouter,
      devis: devisComparable(candidat), contributionBasse: contributionBasse(candidat, catalogue),
      controles: { ajustements: [], offreEligible: true, colisCompatible: candidat.quote.selected?.mode === 'pickup' },
      engagementMinor: 0,
    });
  }

  return {
    quote_id: base.quote.quote_id,
    offers: recommanderPanier({
      actif: true, panier: { devis, contributionBasse: contributionBasse(base, catalogue) },
      plancherContributionMinor: catalogue.plancherMinor,
    }, candidats).map(resultat => resultat.choix),
  };
}
