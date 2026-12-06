import { type Anomalie, cleAnomalie, versMinor } from '../commun';

/* ═══════════════════════════════════════════════════════════════
   S07 / S10 · BANQUE IMPORTÉE (lecture seule, sans IA)

   L'abonnement Odoo gratuit n'a pas d'API, et aucune donnée bancaire
   brute ne part vers une IA : le titulaire exporte son relevé (Revolut
   Business ou lignes de relevé Odoo, CSV) et le dépose dans le
   back-office. Ce module le lit de façon déterministe :
   - garde la date, le montant, le libellé, l'état de rapprochement et
     le solde après opération ;
   - écarte tout le reste (IBAN, bénéficiaire, carte) ;
   - remplace dans le libellé le nom d'une personne par « [personne] » ;
   - classe chaque ligne par famille, règle citée.
   ═══════════════════════════════════════════════════════════════ */

export const FAMILLES_BANQUE = [
  'versement_stripe', 'etiquette_transport', 'urssaf', 'achat_marchandise', 'fournitures', 'marketing',
  'frais_bancaires', 'cashback', 'mouvement_interne', 'apport_retrait', 'virement_personne', 'autre_entree', 'autre_sortie',
] as const;
export type FamilleBanque = typeof FAMILLES_BANQUE[number];

export const LIBELLE_FAMILLE: Record<FamilleBanque, string> = {
  versement_stripe: 'Versements Stripe', etiquette_transport: 'Étiquettes et transport', urssaf: 'URSSAF',
  achat_marchandise: 'Achats de marchandises', fournitures: 'Fournitures et emballages', marketing: 'Publicité',
  frais_bancaires: 'Frais bancaires', cashback: 'Cashback', mouvement_interne: 'Mouvements internes (nets à zéro)',
  apport_retrait: 'Apports et retraits du titulaire', virement_personne: 'Virements à une personne (à justifier)',
  autre_entree: 'Autres entrées', autre_sortie: 'Autres sorties',
};

export type LigneBanque = {
  /** Identifiant de la ligne dans la source (ID Revolut, id Odoo) ou empreinte stable. */
  ref: string;
  jour: string;
  montantMinor: number;
  devise: string;
  /** Libellé déjà pseudonymisé. */
  libelle: string;
  /** Rapprochée dans Odoo (null : la source ne le dit pas). */
  rapprochee: boolean | null;
  /** Solde après l'opération, quand la source le donne (Revolut). */
  soldeApresMinor: number | null;
};

export type LigneClassee = LigneBanque & { famille: FamilleBanque; regle: string };

/* ─── CSV ────────────────────────────────────────────────────── */

/** CSV RFC 4180 : séparateur détecté (, ; ou tabulation), guillemets doublés, BOM retiré. */
export function lireCsv(texte: string): string[][] {
  const t = texte.replace(/^﻿/, '');
  const premiere = t.slice(0, t.search(/\r?\n/) === -1 ? t.length : t.search(/\r?\n/));
  const compte = (c: string) => premiere.split(c).length - 1;
  const sep = [';', '\t', ','].sort((a, b) => compte(b) - compte(a))[0];
  const lignes: string[][] = [];
  let champ = '', ligne: string[] = [], guillemets = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (guillemets) {
      if (c === '"' && t[i + 1] === '"') { champ += '"'; i++; }
      else if (c === '"') guillemets = false;
      else champ += c;
    } else if (c === '"' && champ === '') guillemets = true;
    else if (c === sep) { ligne.push(champ); champ = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      ligne.push(champ); champ = '';
      if (ligne.some(x => x.trim() !== '')) lignes.push(ligne);
      ligne = [];
    } else champ += c;
  }
  ligne.push(champ);
  if (ligne.some(x => x.trim() !== '')) lignes.push(ligne);
  return lignes;
}

const cleEntete = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Index de la première colonne dont l'en-tête correspond à l'un des noms (comparaison sans accents ni casse). */
export function colonne(entetes: string[], noms: string[]): number {
  const e = entetes.map(cleEntete);
  for (const n of noms) {
    const i = e.indexOf(cleEntete(n));
    if (i >= 0) return i;
  }
  return -1;
}

/** Montant écrit « 1 234,56 », « -1234.56 », « 1,234.56 » ou « (12,00) » → nombre. Null si illisible. */
export function lireMontant(s: string | undefined): number | null {
  if (s === undefined) return null;
  let x = s.trim().replace(/[\s  €]/g, '').replace(/^\((.*)\)$/, '-$1');
  if (!x) return null;
  if (/,\d{1,2}$/.test(x)) x = x.replace(/\./g, '').replace(',', '.');
  else x = x.replace(/,/g, '');
  const n = Number(x);
  return Number.isFinite(n) ? n : null;
}

/** Date « 2026-12-05 », « 2026-12-05 10:22:31 », « 05/12/2026 » → AAAA-MM-JJ. Null si illisible. */
export function lireDate(s: string | undefined): string | null {
  if (!s) return null;
  const x = s.trim();
  let m = x.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = x.match(/^(\d{2})[/.](\d{2})[/.](\d{4})/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return null;
}

/* ─── Pseudonymisation ───────────────────────────────────────── */

const DESTINATAIRES_CONNUS = /^(eur\b|stripe\b|plan\b|another\b|revolut\b|\[personne\])/i;

/**
 * Libellé sans nom de personne ni coordonnée : « Sent from Revolut To
 * <nom> » → « Sent from Revolut To [personne] ». Les poches Revolut
 * (« To EUR Pro »), Stripe et les marchands restent lisibles. Tout ce
 * qui suit un « to / from » inconnu est remplacé : mieux vaut perdre un
 * nom de marchand que garder un nom de personne.
 */
export function libelleSur(libelle: string): string {
  let x = String(libelle || '').replace(/\s+/g, ' ').trim();
  x = x.replace(/[^\s@]+@[^\s@]+\.[a-z]{2,}/gi, '[email]');
  x = x.replace(/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){2,7}(?:\s?[A-Z0-9]{1,4})?\b/g, '[iban]');
  x = x.replace(/\b(\d[ -]?){13,19}\b/g, '[carte]');
  const re = /\b(to|from)\s+/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(x))) {
    if (DESTINATAIRES_CONNUS.test(x.slice(m.index + m[0].length))) continue;
    x = x.slice(0, m.index) + m[1] + ' [personne]';
    break;
  }
  return x.slice(0, 200);
}

/* ─── Formats reconnus ───────────────────────────────────────── */

export type FormatReleve = 'revolut_csv' | 'odoo_csv';
export type LectureReleve = { format: FormatReleve; lignes: LigneBanque[]; rejets: string[] };

/** Empreinte courte et stable (FNV-1a 64 bits) : ref d'une ligne sans identifiant. */
export function empreinte(s: string): string {
  let h = BigInt('0xcbf29ce484222325');
  const p = BigInt('0x100000001b3');
  const octets = new TextEncoder().encode(s);
  for (let i = 0; i < octets.length; i++) { h ^= BigInt(octets[i]); h = (h * p) & BigInt('0xffffffffffffffff'); }
  return h.toString(16).padStart(16, '0');
}

/**
 * Relevé Revolut Business (« Date completed (UTC) », « Description »,
 * « Total amount », « Balance », « State ») ou Revolut personnel
 * (« Completed Date », « Amount », « Fee »), ou lignes de relevé Odoo
 * exportées (« Date », « Libellé », « Montant », « Est rapproché »).
 * Seules les opérations terminées comptent ; les autres sont rejetées
 * avec leur motif.
 */
export function lireReleve(texte: string): LectureReleve {
  const csv = lireCsv(texte);
  if (csv.length < 2) throw new Error('Relevé vide ou illisible');
  const [entetes, ...corps] = csv;
  const rejets: string[] = [];
  const iDateRev = colonne(entetes, ['Date completed (UTC)', 'Completed Date', 'Date completed']);
  if (iDateRev >= 0) {
    const iDesc = colonne(entetes, ['Description']);
    const iTotal = colonne(entetes, ['Total amount']);
    const iMontant = colonne(entetes, ['Amount']);
    const iFrais = colonne(entetes, ['Fee']);
    const iSolde = colonne(entetes, ['Balance']);
    const iEtat = colonne(entetes, ['State']);
    const iId = colonne(entetes, ['ID']);
    const iDevise = colonne(entetes, ['Payment currency', 'Currency']);
    if (iDesc < 0 || (iTotal < 0 && iMontant < 0)) throw new Error('Relevé Revolut : colonnes Description et Amount attendues');
    const lignes: LigneBanque[] = [];
    corps.forEach((l, n) => {
      const etat = iEtat >= 0 ? (l[iEtat] || '').trim().toUpperCase() : 'COMPLETED';
      if (etat !== 'COMPLETED') { rejets.push(`ligne ${n + 2} : état ${etat || 'vide'}`); return; }
      const jour = lireDate(l[iDateRev]);
      const total = iTotal >= 0 ? lireMontant(l[iTotal]) : null;
      const brut = iMontant >= 0 ? lireMontant(l[iMontant]) : null;
      const frais = iFrais >= 0 ? lireMontant(l[iFrais]) ?? 0 : 0;
      // Revolut personnel : Amount hors frais, Fee positif à retirer ; Business : Total amount = Amount − Fee déjà signé.
      const montant = total ?? (brut === null ? null : brut - Math.abs(frais));
      if (!jour || montant === null) { rejets.push(`ligne ${n + 2} : date ou montant illisible`); return; }
      const solde = iSolde >= 0 ? lireMontant(l[iSolde]) : null;
      const libelle = libelleSur(l[iDesc] || '');
      const id = iId >= 0 ? (l[iId] || '').trim() : '';
      lignes.push({
        ref: id ? 'rev:' + id.slice(0, 80) : 'rev:' + empreinte([jour, montant, l[iDesc], solde, n].join('|')),
        jour, montantMinor: versMinor(montant), devise: (iDevise >= 0 && /^[A-Z]{3}$/.test((l[iDevise] || '').trim()) ? l[iDevise].trim() : 'EUR'),
        libelle, rapprochee: null, soldeApresMinor: solde === null ? null : versMinor(solde),
      });
    });
    return { format: 'revolut_csv', lignes, rejets };
  }
  const iDate = colonne(entetes, ['Date', 'date']);
  const iLib = colonne(entetes, ['Libellé', 'Label', 'payment_ref', 'Référence du paiement', 'Payment Reference', 'Description']);
  const iMont = colonne(entetes, ['Montant', 'Amount', 'amount']);
  if (iDate < 0 || iLib < 0 || iMont < 0) throw new Error('Format non reconnu : export Revolut (Date completed, Description, Amount) ou lignes de relevé Odoo (Date, Libellé, Montant) attendus');
  const iRap = colonne(entetes, ['Est rapproché', 'Rapproché', 'Is Reconciled', 'is_reconciled']);
  const iId = colonne(entetes, ['ID', 'id']);
  const lignes: LigneBanque[] = [];
  corps.forEach((l, n) => {
    const jour = lireDate(l[iDate]);
    const montant = lireMontant(l[iMont]);
    if (!jour || montant === null) { rejets.push(`ligne ${n + 2} : date ou montant illisible`); return; }
    const rap = iRap >= 0 ? (l[iRap] || '').trim().toLowerCase() : '';
    const id = iId >= 0 ? (l[iId] || '').trim() : '';
    lignes.push({
      ref: id ? 'odoo:' + id.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 80) : 'odoo:' + empreinte([jour, montant, l[iLib], n].join('|')),
      jour, montantMinor: versMinor(montant), devise: 'EUR', libelle: libelleSur(l[iLib] || ''),
      rapprochee: rap === '' ? null : ['vrai', 'true', '1', 'oui', 'yes'].includes(rap), soldeApresMinor: null,
    });
  });
  return { format: 'odoo_csv', lignes, rejets };
}

/* ─── Classement ─────────────────────────────────────────────── */

export type RegleTitulaire = { motif: string; famille: FamilleBanque; sens?: 'entree' | 'sortie' };

/** Règles par défaut, dans l'ordre : la première qui correspond l'emporte. */
const REGLES: Array<{ nom: string; re: RegExp; famille: FamilleBanque; sens?: 'entree' | 'sortie' }> = [
  { nom: 'migration de solde', re: /balance migration/i, famille: 'mouvement_interne' },
  { nom: 'poche Revolut', re: /^(to|from) eur\b/i, famille: 'apport_retrait' },
  { nom: 'versement Stripe', re: /stripe/i, famille: 'versement_stripe', sens: 'entree' },
  { nom: 'cashback', re: /cashback/i, famille: 'cashback', sens: 'entree' },
  { nom: 'URSSAF', re: /urssaf/i, famille: 'urssaf' },
  { nom: 'transporteur', re: /upela|la ?poste|colissimo|chronopost|mondial ?relay|boxtal|sendcloud|packlink|\bugo\b|fedex|\btnt\b|\bdhl\b|\bups\b/i, famille: 'etiquette_transport' },
  { nom: 'ticket de course remboursé', re: /kvitto/i, famille: 'achat_marchandise' },
  { nom: 'grossiste ou magasin alimentaire', re: /normal|gek[aå]s|\bica\b|\bcoop\b|lidl|willys|hemk[oö]p|city ?gross|\bmaxi\b|metro\b/i, famille: 'achat_marchandise' },
  { nom: 'fournitures', re: /bv ?store|bureau ?vall|val-?pap|ikea|dromebureau|amazon|\baction\b|raja|cultura/i, famille: 'fournitures' },
  { nom: 'publicité', re: /google ?\*?ads|facebk|facebook|meta ?ads|tiktok/i, famille: 'marketing' },
  { nom: 'frais bancaires', re: /\bfee\b|frais|commission|plan fee|abonnement revolut/i, famille: 'frais_bancaires' },
  { nom: 'virement à une personne', re: /\[personne\]|sent from revolut/i, famille: 'virement_personne' },
];

/** Règles du titulaire (réglage banque.regles) : sous-chaîne, sans expression régulière. */
export function validerReglesBanque(v: unknown): { ok: true; valeur: RegleTitulaire[] } | { ok: false; erreur: string } {
  if (!Array.isArray(v) || v.length > 100) return { ok: false, erreur: 'liste de 100 règles au plus attendue' };
  const out: RegleTitulaire[] = [];
  for (const r of v) {
    const motif = typeof r?.motif === 'string' ? r.motif.trim() : '';
    if (motif.length < 2 || motif.length > 60) return { ok: false, erreur: 'motif de 2 à 60 caractères attendu' };
    if (!FAMILLES_BANQUE.includes(r?.famille)) return { ok: false, erreur: 'famille inconnue : ' + String(r?.famille) };
    if (r.sens !== undefined && r.sens !== 'entree' && r.sens !== 'sortie') return { ok: false, erreur: 'sens : entree ou sortie' };
    out.push({ motif, famille: r.famille, ...(r.sens ? { sens: r.sens } : {}) });
  }
  return { ok: true, valeur: out };
}

export function classerLigne(l: LigneBanque, titulaire: RegleTitulaire[] = []): LigneClassee {
  const sens = l.montantMinor >= 0 ? 'entree' : 'sortie';
  const lib = l.libelle.toLowerCase();
  for (const r of titulaire) {
    if ((!r.sens || r.sens === sens) && lib.includes(r.motif.toLowerCase())) return { ...l, famille: r.famille, regle: 'titulaire : ' + r.motif };
  }
  for (const r of REGLES) {
    if ((!r.sens || r.sens === sens) && r.re.test(l.libelle)) return { ...l, famille: r.famille, regle: r.nom };
  }
  return { ...l, famille: sens === 'entree' ? 'autre_entree' : 'autre_sortie', regle: 'aucune règle' };
}

/* ─── Solde et synthèses ─────────────────────────────────────── */

export type SoldeBanque = {
  minor: number;
  au: string;
  /** « releve » : solde donné par la banque ; « calcule » : ouverture + lignes. */
  mode: 'releve' | 'calcule';
  ouvertureMinor: number | null;
  lignes: number;
  /** Écart entre le solde du relevé et ouverture + lignes (null si non vérifiable). */
  ecartMinor: number | null;
};

/**
 * Solde bancaire : celui du relevé (dernière ligne qui le donne) quand il
 * existe, sinon ouverture + somme des lignes. Sans l'un ni l'autre : null,
 * jamais 0.
 */
export function soldeBanque(lignes: LigneBanque[], ouvertureMinor: number | null): SoldeBanque | null {
  if (!lignes.length) return null;
  const tri = lignes.map((l, i) => ({ l, i })).sort((a, b) => a.l.jour.localeCompare(b.l.jour) || a.i - b.i).map(x => x.l);
  const au = tri[tri.length - 1].jour;
  const somme = tri.reduce((s, l) => s + l.montantMinor, 0);
  const calcule = ouvertureMinor === null ? null : ouvertureMinor + somme;
  const avecSolde = tri.filter(l => l.soldeApresMinor !== null);
  if (avecSolde.length) {
    const dernier = avecSolde[avecSolde.length - 1];
    return { minor: dernier.soldeApresMinor as number, au: dernier.jour, mode: 'releve', ouvertureMinor, lignes: tri.length,
      ecartMinor: calcule === null ? null : (dernier.soldeApresMinor as number) - calcule };
  }
  if (calcule === null) return null;
  return { minor: calcule, au, mode: 'calcule', ouvertureMinor, lignes: tri.length, ecartMinor: null };
}

/**
 * Ouverture déduite d'un relevé Revolut : solde après la première ligne
 * moins son montant. Les lignes d'un même jour gardent l'ordre du fichier.
 */
export function ouvertureDeduite(lignes: LigneBanque[]): number | null {
  const tri = lignes.map((l, i) => ({ l, i })).sort((a, b) => a.l.jour.localeCompare(b.l.jour) || a.i - b.i);
  const p = tri.find(x => x.l.soldeApresMinor !== null);
  if (!p || p !== tri[0]) return null;
  return (p.l.soldeApresMinor as number) - p.l.montantMinor;
}

export type ResumeFamille = { mois: string; famille: FamilleBanque; lignes: number; entreesMinor: number; sortiesMinor: number };

export function resumeParMois(lignes: LigneClassee[]): ResumeFamille[] {
  const m = new Map<string, ResumeFamille>();
  for (const l of lignes) {
    const k = l.jour.slice(0, 7) + '|' + l.famille;
    const r = m.get(k) || { mois: l.jour.slice(0, 7), famille: l.famille, lignes: 0, entreesMinor: 0, sortiesMinor: 0 };
    r.lignes++;
    if (l.montantMinor >= 0) r.entreesMinor += l.montantMinor; else r.sortiesMinor += -l.montantMinor;
    m.set(k, r);
  }
  return Array.from(m.values()).sort((a, b) => a.mois.localeCompare(b.mois) || a.famille.localeCompare(b.famille));
}

/**
 * Paiements URSSAF lus en banque, rattachés au mois de chiffre
 * d'affaires qu'ils règlent. Hypothèse documentée : déclaration
 * mensuelle, prélèvement le mois suivant (paiement en M → CA de M − 1).
 * Le réglage cotisations.urssaf_payees, quand il existe pour un mois,
 * l'emporte.
 */
export function urssafParPeriode(lignes: LigneClassee[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of lignes) {
    if (l.famille !== 'urssaf' || l.montantMinor >= 0) continue;
    const [a, m] = l.jour.split('-').map(Number);
    const periode = new Date(Date.UTC(a, m - 2, 1)).toISOString().slice(0, 7);
    out[periode] = (out[periode] || 0) + -l.montantMinor;
  }
  return out;
}

/* ─── Anomalies propres à la banque ──────────────────────────── */

/** Mouvements internes qui ne s'annulent pas (une migration de solde sans sa contrepartie). */
export function mouvementsInternesNonNuls(lignes: LigneClassee[]): Anomalie[] {
  const internes = lignes.filter(l => l.famille === 'mouvement_interne');
  const net = internes.reduce((s, l) => s + l.montantMinor, 0);
  if (!internes.length || net === 0) return [];
  return [{
    cle: cleAnomalie('mouvement_interne_non_nul'), type: 'mouvement_interne_non_nul', gravite: 'moyenne',
    objet: `Mouvements internes non compensés (${internes.length} ligne(s))`,
    montantMinor: Math.abs(net), preuve: { lignes: internes.map(l => l.ref).slice(0, 20), net_minor: net },
  }];
}

/**
 * Virements à une personne : remboursements d'acheteur, de frais avancés
 * ou retraits ? Le relevé ne le dit pas : chacun doit avoir sa pièce
 * (ticket, note de frais), rattachée ligne à ligne dans le back-office.
 * Une seule anomalie, le détail par mois en preuve.
 */
export function virementsAJustifier(lignes: LigneClassee[], justifiees: Set<string>): Anomalie[] {
  const ls = lignes.filter(l => l.famille === 'virement_personne' && l.montantMinor < 0 && !justifiees.has(l.ref));
  if (!ls.length) return [];
  const total = ls.reduce((s, l) => s - l.montantMinor, 0);
  const parMois: Record<string, number> = {};
  for (const l of ls) parMois[l.jour.slice(0, 7)] = (parMois[l.jour.slice(0, 7)] || 0) - l.montantMinor;
  return [{
    cle: cleAnomalie('virement_a_justifier'), type: 'virement_a_justifier', gravite: total >= 10_000 ? 'haute' : 'moyenne',
    objet: `${ls.length} virement(s) à une personne sans pièce rattachée (ticket, note de frais)`,
    montantMinor: total,
    preuve: { par_mois_minor: Object.entries(parMois).sort().map(([m, v]) => `${m}:${v}`), lignes: ls.map(l => l.ref).slice(-30), total_minor: total },
  }];
}

/** Un relevé dont le solde annoncé ne colle pas à ouverture + lignes : ligne manquante ou en double. */
export function releveIncoherent(s: SoldeBanque | null): Anomalie[] {
  if (!s || s.ecartMinor === null || s.ecartMinor === 0) return [];
  return [{
    cle: cleAnomalie('releve_incoherent', s.au.slice(0, 7)), type: 'releve_incoherent', gravite: 'haute',
    objet: 'Relevé importé : le solde de la banque ne correspond pas à l’ouverture plus les lignes (ligne manquante ou en double ?)',
    montantMinor: Math.abs(s.ecartMinor), preuve: { solde_releve_minor: s.minor, ouverture_minor: s.ouvertureMinor, ecart_minor: s.ecartMinor, au: s.au },
  }];
}
