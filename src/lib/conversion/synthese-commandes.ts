import { classerCanalCommande, type CanalCommande } from './contribution';
import { jourParis, versMinor } from '../devise';

type MontantStocke = number | string | null;

export type CommandePourSynthese = {
  status: string;
  currency: string | null;
  notes: string | null;
  snipcart_token: string | null;
  conversion_attempt_id?: string | null;
  total: MontantStocke;
  refunded_amount: MontantStocke;
  montant_regle_devise: MontantStocke;
  stripe_fee_eur: MontantStocke;
  fx_source: string | null;
  stripe_balance_tx: string | null;
};

const JOUR_MS = 86_400_000;
const JOURS_MAX = 90;
const DEFAUT_JOURS = 30;
const OFFSET_PARIS = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', timeZoneName: 'shortOffset' });

function debutJourUtc(jour: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(jour)) return null;
  const epoch = Date.parse(jour + 'T00:00:00Z');
  return Number.isFinite(epoch) && new Date(epoch).toISOString().slice(0, 10) === jour ? epoch : null;
}

function borneParis(utc: number): string {
  const offset = (epoch: number) => {
    const nom = OFFSET_PARIS.formatToParts(new Date(epoch)).find((p) => p.type === 'timeZoneName')?.value || '';
    const match = /^GMT([+-])(\d{1,2})(?::(\d{2}))?(?::(\d{2}))?$/.exec(nom);
    if (!match) return 0;
    return (match[1] === '+' ? 1 : -1) * (Number(match[2]) * 3600 + Number(match[3] || 0) * 60 + Number(match[4] || 0)) * 1000;
  };
  // Relever le décalage à l'instant de minuit local, y compris les jours de changement d'heure.
  const instantApproche = utc - offset(utc);
  return new Date(utc - offset(instantApproche)).toISOString();
}

export function lirePeriodeSynthese(params: URLSearchParams, maintenant: Date) {
  const from = params.get('from');
  const to = params.get('to');
  if ((from === null) !== (to === null)) return null;
  const jourLocal = jourParis(maintenant);
  const finJourUtc = debutJourUtc(to ?? jourLocal);
  if (finJourUtc === null) return null;
  const debutUtc = from === null ? finJourUtc - DEFAUT_JOURS * JOUR_MS : debutJourUtc(from);
  if (debutUtc === null || debutUtc >= finJourUtc || finJourUtc - debutUtc > JOURS_MAX * JOUR_MS) return null;
  return {
    from: new Date(debutUtc).toISOString().slice(0, 10),
    to: new Date(finJourUtc).toISOString().slice(0, 10),
    fromInstant: borneParis(debutUtc),
    toInstant: borneParis(finJourUtc),
    timezone: 'Europe/Paris',
    cohortField: 'orders.created_at',
    toExclusive: true,
  } as const;
}

const ETATS_AYANT_PAYE = new Set(['paid', 'confirmed', 'preparing', 'partial', 'shipped', 'delivered', 'refunded']);
const CANAUX: readonly CanalCommande[] = ['web', 'market', 'unknown'];

type PreuveCanal = ReturnType<typeof classerCanalCommande>['preuve'] | 'snipcart_historique' | 'tentative_conversion';

function canalHistorique(commande: CommandePourSynthese): { canal: CanalCommande; preuve: PreuveCanal } {
  const legacy = classerCanalCommande({ noteHistorique: commande.notes });
  if (commande.conversion_attempt_id) {
    return legacy.canal === 'market'
      ? { canal: 'unknown', preuve: 'conflit' }
      : { canal: 'web', preuve: 'tentative_conversion' };
  }
  if (!commande.snipcart_token) return legacy;
  if (legacy.canal === 'market') return { canal: 'unknown', preuve: 'conflit' };
  return { canal: 'web', preuve: 'snipcart_historique' };
}

function lireMontant(value: MontantStocke, currency: string): number | null {
  if (value === null || (typeof value === 'string' && !/^\d+(?:\.\d+)?$/.test(value.trim()))) return null;
  const nombre = Number(value);
  if (!Number.isFinite(nombre) || nombre < 0) return null;
  const minor = versMinor(nombre, currency);
  return Number.isSafeInteger(minor) ? minor : null;
}

type SommeDocumentee = { sommeMinor: number | null; renseigne: number; manquant: number };
const sommeVide = (): SommeDocumentee => ({ sommeMinor: null, renseigne: 0, manquant: 0 });

function ajouter(mesure: SommeDocumentee, valeur: number | null) {
  if (valeur === null) {
    mesure.manquant++;
    return;
  }
  // Une addition qui dépasse la précision disponible garde un total non publiable.
  if (mesure.sommeMinor !== null || mesure.renseigne === 0) {
    const somme = (mesure.sommeMinor ?? 0) + valeur;
    mesure.sommeMinor = Number.isSafeInteger(somme) ? somme : null;
  }
  mesure.renseigne++;
}

type TotauxDevise = {
  devise: string;
  commandesMarqueesPayees: number;
  totalCommandeActuelTtc: SommeDocumentee;
  remboursementsTtcEnregistres: SommeDocumentee;
  capturesStripeTtcDocumentees: SommeDocumentee;
};

type Groupe = {
  commandes: number;
  commandesLieesATentative: number;
  commandesMarqueesPayees: number;
  commandesMarqueesRemboursees: number;
  commandesPayeesSansDevise: number;
  provenanceCanal: Partial<Record<PreuveCanal, number>>;
  fraisStripeCaptureEUR: SommeDocumentee;
  montantsParDevise: Map<string, TotauxDevise>;
};

const groupeVide = (): Groupe => ({
  commandes: 0,
  commandesLieesATentative: 0,
  commandesMarqueesPayees: 0,
  commandesMarqueesRemboursees: 0,
  commandesPayeesSansDevise: 0,
  provenanceCanal: {},
  fraisStripeCaptureEUR: sommeVide(),
  montantsParDevise: new Map(),
});

function cumuler(groupe: Groupe, commande: CommandePourSynthese, preuve: PreuveCanal) {
  groupe.commandes++;
  if (commande.conversion_attempt_id) groupe.commandesLieesATentative++;
  groupe.provenanceCanal[preuve] = (groupe.provenanceCanal[preuve] ?? 0) + 1;
  if (!ETATS_AYANT_PAYE.has(commande.status)) return;
  groupe.commandesMarqueesPayees++;
  if (commande.status === 'refunded') groupe.commandesMarqueesRemboursees++;

  // La migration 067 distingue une balance transaction Stripe d'une conversion BCE ou d'une estimation.
  const captureProuvee = commande.fx_source === 'stripe' && Boolean(commande.stripe_balance_tx?.trim());
  ajouter(groupe.fraisStripeCaptureEUR, captureProuvee ? lireMontant(commande.stripe_fee_eur, 'EUR') : null);
  const devise = commande.currency;
  if (!devise || !/^[A-Z]{3}$/.test(devise)) {
    groupe.commandesPayeesSansDevise++;
    return;
  }
  const valeurs = groupe.montantsParDevise.get(devise) ?? {
    devise, commandesMarqueesPayees: 0, totalCommandeActuelTtc: sommeVide(),
    remboursementsTtcEnregistres: sommeVide(), capturesStripeTtcDocumentees: sommeVide(),
  };
  valeurs.commandesMarqueesPayees++;
  ajouter(valeurs.totalCommandeActuelTtc, lireMontant(commande.total, devise));
  const refund = lireMontant(commande.refunded_amount, devise);
  // Des webhooks historiques mettaient seulement le statut à jour, sans remplir le montant.
  ajouter(valeurs.remboursementsTtcEnregistres, commande.status === 'refunded' && refund === 0 ? null : refund);
  const capture = captureProuvee ? lireMontant(commande.montant_regle_devise, devise) : null;
  ajouter(valeurs.capturesStripeTtcDocumentees, capture === 0 ? null : capture);
  groupe.montantsParDevise.set(devise, valeurs);
}

function serialiser(groupe: Groupe) {
  return {
    ...groupe,
    montantsParDevise: Array.from(groupe.montantsParDevise.values()).sort((a, b) => a.devise.localeCompare(b.devise)),
  };
}

export function synthetiserCommandes(commandes: readonly CommandePourSynthese[]) {
  const global = groupeVide();
  const groupes: Record<CanalCommande, Groupe> = { web: groupeVide(), market: groupeVide(), unknown: groupeVide() };
  for (const commande of commandes) {
    const { canal, preuve } = canalHistorique(commande);
    cumuler(groupes[canal], commande, preuve);
    cumuler(global, commande, preuve);
  }
  return {
    global: serialiser(global),
    canaux: CANAUX.map((canal) => ({ canal, ...serialiser(groupes[canal]) })),
    couverture: {
      commandesCanalRattache: groupes.web.commandes + groupes.market.commandes,
      commandesCanalInconnu: groupes.unknown.commandes,
      contribution: { etat: 'unavailable', montantMinor: null, motif: 'couts_historiques_et_financement_incomplets' },
      conversionPanier: { etat: 'unavailable', taux: null, motif: 'cohorte_panier_historique_non_reconstruite' },
    },
  };
}
