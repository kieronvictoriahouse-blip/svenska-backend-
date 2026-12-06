export type CanalCommande = 'web' | 'market' | 'unknown';

type IndicesCanal = {
  sourceEnregistree?: 'web' | 'market' | 'manual' | null;
  sourceStripeVerifiee?: 'caisse' | null;
  tentativeWebRattachee?: boolean;
  noteHistorique?: string | null;
};

type PreuveCanal = 'canal_enregistre' | 'stripe_caisse' | 'tentative_web'
  | 'marqueur_caisse_legacy' | 'conflit' | 'non_rattache';

export function classerCanalCommande(indices: IndicesCanal): { canal: CanalCommande; preuve: PreuveCanal } {
  const { sourceEnregistree, sourceStripeVerifiee, tentativeWebRattachee, noteHistorique } = indices;
  const caisse = sourceEnregistree === 'market' || sourceStripeVerifiee === 'caisse';
  const web = sourceEnregistree === 'web' || tentativeWebRattachee === true;
  if (web && (caisse || sourceEnregistree === 'manual')) return { canal: 'unknown', preuve: 'conflit' };
  if (sourceEnregistree === 'market' || sourceEnregistree === 'web') {
    return { canal: sourceEnregistree, preuve: 'canal_enregistre' };
  }
  if (caisse) return { canal: 'market', preuve: 'stripe_caisse' };
  if (web) return { canal: 'web', preuve: 'tentative_web' };

  // Le préfixe et les libellés complets viennent de /api/caisse. Ce rattrapage reste moins fiable qu'un lien persistant.
  if (/^\[CAISSE\] (?:QR code|Carte sans contact \(Tap to Pay\))(?: · |$)/.test(noteHistorique || '')) {
    return { canal: 'market', preuve: 'marqueur_caisse_legacy' };
  }
  return { canal: 'unknown', preuve: 'non_rattache' };
}

export type MontantJustifie =
  | { etat: 'realized' | 'estimated'; minor: number; source: string }
  | { etat: 'missing'; minor: null; source?: string };

const POSTES = [
  'marchandises', 'cadeaux', 'creditRetourStock', 'transport', 'emballage', 'preparation',
  'fraisPaiement', 'cotisations', 'autresVariables', 'acquisition',
] as const;
export type PosteContribution = typeof POSTES[number];

export type VentilationEncaissement = {
  marchandisesHtMinor: number;
  portHtMinor: number;
  taxeMinor: number;
};

export type MouvementContribution = {
  /** Référence canonique du mouvement, préfixée par le fournisseur/compte si nécessaire. */
  reference: string;
  type: 'capture' | 'refund';
  etat: 'settled' | 'pending' | 'failed';
  devise: string;
  minor: number;
  /** Les avoirs ventilent le mouvement sans constituer un second décaissement. */
  ventilation?: VentilationEncaissement | null;
};

export type EntreeContribution = IndicesCanal & {
  devise: string;
  /** Encaissable TTC de départ, issu du devis accepté ou de la capture d'origine. */
  encaissementInitialMinor: number | null;
  remboursementsAttendusMinor: number | null;
  ventilationInitiale?: VentilationEncaissement | null;
  taxeInitialeMinor?: number | null;
  mouvements: readonly MouvementContribution[];
  couts: Partial<Record<PosteContribution, MontantJustifie>>;
};

type MotifRapprochement =
  | 'reference_manquante'
  | 'mouvement_invalide'
  | 'mouvement_contradictoire'
  | 'devise_incompatible'
  | 'capture_manquante'
  | 'montants_divergents'
  | 'ventilation_invalide';

type Rapprochement = {
  etat: 'reconciled' | 'pending' | 'unreconciled';
  motif: MotifRapprochement | null;
  encaissesMinor: number | null;
  remboursesMinor: number | null;
  encaissementNetMinor: number | null;
  recetteNetteMinor: number | null;
  ventilationNette: VentilationEncaissement | null;
};

const DETAILS_VENTILATION = ['marchandisesHtMinor', 'portHtMinor', 'taxeMinor'] as const;
const montantValide = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const sommeVentilation = (v: VentilationEncaissement) =>
  v.marchandisesHtMinor + v.portHtMinor + v.taxeMinor;
const ventilationValide = (v: VentilationEncaissement, minor: number) =>
  DETAILS_VENTILATION.every((detail) => montantValide(v[detail])) && sommeVentilation(v) === minor;

function memeMouvement(a: MouvementContribution, b: MouvementContribution): boolean {
  if (a.type !== b.type || a.etat !== b.etat || a.minor !== b.minor || a.devise !== b.devise) return false;
  const aVentilation = a.ventilation;
  const bVentilation = b.ventilation;
  if (!aVentilation || !bVentilation) return !aVentilation && !bVentilation;
  return DETAILS_VENTILATION.every((detail) => aVentilation[detail] === bVentilation[detail]);
}

export function rapprocherEncaissement(entree: Pick<EntreeContribution,
  'devise' | 'encaissementInitialMinor' | 'remboursementsAttendusMinor' | 'ventilationInitiale' | 'taxeInitialeMinor' | 'mouvements'
>): Rapprochement {
  const { devise, encaissementInitialMinor, remboursementsAttendusMinor, ventilationInitiale, taxeInitialeMinor, mouvements } = entree;
  const nonRapproche = (motif: MotifRapprochement, encaissesMinor: number | null = null, remboursesMinor: number | null = null): Rapprochement => ({
    etat: 'unreconciled', motif, encaissesMinor, remboursesMinor,
    encaissementNetMinor: null, recetteNetteMinor: null, ventilationNette: null,
  });
  const uniques = new Map<string, MouvementContribution>();
  for (const mouvement of mouvements) {
    if (!mouvement.reference || !montantValide(mouvement.minor) || mouvement.minor === 0 ||
        (mouvement.type !== 'capture' && mouvement.type !== 'refund') ||
        !['settled', 'pending', 'failed'].includes(mouvement.etat)) {
      return nonRapproche('mouvement_invalide');
    }
    if (mouvement.devise !== devise) return nonRapproche('devise_incompatible');
    const precedent = uniques.get(mouvement.reference);
    if (precedent && !memeMouvement(precedent, mouvement)) return nonRapproche('mouvement_contradictoire');
    uniques.set(mouvement.reference, mouvement);
  }

  let pending = false;
  let encaissesMinor = 0;
  let remboursesMinor = 0;
  let remboursementsVentiles = true;
  const remboursementsVentilation: VentilationEncaissement = { marchandisesHtMinor: 0, portHtMinor: 0, taxeMinor: 0 };
  for (const mouvement of Array.from(uniques.values())) {
    if (mouvement.etat === 'pending') pending = true;
    if (mouvement.etat !== 'settled') continue;
    if (mouvement.type === 'capture') {
      encaissesMinor += mouvement.minor;
      continue;
    }
    remboursesMinor += mouvement.minor;
    if (!mouvement.ventilation) {
      remboursementsVentiles = false;
      continue;
    }
    if (!ventilationValide(mouvement.ventilation, mouvement.minor)) return nonRapproche('ventilation_invalide');
    for (const detail of DETAILS_VENTILATION) remboursementsVentilation[detail] += mouvement.ventilation[detail];
  }

  if (!montantValide(encaissesMinor) || !montantValide(remboursesMinor) || remboursesMinor > encaissesMinor) {
    return nonRapproche('montants_divergents');
  }
  if (pending) {
    return {
      etat: 'pending', motif: null, encaissesMinor, remboursesMinor,
      encaissementNetMinor: encaissesMinor - remboursesMinor, recetteNetteMinor: null, ventilationNette: null,
    };
  }
  if (!montantValide(encaissementInitialMinor) || !montantValide(remboursementsAttendusMinor)) {
    return nonRapproche('reference_manquante', encaissesMinor, remboursesMinor);
  }
  if (encaissesMinor === 0) return nonRapproche('capture_manquante', encaissesMinor, remboursesMinor);
  if (encaissesMinor !== encaissementInitialMinor || remboursesMinor !== remboursementsAttendusMinor) {
    return nonRapproche('montants_divergents', encaissesMinor, remboursesMinor);
  }
  if (ventilationInitiale && (!ventilationValide(ventilationInitiale, encaissesMinor) ||
      DETAILS_VENTILATION.some((detail) => remboursementsVentilation[detail] > ventilationInitiale[detail]) ||
      (taxeInitialeMinor != null && ventilationInitiale.taxeMinor !== taxeInitialeMinor))) {
    return nonRapproche('ventilation_invalide', encaissesMinor, remboursesMinor);
  }
  if (taxeInitialeMinor != null && (!montantValide(taxeInitialeMinor) || taxeInitialeMinor > encaissesMinor ||
      remboursementsVentilation.taxeMinor > taxeInitialeMinor)) {
    return nonRapproche('ventilation_invalide', encaissesMinor, remboursesMinor);
  }

  const encaissementNetMinor = encaissesMinor - remboursesMinor;
  if (taxeInitialeMinor != null && remboursementsVentiles &&
      taxeInitialeMinor - remboursementsVentilation.taxeMinor > encaissementNetMinor) {
    return nonRapproche('ventilation_invalide', encaissesMinor, remboursesMinor);
  }
  let ventilationNette: VentilationEncaissement | null = null;
  if (encaissementNetMinor === 0) {
    ventilationNette = { marchandisesHtMinor: 0, portHtMinor: 0, taxeMinor: 0 };
  } else if (ventilationInitiale && remboursementsVentiles) {
    ventilationNette = {
      marchandisesHtMinor: ventilationInitiale.marchandisesHtMinor - remboursementsVentilation.marchandisesHtMinor,
      portHtMinor: ventilationInitiale.portHtMinor - remboursementsVentilation.portHtMinor,
      taxeMinor: ventilationInitiale.taxeMinor - remboursementsVentilation.taxeMinor,
    };
  }
  const taxeInitiale = ventilationInitiale?.taxeMinor ?? taxeInitialeMinor;
  // La taxe totale suffit à la contribution. Un remboursement non ventilé reste bloquant si l'achat était taxé.
  const recetteNetteMinor = ventilationNette
    ? encaissementNetMinor - ventilationNette.taxeMinor
    : taxeInitiale != null && (remboursementsVentiles || taxeInitiale === 0)
      ? encaissementNetMinor - taxeInitiale + remboursementsVentilation.taxeMinor
      : null;

  return {
    etat: 'reconciled', motif: null, encaissesMinor, remboursesMinor,
    encaissementNetMinor, recetteNetteMinor, ventilationNette,
  };
}

export function calculerContribution(entree: EntreeContribution) {
  const { canal, preuve } = classerCanalCommande(entree);
  const financement = rapprocherEncaissement(entree);
  const couts: Record<PosteContribution, MontantJustifie> = {} as Record<PosteContribution, MontantJustifie>;
  for (const poste of POSTES) {
    const cout = entree.couts[poste];
    const signeAutorise = poste === 'fraisPaiement'; // Un remboursement de commission net peut être créditeur.
    couts[poste] = !cout || (cout.etat !== 'realized' && cout.etat !== 'estimated') || typeof cout.source !== 'string' || !cout.source.trim() ||
        !Number.isSafeInteger(cout.minor) || (!signeAutorise && cout.minor < 0)
      ? { etat: 'missing', minor: null }
      : cout;
  }

  const achat = couts.marchandises.minor;
  const cadeaux = couts.cadeaux.minor;
  // Un retour stock ne crédite que le coût d'origine de l'article ou du cadeau réintégré.
  if (achat !== null && cadeaux !== null && (couts.creditRetourStock.minor ?? 0) > achat + cadeaux) {
    couts.creditRetourStock = { etat: 'missing', minor: null };
  }

  const manquants = POSTES.filter((poste) => couts[poste].etat === 'missing');
  const estimes = POSTES.filter((poste) => couts[poste].etat === 'estimated');
  const avantAcquisition = POSTES.filter((poste) => poste !== 'acquisition');
  const coutsAvantAcquisition = avantAcquisition.reduce((total, poste) =>
    total + (couts[poste].minor ?? 0) * (poste === 'creditRetourStock' ? -1 : 1), 0);
  const resultatAvantAcquisition = financement.recetteNetteMinor === null
    ? null
    : financement.recetteNetteMinor - coutsAvantAcquisition;
  const contributionAvantAcquisitionMinor = resultatAvantAcquisition !== null && Number.isSafeInteger(resultatAvantAcquisition) &&
    !manquants.some((poste) => poste !== 'acquisition')
    ? resultatAvantAcquisition
    : null;
  const resultat = contributionAvantAcquisitionMinor === null || couts.acquisition.minor === null
    ? null
    : contributionAvantAcquisitionMinor - couts.acquisition.minor;
  const contributionMinor = resultat !== null && Number.isSafeInteger(resultat) ? resultat : null;

  return {
    devise: entree.devise,
    canal,
    preuveCanal: preuve,
    financement,
    couts,
    couverture: {
      renseigne: POSTES.length - manquants.length,
      total: POSTES.length,
      estimes,
      manquants,
    },
    etat: contributionMinor === null ? 'missing' as const : estimes.length ? 'estimated' as const : 'realized' as const,
    contributionAvantAcquisitionMinor,
    contributionMinor,
  };
}
