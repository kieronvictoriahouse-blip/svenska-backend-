/* ═══════════════════════════════════════════════════════════════
   SUPPLY CHAIN & FINANCIAL ENGINE · types communs

   Règle n° 1 : ne jamais inventer un coût. Une valeur est soit lue dans
   une pièce (« reel »), soit calculée par une règle documentée
   (« estime »), soit « manquant » : sans montant, et jamais 0.

   Fiabilité : A source primaire rapprochée, B source primaire non
   rapprochée, C estimation par règle, D hypothèse, M manquant.

   Les montants circulent en unités mineures (centimes), entiers.
   ═══════════════════════════════════════════════════════════════ */

export const REGLE_VERSION = 'v1';

export type Statut = 'reel' | 'estime' | 'manquant';
export type Fiabilite = 'A' | 'B' | 'C' | 'D' | 'M';

export type Valeur =
  | { statut: 'reel' | 'estime'; fiabilite: 'A' | 'B' | 'C' | 'D'; minor: number; source: string; ref?: string | null }
  | { statut: 'manquant'; fiabilite: 'M'; minor: null; source: string; ref?: string | null };

const ORDRE_FIABILITE: Fiabilite[] = ['A', 'B', 'C', 'D', 'M'];

/** Euros → centimes, sans erreur d'arrondi binaire (0,1 + 0,2). */
export function versMinor(euros: number): number {
  if (!Number.isFinite(euros)) throw new Error('Montant non fini');
  return Math.round(Math.round(euros * 1000) / 10);
}

export const versEuros = (minor: number) => minor / 100;

export function reel(minor: number, source: string, fiabilite: 'A' | 'B' = 'A', ref: string | null = null): Valeur {
  verifierMinor(minor);
  return { statut: 'reel', fiabilite, minor, source, ref };
}

export function estime(minor: number, source: string, fiabilite: 'C' | 'D' = 'C', ref: string | null = null): Valeur {
  verifierMinor(minor);
  return { statut: 'estime', fiabilite, minor, source, ref };
}

export function manquant(source: string, ref: string | null = null): Valeur {
  return { statut: 'manquant', fiabilite: 'M', minor: null, source, ref };
}

function verifierMinor(minor: number) {
  if (!Number.isSafeInteger(minor)) throw new Error('Montant en centimes non entier : ' + minor);
}

/** La moins fiable des fiabilités. */
export function pireFiabilite(f: Fiabilite[]): Fiabilite {
  return f.reduce((pire, x) => ORDRE_FIABILITE.indexOf(x) > ORDRE_FIABILITE.indexOf(pire) ? x : pire, 'A' as Fiabilite);
}

export type Somme = {
  /** Total, ou null dès qu'un terme manque : jamais un total faux présenté comme complet. */
  minor: number | null;
  /** Somme des seuls termes connus, toujours accompagnée de la liste des manquants. */
  partielMinor: number;
  statut: Statut;
  fiabilite: Fiabilite;
  manquants: string[];
};

/** Additionne des valeurs signées (signe : +1 ou −1 par terme). */
export function additionner(termes: Array<{ valeur: Valeur; signe?: 1 | -1 }>): Somme {
  let partiel = 0;
  const manquants: string[] = [];
  const fiab: Fiabilite[] = [];
  let estimee = false;
  for (const { valeur, signe = 1 } of termes) {
    fiab.push(valeur.fiabilite);
    if (valeur.statut === 'manquant') { manquants.push(valeur.source); continue; }
    if (valeur.statut === 'estime') estimee = true;
    partiel += signe * valeur.minor;
  }
  const statut: Statut = manquants.length ? 'manquant' : estimee ? 'estime' : 'reel';
  return {
    minor: manquants.length ? null : partiel,
    partielMinor: partiel,
    statut,
    fiabilite: termes.length ? pireFiabilite(fiab) : 'A',
    manquants,
  };
}

export type Gravite = 'haute' | 'moyenne' | 'basse' | 'info';

export type Anomalie = {
  /** Clé stable : la même anomalie détectée deux fois ne crée qu'une ligne. */
  cle: string;
  type: string;
  gravite: Gravite;
  objet: string;
  montantMinor: number | null;
  /** Références et montants seulement, jamais de donnée personnelle. */
  preuve: Record<string, string | number | boolean | null | Array<string | number>>;
};

export const cleAnomalie = (type: string, ...parties: Array<string | number>) =>
  [type, ...parties.map(p => String(p).trim().toLowerCase().replace(/\s+/g, '_'))].join(':').slice(0, 200);

/** Jour ISO (AAAA-MM-JJ) d'une date ou d'un horodatage. */
export function jour(d: string | Date): string {
  if (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
  const x = typeof d === 'string' ? new Date(d) : d;
  if (Number.isNaN(x.getTime())) throw new Error('Date illisible : ' + d);
  return x.toISOString().slice(0, 10);
}

export function ecartJours(a: string, b: string): number {
  return Math.round((Date.parse(jour(b) + 'T00:00:00Z') - Date.parse(jour(a) + 'T00:00:00Z')) / 86_400_000);
}

export function ajouterJours(j: string, n: number): string {
  const d = new Date(jour(j) + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
