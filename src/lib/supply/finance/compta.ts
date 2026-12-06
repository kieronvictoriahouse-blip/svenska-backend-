import { type Anomalie, cleAnomalie, ecartJours, versMinor } from '../commun';
import { attenteVieillie, doublonsFactureBanque, type LigneBanqueEnCharge, type PieceFournisseur, soldeBancaire, tvaEnFranchise } from '../socle/anomalies';
import { classerLigne, colonne, empreinte, type LigneClassee, libelleSur, lireCsv, lireDate, lireMontant, type RegleTitulaire } from './banque';

/* ═══════════════════════════════════════════════════════════════
   S10 · COMPTABILITÉ ODOO IMPORTÉE ET RAPPROCHEMENTS (lecture seule)

   Source : export CSV des « Écritures comptables » (lignes) d'Odoo,
   déposé par le titulaire. Aucune écriture n'est jamais passée : chaque
   contrôle rend une anomalie citée (pièces, comptes, montants), la
   correction reste au titulaire ou à son comptable.

   Quatre ensembles restent séparés et jamais additionnés :
   - résultat comptable (classes 6 et 7, selon Odoo, avant corrections) ;
   - trésorerie (banque et Stripe réels) ;
   - chiffre d'affaires (ventes) ;
   - valeur du stock (au coût, estimée).
   ═══════════════════════════════════════════════════════════════ */

export type LigneCompta = {
  ref: string;
  piece: string;
  jour: string;
  journal: string;
  compte: string;
  debitMinor: number;
  creditMinor: number;
  /** Libellé pseudonymisé. */
  libelle: string;
  /** Numéro de lettrage / correspondance (vide : non lettrée). */
  lettrage: string;
};

/**
 * Export Odoo des lignes d'écritures. En-têtes acceptés : libellés
 * français ou anglais, ou noms techniques (date, move_id, journal_id,
 * account_id, name, debit, credit, matching_number, id). Le partenaire
 * n'est jamais lu.
 */
export function lireEcritures(texte: string): { lignes: LigneCompta[]; rejets: string[] } {
  const csv = lireCsv(texte);
  if (csv.length < 2) throw new Error('Export vide ou illisible');
  const [e, ...corps] = csv;
  const i = {
    date: colonne(e, ['Date', 'date']),
    piece: colonne(e, ['Écriture comptable', 'Pièce comptable', 'Écriture', 'Journal Entry', 'move_id', 'Move']),
    journal: colonne(e, ['Journal', 'journal_id']),
    compte: colonne(e, ['Compte', 'Account', 'account_id']),
    lib: colonne(e, ['Libellé', 'Label', 'name']),
    debit: colonne(e, ['Débit', 'Debit', 'debit']),
    credit: colonne(e, ['Crédit', 'Credit', 'credit']),
    solde: colonne(e, ['Solde', 'Balance', 'balance']),
    lettrage: colonne(e, ['Numéro de correspondance', 'Correspondance', 'Lettrage', 'Matching', 'Matching Number', 'matching_number']),
    id: colonne(e, ['ID', 'id']),
  };
  if (i.date < 0 || i.piece < 0 || i.compte < 0 || ((i.debit < 0 || i.credit < 0) && i.solde < 0)) {
    throw new Error('Colonnes attendues : Date, Écriture comptable, Compte, Débit et Crédit (ou Solde)');
  }
  const rejets: string[] = [];
  const lignes: LigneCompta[] = [];
  const vus = new Map<string, number>();
  corps.forEach((l, n) => {
    const jour = lireDate(l[i.date]);
    const compte = ((l[i.compte] || '').trim().match(/^(\d{3,8})/) || [])[1];
    const piece = (l[i.piece] || '').trim().split(/\s+\(/)[0].slice(0, 80);
    let debit = i.debit >= 0 ? lireMontant(l[i.debit]) : null;
    let credit = i.credit >= 0 ? lireMontant(l[i.credit]) : null;
    if ((debit === null || credit === null) && i.solde >= 0) {
      const s = lireMontant(l[i.solde]);
      if (s !== null) { debit = s > 0 ? s : 0; credit = s < 0 ? -s : 0; }
    }
    if (!jour || !compte || !piece || debit === null || credit === null) { rejets.push(`ligne ${n + 2} : date, pièce, compte ou montant illisible`); return; }
    const libelle = libelleSur(i.lib >= 0 ? l[i.lib] || '' : '');
    const id = i.id >= 0 ? (l[i.id] || '').trim().replace(/[^A-Za-z0-9_.-]/g, '') : '';
    // Sans identifiant : empreinte du contenu, numérotée si deux lignes identiques dans la même pièce.
    const base = [piece, compte, debit, credit, libelle].join('|');
    const k = (vus.get(base) || 0) + 1; vus.set(base, k);
    lignes.push({
      ref: id ? 'ml:' + id.slice(0, 60) : 'ml:' + empreinte(base + '|' + k), piece, jour,
      journal: (i.journal >= 0 ? l[i.journal] || '' : '').trim().slice(0, 60), compte,
      debitMinor: versMinor(Math.abs(debit)), creditMinor: versMinor(Math.abs(credit)), libelle,
      lettrage: (i.lettrage >= 0 ? l[i.lettrage] || '' : '').trim().slice(0, 40),
    });
  });
  return { lignes, rejets };
}

/* ─── Soldes et agrégats ─────────────────────────────────────── */

export type SoldeCompte = { compte: string; soldeMinor: number; lignes: number; nonLettrees: number };

/** Solde débiteur positif, créditeur négatif. */
export function soldesComptes(lignes: LigneCompta[]): SoldeCompte[] {
  const m = new Map<string, SoldeCompte>();
  for (const l of lignes) {
    const s = m.get(l.compte) || { compte: l.compte, soldeMinor: 0, lignes: 0, nonLettrees: 0 };
    s.soldeMinor += l.debitMinor - l.creditMinor;
    s.lignes++;
    if (!l.lettrage) s.nonLettrees++;
    m.set(l.compte, s);
  }
  return Array.from(m.values()).sort((a, b) => a.compte.localeCompare(b.compte));
}

const soldeDe = (soldes: SoldeCompte[], prefixe: string) => soldes.filter(s => s.compte.startsWith(prefixe)).reduce((t, s) => t + s.soldeMinor, 0);

export type ResultatOdoo = {
  /** Produits (classe 7), positifs. */
  produitsMinor: number;
  /** Charges (classe 6), positives. */
  chargesMinor: number;
  /** Produits − charges, tel que tenu dans Odoo, avant les corrections signalées. */
  resultatMinor: number;
  ventesMarchandisesMinor: number;
  achatsMarchandisesMinor: number;
  du: string | null;
  au: string | null;
};

export function resultatOdoo(lignes: LigneCompta[]): ResultatOdoo {
  const s = soldesComptes(lignes);
  const produits = -soldeDe(s, '7');
  const charges = soldeDe(s, '6');
  const jours = lignes.map(l => l.jour).sort();
  return {
    produitsMinor: produits, chargesMinor: charges, resultatMinor: produits - charges,
    ventesMarchandisesMinor: -(soldeDe(s, '707') + soldeDe(s, '7085') + soldeDe(s, '709')),
    achatsMarchandisesMinor: soldeDe(s, '607') + soldeDe(s, '6037'),
    du: jours[0] || null, au: jours[jours.length - 1] || null,
  };
}

/* ─── Rapprochements ─────────────────────────────────────────── */

export type ComptesCles = { banque: string; stripe: string; transit: string; attente: string };
export const COMPTES_DEFAUT: ComptesCles = { banque: '512001', stripe: '512004', transit: '580001', attente: '471000' };

/** Pièces de banque (ligne sur le compte banque) dont la contrepartie est une charge (classe 6). */
export function banqueEnCharge(lignes: LigneCompta[], compteBanque: string): LigneBanqueEnCharge[] {
  const parPiece = new Map<string, LigneCompta[]>();
  for (const l of lignes) parPiece.set(l.piece, [...(parPiece.get(l.piece) || []), l]);
  const out: LigneBanqueEnCharge[] = [];
  for (const [piece, ls] of Array.from(parPiece.entries())) {
    const banque = ls.find(l => l.compte === compteBanque);
    if (!banque) continue;
    const charges = ls.filter(l => l.compte.startsWith('6') || l.compte.startsWith('4456'));
    if (!charges.some(l => l.compte.startsWith('6'))) continue;
    out.push({ ref: piece, contrepartie: banque.libelle, montantMinor: banque.debitMinor - banque.creditMinor, date: banque.jour,
      comptes: Array.from(new Set(charges.map(l => l.compte))) });
  }
  return out;
}

/** Lignes du compte d'attente (471) non lettrées, classées par famille de libellé bancaire. */
export function attenteParFamille(lignes: LigneCompta[], compteAttente: string, regles: RegleTitulaire[] = []) {
  return lignes.filter(l => l.compte === compteAttente && !l.lettrage).map(l => {
    // Sur 471, le sens est l'inverse de la banque : un crédit 471 est une entrée en banque.
    const montantBanque = l.creditMinor - l.debitMinor;
    const c = classerLigne({ ref: l.ref, jour: l.jour, montantMinor: montantBanque, devise: 'EUR', libelle: l.libelle, rapprochee: false, soldeApresMinor: null }, regles);
    return { ref: l.ref, date: l.jour, montantMinor: montantBanque, famille: c.famille };
  });
}

/**
 * Versements Stripe en transit (580) : un versement met deux à trois
 * jours ouvrés à arriver en banque. Une ligne de transit non lettrée plus
 * vieille que `joursTransit` est un versement arrivé mais jamais lettré
 * (le reçu bancaire est resté en attente ailleurs, souvent en 471).
 */
export function transitStripe(lignes: LigneCompta[], compteTransit: string, au: string, joursTransit = 5): Anomalie[] {
  const vieilles = lignes.filter(l => l.compte === compteTransit && !l.lettrage && ecartJours(l.jour, au) > joursTransit);
  const total = vieilles.reduce((s, l) => s + l.debitMinor - l.creditMinor, 0);
  if (total <= 1_000) return [];
  return [{
    cle: cleAnomalie('transit_stripe_non_lettre', compteTransit), type: 'transit_stripe_non_lettre', gravite: 'haute',
    objet: `${vieilles.length} versement(s) Stripe en transit depuis plus de ${joursTransit} jours : arrivés en banque mais jamais lettrés`,
    montantMinor: total,
    preuve: { compte: compteTransit, lignes: vieilles.length, total_minor: total, jours_transit: joursTransit,
      plus_ancienne: vieilles.map(l => l.jour).sort()[0], au },
  }];
}

export type FactureFournisseur = PieceFournisseur & { etat: string | null };

/** Même fournisseur, même montant (± 1 centime), à 3 jours d'écart au plus : facture saisie deux fois ? */
export function facturesEnDouble(factures: FactureFournisseur[]): Anomalie[] {
  const n = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const valides = factures.filter(f => f.etat !== 'cancel' && f.montantMinor > 0).sort((a, b) => a.date.localeCompare(b.date) || a.ref.localeCompare(b.ref));
  const out: Anomalie[] = [];
  for (let i = 0; i < valides.length; i++) {
    for (let j = i + 1; j < valides.length; j++) {
      const a = valides[i], b = valides[j];
      if (ecartJours(a.date, b.date) > 3) break;
      if (n(a.fournisseur) !== n(b.fournisseur) || Math.abs(a.montantMinor - b.montantMinor) > 1) continue;
      out.push({
        cle: cleAnomalie('facture_en_double', a.ref, b.ref), type: 'facture_en_double', gravite: 'moyenne',
        objet: `Factures ${a.ref} et ${b.ref} : même fournisseur, même montant, à ${ecartJours(a.date, b.date)} jour(s)`,
        montantMinor: b.montantMinor, preuve: { factures: [a.ref, b.ref], montant_minor: b.montantMinor },
      });
    }
  }
  return out;
}

export type PieceJustificative = { ref: string; tiers: string; montantMinor: number; date: string; tolerance?: number };

const motsTiers = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(m => m.length >= 3);

/**
 * Sorties bancaires de familles qui appellent une pièce (marchandises,
 * fournitures, transport, publicité) sans facture, ticket ni dépense
 * justifiée qui leur corresponde (tiers commun, montant ± 2 % ou 1 €
 * — 3 % pour un ticket en couronnes —, 20 jours). Une anomalie par
 * famille, le détail par mois en preuve.
 */
export function justificatifsManquants(lignes: LigneClassee[], pieces: PieceJustificative[]): Anomalie[] {
  const FAMILLES = new Set(['achat_marchandise', 'fournitures', 'etiquette_transport', 'marketing']);
  const prises = new Set<string>();
  const sans = new Map<string, LigneClassee[]>();
  const tri = lignes.filter(l => FAMILLES.has(l.famille) && l.montantMinor < 0).sort((a, b) => a.jour.localeCompare(b.jour) || a.ref.localeCompare(b.ref));
  for (const l of tri) {
    const m = -l.montantMinor;
    const motsL = motsTiers(l.libelle);
    const p = pieces.find(x => !prises.has(x.ref)
      && Math.abs(x.montantMinor - m) <= Math.max(100, Math.round(m * (x.tolerance ?? 0.02)))
      && Math.abs(ecartJours(x.date, l.jour)) <= 20
      && (motsTiers(x.tiers).some(w => motsL.includes(w)) || (l.famille === 'achat_marchandise' && /kvitto/i.test(l.libelle))));
    if (p) { prises.add(p.ref); continue; }
    sans.set(l.famille, [...(sans.get(l.famille) || []), l]);
  }
  return Array.from(sans.entries()).map(([famille, ls]) => {
    const total = ls.reduce((s, l) => s - l.montantMinor, 0);
    const parMois: Record<string, number> = {};
    for (const l of ls) parMois[l.jour.slice(0, 7)] = (parMois[l.jour.slice(0, 7)] || 0) - l.montantMinor;
    return {
      cle: cleAnomalie('justificatif_manquant', famille), type: 'justificatif_manquant',
      gravite: total >= 10_000 ? 'haute' as const : total >= 2_000 ? 'moyenne' as const : 'basse' as const,
      objet: `${ls.length} sortie(s) « ${famille} » sans facture ni ticket retrouvés`,
      montantMinor: total,
      preuve: { famille, par_mois_minor: Object.entries(parMois).map(([m, v]) => `${m}:${v}`), lignes: ls.map(l => l.ref).slice(-30), total_minor: total },
    };
  });
}

export type EntreeRapprochement = {
  au: string;
  lignesCompta: LigneCompta[];
  lignesBanque: LigneClassee[];
  /** Solde bancaire réel (relevé importé), pour le comparer au livre. */
  soldeReelBanque: { minor: number; au: string } | null;
  factures: FactureFournisseur[];
  /** Factures, tickets et dépenses justifiées, pour les sorties bancaires. */
  pieces: PieceJustificative[];
  franchiseTva: boolean;
  comptes?: ComptesCles;
  regles?: RegleTitulaire[];
};

/** Tous les contrôles S10 sur un instantané : anomalies seulement, aucune correction. */
export function rapprocher(e: EntreeRapprochement): { anomalies: Anomalie[]; soldes: SoldeCompte[]; resultat: ResultatOdoo } {
  const c = e.comptes || COMPTES_DEFAUT;
  const soldes = soldesComptes(e.lignesCompta);
  const anomalies: Anomalie[] = [];

  anomalies.push(...tvaEnFranchise(soldes.map(x => ({ compte: x.compte, soldeMinor: x.soldeMinor })), e.franchiseTva));
  // Banque : livre (512) au jour du relevé contre solde réel.
  if (e.soldeReelBanque && e.lignesCompta.length) {
    const livre = e.lignesCompta.filter(l => l.compte === c.banque && l.jour <= e.soldeReelBanque!.au).reduce((t, l) => t + l.debitMinor - l.creditMinor, 0);
    anomalies.push(...soldeBancaire(livre, e.soldeReelBanque.minor, e.soldeReelBanque.au));
  }
  anomalies.push(...attenteVieillie(attenteParFamille(e.lignesCompta, c.attente, e.regles), e.au, 30));
  anomalies.push(...transitStripe(e.lignesCompta, c.transit, e.au));
  anomalies.push(...doublonsFactureBanque(e.factures, banqueEnCharge(e.lignesCompta, c.banque)));
  anomalies.push(...facturesEnDouble(e.factures));
  anomalies.push(...justificatifsManquants(e.lignesBanque, e.pieces));
  return { anomalies, soldes, resultat: resultatOdoo(e.lignesCompta) };
}

/** Types recalculés à chaque passage S10 (releve_incoherent naît à l'import et n'en fait pas partie). */
export const TYPES_S10 = ['tva_en_franchise', 'solde_banque', 'attente_vieillie', 'transit_stripe_non_lettre', 'doublon_facture_banque',
  'facture_en_double', 'justificatif_manquant', 'virement_a_justifier', 'mouvement_interne_non_nul'];
