import { ajouterJours, borne, type Saison, type BorneSaison } from './commun';

/* ═══════════════════════════════════════════════════════════════
   PIE — PRÉVISION DE LA DEMANDE (petits volumes intermittents)

   La boutique vend quelques unités par produit et par mois : la
   plupart des semaines sont à zéro. Une moyenne mobile ou un lissage
   exponentiel simple y oscillent après chaque vente ; la méthode de
   référence est celle de Croston, qui lisse séparément la taille des
   ventes et l'intervalle entre deux ventes, avec la correction de biais
   de Syntetos–Boylan (SBA, facteur 1 − α/2).

   Le choix se fait par la classification de Syntetos–Boylan–Croston :
     ADI = intervalle moyen entre deux semaines avec demande
     CV² = carré du coefficient de variation des tailles non nulles
     ADI < 1,32 et CV² < 0,49 → régulière   → lissage exponentiel simple
     ADI < 1,32 et CV² ≥ 0,49 → erratique   → lissage exponentiel simple
     ADI ≥ 1,32 et CV² < 0,49 → intermittente → SBA
     ADI ≥ 1,32 et CV² ≥ 0,49 → sporadique  → SBA

   La série est la demande hebdomadaire CORRIGÉE DES RUPTURES (voir
   ruptures.ts) : une semaine sans stock n'est pas une semaine sans
   demande.

   Incertitude : loi de Poisson quand la variance ne dépasse pas la
   moyenne, binomiale négative (même moyenne, rapport variance/moyenne
   observé) quand la demande est surdispersée — le cas courant des
   achats groupés. Le p90 de l'horizon en découle.
   ═══════════════════════════════════════════════════════════════ */

export const ADI_SEUIL = 1.32;
export const CV2_SEUIL = 0.49;

export type Classe = 'regulier' | 'erratique' | 'intermittent' | 'sporadique' | 'insuffisant' | 'sans_demande';
export type Methode = 'sba' | 'ses' | 'moyenne' | 'aucune';

/** Classification ADI / CV² d'une série hebdomadaire. */
export function classer(serie: number[]): { classe: Classe; adi: number | null; cv2: number | null; nonNuls: number } {
  const tailles = serie.filter(x => x > 0);
  const nonNuls = tailles.length;
  if (!nonNuls) return { classe: 'sans_demande', adi: null, cv2: null, nonNuls };
  const adi = serie.length / nonNuls;
  const m = tailles.reduce((s, x) => s + x, 0) / nonNuls;
  const v = tailles.reduce((s, x) => s + (x - m) * (x - m), 0) / nonNuls;
  const cv2 = m > 0 ? v / (m * m) : 0;
  if (nonNuls < 2) return { classe: 'insuffisant', adi, cv2, nonNuls };
  const classe: Classe = adi < ADI_SEUIL
    ? (cv2 < CV2_SEUIL ? 'regulier' : 'erratique')
    : (cv2 < CV2_SEUIL ? 'intermittent' : 'sporadique');
  return { classe, adi, cv2, nonNuls };
}

/**
 * Croston, avec ou sans correction SBA. Renvoie la demande par période.
 * Initialisation : première taille non nulle, et son rang (1-indexé)
 * comme premier intervalle.
 */
export function croston(serie: number[], alpha: number, sba = true): number {
  const i0 = serie.findIndex(x => x > 0);
  if (i0 < 0) return 0;
  let z = serie[i0];
  let p = i0 + 1;
  let q = 0;
  for (let t = i0 + 1; t < serie.length; t++) {
    q += 1;
    if (serie[t] > 0) {
      z += alpha * (serie[t] - z);
      p += alpha * (q - p);
      q = 0;
    }
  }
  const f = z / p;
  return sba ? (1 - alpha / 2) * f : f;
}

/** Lissage exponentiel simple, niveau initial = moyenne des 4 premières périodes. */
export function lissageSimple(serie: number[], alpha: number): number {
  if (!serie.length) return 0;
  const k = Math.min(4, serie.length);
  let l = serie.slice(0, k).reduce((s, x) => s + x, 0) / k;
  for (let t = k; t < serie.length; t++) l += alpha * (serie[t] - l);
  return Math.max(0, l);
}

/** Rapport variance / moyenne d'une série (1 si indéterminé). */
export function rapportDispersion(serie: number[]): number {
  if (serie.length < 2) return 1;
  const m = serie.reduce((s, x) => s + x, 0) / serie.length;
  if (m <= 0) return 1;
  const v = serie.reduce((s, x) => s + (x - m) * (x - m), 0) / (serie.length - 1);
  return Math.max(1, v / m);
}

export type PrevisionHebdo = {
  methode: Methode;
  classe: Classe;
  adi: number | null;
  cv2: number | null;
  /** Demande moyenne par semaine, avant saisonnalité. */
  hebdo: number;
  vmr: number;
  semaines: number;
  nonNuls: number;
  confiance: number;
};

/**
 * Prévision hebdomadaire. `repliHebdo` sert quand la série est trop
 * courte (moins de 4 semaines exploitables ou une seule vente) : c'est
 * le taux corrigé des ruptures mesuré sur tout l'historique.
 */
export function prevoirHebdo(serie: number[], alpha: number, repliHebdo = 0): PrevisionHebdo {
  const c = classer(serie);
  const vmr = rapportDispersion(serie);
  const confiance = borne(Math.min(1, c.nonNuls / 8) * Math.min(1, serie.length / 13), 0, 1);
  const base = { classe: c.classe, adi: c.adi, cv2: c.cv2, vmr, semaines: serie.length, nonNuls: c.nonNuls };
  if (serie.length < 4 || c.classe === 'insuffisant' || c.classe === 'sans_demande') {
    const moyenne = serie.length ? serie.reduce((s, x) => s + x, 0) / serie.length : 0;
    const hebdo = Math.max(moyenne, repliHebdo > 0 && serie.length < 4 ? repliHebdo : 0);
    if (hebdo <= 0) return { ...base, methode: 'aucune', hebdo: 0, confiance: 0 };
    return { ...base, methode: 'moyenne', hebdo, confiance: Math.min(confiance, 0.3) };
  }
  if (c.classe === 'intermittent' || c.classe === 'sporadique') {
    return { ...base, methode: 'sba', hebdo: croston(serie, alpha, true), confiance };
  }
  return { ...base, methode: 'ses', hebdo: lissageSimple(serie, alpha), confiance };
}

/* ─── Saisonnalité ────────────────────────────────────────────── */

/** Dimanche de Pâques (calendrier grégorien, algorithme de Meeus). */
export function paques(annee: number): string {
  const a = annee % 19, b = Math.floor(annee / 100), c = annee % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mois = Math.floor((h + l - 7 * m + 114) / 31), jour = ((h + l - 7 * m + 114) % 31) + 1;
  return `${annee}-${String(mois).padStart(2, '0')}-${String(jour).padStart(2, '0')}`;
}

function borneDate(b: BorneSaison, annee: number): string | null {
  if (typeof b === 'string') return /^\d{2}-\d{2}$/.test(b) ? `${annee}-${b}` : null;
  if (b && typeof b === 'object' && Number.isFinite(Number((b as any).paques))) return ajouterJours(paques(annee), Number((b as any).paques));
  return null;
}

/** La saison s'applique-t-elle au produit (étiquettes ou catégorie) ? */
export function saisonConcerne(s: Saison, etiquettes: string[]): boolean {
  if (!s.tags || !s.tags.length) return true;
  const mien = new Set(etiquettes.map(x => x.toLowerCase()));
  return s.tags.some(t => mien.has(String(t).toLowerCase()));
}

/** Le jour tombe-t-il dans la fenêtre (une fenêtre peut chevaucher le Nouvel An) ? */
export function dansSaison(s: Saison, jour: string): boolean {
  const annee = Number(jour.slice(0, 4));
  for (const a of [annee - 1, annee]) {
    const d = borneDate(s.debut, a);
    let f = borneDate(s.fin, a);
    if (!d || !f) return false;
    if (f < d) f = borneDate(s.fin, a + 1);
    if (f && jour >= d && jour <= f) return true;
  }
  return false;
}

export function facteurJour(jour: string, saisons: Saison[], etiquettes: string[]): number {
  let f = 1;
  for (const s of saisons) if (saisonConcerne(s, etiquettes) && dansSaison(s, jour)) f *= s.facteur;
  return f;
}

/** Facteur saisonnier moyen sur [debut, debut + jours[. */
export function facteurMoyen(debut: string, jours: number, saisons: Saison[], etiquettes: string[]): number {
  const n = Math.max(1, Math.round(jours));
  let s = 0;
  for (let i = 0; i < n; i++) s += facteurJour(ajouterJours(debut, i), saisons, etiquettes);
  return s / n;
}

/* ─── Loi de la demande sur l'horizon ─────────────────────────── */

export type Loi = 'poisson' | 'binomiale_negative';

/** Probabilités P(D = k) pour k = 0..kmax, moyenne mu, rapport variance/moyenne vmr. */
export function masses(mu: number, vmr: number, kmax: number): { loi: Loi; p: number[] } {
  const p: number[] = [];
  if (mu <= 0) { p.push(1); for (let k = 1; k <= kmax; k++) p.push(0); return { loi: 'poisson', p }; }
  if (vmr <= 1.05) {
    let pk = Math.exp(-mu);
    for (let k = 0; k <= kmax; k++) { p.push(pk); pk = pk * mu / (k + 1); }
    return { loi: 'poisson', p };
  }
  // Binomiale négative : variance = mu × vmr ⇒ r = mu / (vmr − 1), q = 1 / vmr.
  const r = mu / (vmr - 1);
  const q = 1 / vmr;
  let pk = Math.pow(q, r);
  for (let k = 0; k <= kmax; k++) { p.push(pk); pk = pk * (k + r) / (k + 1) * (1 - q); }
  return { loi: 'binomiale_negative', p };
}

/** Borne supérieure raisonnable du support pour une moyenne et une dispersion données. */
const kmaxPour = (mu: number, vmr: number) => Math.ceil(mu + 12 * Math.sqrt(Math.max(1, mu * Math.max(1, vmr))) + 10);

/** Quantile q de la demande sur l'horizon (entier). */
export function quantile(mu: number, vmr: number, q: number): { valeur: number; loi: Loi } {
  if (mu <= 0) return { valeur: 0, loi: 'poisson' };
  if (mu > 400) {
    // Approximation normale : les petites moyennes du catalogue n'y arrivent jamais.
    const z = q >= 0.99 ? 2.326 : q >= 0.95 ? 1.645 : q >= 0.9 ? 1.2816 : q >= 0.8 ? 0.8416 : 0;
    return { valeur: Math.ceil(mu + z * Math.sqrt(mu * Math.max(1, vmr))), loi: vmr <= 1.05 ? 'poisson' : 'binomiale_negative' };
  }
  const { loi, p } = masses(mu, vmr, kmaxPour(mu, vmr));
  let cumul = 0;
  for (let k = 0; k < p.length; k++) { cumul += p[k]; if (cumul >= q) return { valeur: k, loi }; }
  return { valeur: p.length - 1, loi };
}

/**
 * P(D ≥ n) pour n = 1..nmax (index n−1). Sert à l'optimisation : la
 * n-ième unité en stock ne se vend sur l'horizon que si la demande
 * atteint n. Les rendements sont donc décroissants par construction.
 */
export function probasAuMoins(mu: number, vmr: number, nmax: number): number[] {
  const out: number[] = [];
  if (nmax <= 0) return out;
  if (mu <= 0) { for (let n = 1; n <= nmax; n++) out.push(0); return out; }
  const { p } = masses(mu, vmr, Math.max(nmax, kmaxPour(mu, vmr)));
  let cumul = 0; // P(D ≤ n − 1)
  for (let n = 1; n <= nmax; n++) {
    cumul += p[n - 1] || 0;
    out.push(borne(1 - cumul, 0, 1));
  }
  return out;
}

/** P(D ≥ n) pour n quelconque (n ≤ 0 ⇒ 1). */
export function probaAuMoins(mu: number, vmr: number, n: number): number {
  if (n <= 0) return 1;
  return probasAuMoins(mu, vmr, n)[n - 1] ?? 0;
}
