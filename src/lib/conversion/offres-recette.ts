import { calculerContribution, type MontantJustifie } from './contribution';
import type { chargerDevis } from './charger-devis';
import { lireDemandeDevis } from './devis-public';
import type { CatalogueOffres, ColisOffres } from './catalogue-offres';
import { recommanderPanier, type CandidatRecommandation, type DevisComparable } from './recommandations';

type ResultatDevis = Awaited<ReturnType<typeof chargerDevis>>;
type DevisCharge = Extract<ResultatDevis, { ok: true }>;
type DemandeDevis = NonNullable<ReturnType<typeof lireDemandeDevis>>;
const COUT_MANQUANT = { etat: 'missing', minor: null } as const;

type ModeExpedie = 'mondial_relay' | 'domicile_frais';

export type ContexteTransportOffres = {
  mode: ModeExpedie;
  colis: ColisOffres;
  verifierTarif: (poidsGrammes: number) => Promise<number | null>;
};

function compatibleColis(base: DevisCharge, colis: ColisOffres): boolean {
  let poids = colis.tareGrammes;
  let encombrement = 0;
  for (const ligne of base.quote.lines) {
    const produit = colis.produits[ligne.product_id.toLowerCase()];
    if (!produit) return false;
    poids += produit.poidsGrammes * ligne.quantity;
    encombrement += produit.encombrement * ligne.quantity;
  }
  return poids <= colis.poidsMaxGrammes && encombrement <= colis.encombrementMax;
}

function devisIndicatif(base: DevisCharge, transport: ContexteTransportOffres): DevisComparable | null {
  const { quote, contientFrais, precommande } = base;
  const option = quote.selected;
  if (precommande || option?.mode !== transport.mode || option.requires.length !== 1 ||
      option.requires[0] !== (transport.mode === 'mondial_relay' ? 'RELAY_POINT_REQUIRED' : 'DELIVERY_ADDRESS_REQUIRED') ||
      !compatibleColis(base, transport.colis)) return null;
  return { ...option, devise: quote.currency, contientFrais, expeditionLe: null, transportVerifie: true };
}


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
  transport?: ContexteTransportOffres,
) {
  const vide = { quote_id: null, offers: [] };
  if (catalogue.boutique !== boutique) return vide;

  const base = await charger(demande, boutique, at);
  if (!base.ok) return vide;
  const devis = transport ? devisIndicatif(base, transport) : devisComparable(base);
  if (!devis || base.quote.currency !== catalogue.devise || !catalogue.coutsParMode[devis.mode]) {
    return { quote_id: base.quote.quote_id, offers: [] };
  }

  const source = new Set(base.quote.lines.map(ligne => ligne.product_id.toLowerCase()));
  const regles = catalogue.regles.filter(regle =>
    source.has(regle.declencheur) && !regle.ajouter.some(ligne => source.has(ligne.id)));
  if (!regles.length) return { quote_id: base.quote.quote_id, offers: [] };
  if (transport) {
    const borne = catalogue.coutsParMode[transport.mode];
    const tarif = await transport.verifierTarif(transport.colis.poidsMaxGrammes);
    if (!borne || tarif === null || tarif > borne.transportMinor) {
      return { quote_id: base.quote.quote_id, offers: [] };
    }
  }

  const candidats: CandidatRecommandation[] = [];
  for (const regle of regles) {
    const cible = lireDemandeDevis({ ...demande, items: [...demande.items, ...regle.ajouter] });
    if (!cible) continue;
    const candidat = await charger(cible, boutique, at);
    if (!candidat.ok) continue;
    const devisCandidat = transport ? devisIndicatif(candidat, transport) : devisComparable(candidat);
    candidats.push({
      id: regle.id, pertinence: regle.pertinence, motif: regle.motif, ajouter: regle.ajouter,
      devis: devisCandidat, contributionBasse: contributionBasse(candidat, catalogue),
      controles: { ajustements: [], offreEligible: true, colisCompatible: devisCandidat !== null },
      engagementMinor: 0,
    });
  }

  return {
    quote_id: base.quote.quote_id,
    offers: recommanderPanier({
      actif: true, panier: { devis, contributionBasse: contributionBasse(base, catalogue) },
      plancherContributionMinor: catalogue.plancherMinor,
    }, candidats).map(resultat => transport ? { ...resultat.choix, indicatif: true as const } : resultat.choix),
  };
}
