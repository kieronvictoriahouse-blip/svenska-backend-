import { ajouterJours, arrondi, ecartJours } from './commun';

/* ═══════════════════════════════════════════════════════════════
   PIE — RUPTURES ET VENTES PERDUES

   Même méthode que lib/velocity.ts : on rejoue le stock jour par jour
   depuis les réceptions et les ventes (box développées en sachets), les
   réceptions comptant avant les ventes du même jour, sans descendre
   sous zéro. velocity.ts ne l'expose pas (le rejeu vit dans une
   fonction asynchrone liée à Supabase, et ne garde que des totaux) :
   la partie pure est donc reprise ici, avec trois ajouts nécessaires
   aux épisodes de rupture :

   1. les ajustements manuels du journal de stock (inventaire, contrôle,
      remplacement) — sans eux, un produit entré par inventaire paraît
      en rupture permanente. Les ventes et réceptions du journal sont
      ignorées : elles sont déjà comptées par les commandes et les
      réceptions ;
   2. un jour où l'on a vendu est un jour disponible, quoi qu'en dise le
      rejeu ;
   3. le stock réel d'aujourd'hui fait foi pour l'épisode en cours.

   Ventes perdues d'un épisode :
     unités = taux de demande avant la rupture × jours de rupture × (1 − s)
   (jours plafonnés à la durée sur laquelle le taux a été mesuré),
   où s est le taux de substitution (réglage, hypothèse : une part des
   clients achète autre chose). Jamais le chiffre d'affaires historique
   d'un produit masqué : seulement des jours réellement sans stock,
   valorisés au taux mesuré quand le produit était disponible.
   ═══════════════════════════════════════════════════════════════ */

/** Fenêtre sur laquelle se mesure le taux de demande qui précède une rupture. */
export const FENETRE_AVANT_JOURS = 90;

export type Mouvements = {
  /** Entrées par jour (réceptions, ajustements positifs). */
  entrees: Record<string, number>;
  /** Sorties hors ventes par jour (ajustements négatifs, remplacements). */
  sorties: Record<string, number>;
  /** Ventes par jour, box développées en sachets : la demande. */
  ventes: Record<string, number>;
};

export type JourStock = { jour: string; stock: number; dispo: boolean; ventes: number };

/** Premier jour où le produit a existé à la vente (première entrée ou première vente). */
export function debutProduit(m: Mouvements): string | null {
  const jours = Object.keys(m.entrees).filter(j => m.entrees[j] > 0)
    .concat(Object.keys(m.ventes).filter(j => m.ventes[j] > 0)).sort();
  return jours[0] || null;
}

/**
 * Rejoue le stock de `debut` à `fin` inclus. `stock` = stock au moment
 * de vendre (après les entrées du jour). Un jour est disponible s'il y
 * avait du stock au moment de vendre ou si une vente a eu lieu.
 */
export function rejouer(m: Mouvements, debut: string, fin: string): { jours: JourStock[]; fiabilite: number } {
  const jours: JourStock[] = [];
  let stock = 0;
  let vendues = 0, couvertes = 0;
  for (let j = debut; j <= fin; j = ajouterJours(j, 1)) {
    stock += m.entrees[j] || 0;
    const v = m.ventes[j] || 0;
    const sorties = (m.sorties[j] || 0) + v;
    const auMomentDeVendre = stock;
    vendues += v;
    couvertes += Math.min(v, Math.max(0, auMomentDeVendre));
    jours.push({ jour: j, stock: Math.max(0, auMomentDeVendre), dispo: auMomentDeVendre > 0 || v > 0, ventes: v });
    stock -= sorties;
    if (stock < 0) stock = 0; // le passé n'est pas rejouable au négatif
  }
  /* Part des ventes que le rejeu sait expliquer. Basse : du stock est
     entré par un chemin invisible (saisie directe), et les « ruptures »
     du rejeu ne sont pas fiables. */
  return { jours, fiabilite: vendues > 0 ? couvertes / vendues : 1 };
}

export type Episode = { debut: string; fin: string | null; jours: number; en_cours: boolean };

/** Épisodes de rupture (jours non disponibles consécutifs) dans le rejeu. */
export function episodes(jours: JourStock[]): Episode[] {
  const out: Episode[] = [];
  let cur: Episode | null = null;
  for (const j of jours) {
    if (!j.dispo) {
      if (!cur) cur = { debut: j.jour, fin: null, jours: 0, en_cours: true };
      cur.jours += 1;
      cur.fin = j.jour;
    } else if (cur) {
      out.push({ ...cur, en_cours: false });
      cur = null;
    }
  }
  if (cur) out.push({ ...cur, fin: null, en_cours: true });
  return out;
}

/**
 * Réconcilie le rejeu avec le stock réel d'aujourd'hui.
 * - Disponible réel > 0 mais rejeu en rupture : le rejeu a manqué une
 *   entrée ; l'épisode ouvert est écarté (on ne surestime jamais).
 * - Disponible réel ≤ 0 mais rejeu en stock : l'épisode en cours
 *   commence au lendemain de la dernière vente (ou de la dernière
 *   entrée, à défaut).
 */
export function reconcilier(
  eps: Episode[], dispoReel: number, aujourdhui: string,
  derniereVente: string | null, derniereEntree: string | null,
): { episodes: Episode[]; ajuste: 'aucun' | 'ecarte' | 'ouvert' } {
  const ouvert = eps.length && eps[eps.length - 1].en_cours ? eps[eps.length - 1] : null;
  if (dispoReel > 0) {
    if (!ouvert) return { episodes: eps, ajuste: 'aucun' };
    return { episodes: eps.slice(0, -1), ajuste: 'ecarte' };
  }
  if (ouvert) return { episodes: eps, ajuste: 'aucun' };
  const depuis = derniereVente || derniereEntree;
  if (!depuis || depuis >= aujourdhui) return { episodes: eps, ajuste: 'aucun' };
  const debut = ajouterJours(depuis, 1);
  const jours = ecartJours(debut, aujourdhui) + 1;
  return { episodes: eps.concat([{ debut, fin: null, jours, en_cours: true }]), ajuste: 'ouvert' };
}

/**
 * Taux de demande par jour AVANT un épisode : ventes ÷ jours disponibles
 * sur la fenêtre qui précède. null si trop peu de jours disponibles.
 */
export function tauxAvant(jours: JourStock[], debutEpisode: string, fenetre: number, joursMin: number): { taux: number; joursDispo: number } | null {
  const de = ajouterJours(debutEpisode, -fenetre);
  let vendus = 0, dispo = 0;
  for (const j of jours) {
    if (j.jour < de || j.jour >= debutEpisode) continue;
    if (j.dispo) { dispo += 1; vendus += j.ventes; }
  }
  if (dispo < joursMin) return null;
  return { taux: vendus / dispo, joursDispo: dispo };
}

/** Taux corrigé des ruptures sur tout l'historique (même règle que velocity.ts). */
export function tauxGlobal(jours: JourStock[]): { taux: number; joursDispo: number; vendus: number } {
  let vendus = 0, dispo = 0;
  for (const j of jours) if (j.dispo) { dispo += 1; vendus += j.ventes; }
  return { taux: dispo > 0 ? vendus / dispo : 0, joursDispo: dispo, vendus };
}

export type VentePerdue = {
  debut: string;
  fin: string | null;
  en_cours: boolean;
  /** Jours de rupture comptés dans la fenêtre d'analyse. */
  jours: number;
  /** Jours valorisés : au plus la durée sur laquelle le taux a été mesuré. */
  jours_valorises: number;
  taux_jour: number;
  source_taux: 'avant_rupture' | 'historique' | 'velocite';
  /** Jours en stock sur lesquels le taux a été mesuré. */
  jours_mesure: number;
  unites: number;
  ca_eur: number;
  marge_eur: number | null;
};

/**
 * Ventes perdues par épisode, limitées à la fenêtre [aujourd'hui − fenetre, aujourd'hui].
 * `prixHt` et `margeUnit` sont ceux d'aujourd'hui ; marge null = coût inconnu.
 */
export function ventesPerdues(o: {
  episodes: Episode[];
  jours: JourStock[];
  aujourdhui: string;
  fenetre: number;
  joursMin: number;
  substitution: number;
  prixHt: number;
  margeUnit: number | null;
  repliTauxJour: number;
}): VentePerdue[] {
  const depuis = ajouterJours(o.aujourdhui, -o.fenetre + 1);
  const global = tauxGlobal(o.jours);
  const out: VentePerdue[] = [];
  for (const e of o.episodes) {
    const fin = e.fin || o.aujourdhui;
    if (fin < depuis) continue;
    const debutCompte = e.debut < depuis ? depuis : e.debut;
    const jours = ecartJours(debutCompte, fin) + 1;
    if (jours <= 0) continue;
    let taux = 0, mesure = 0;
    let source: VentePerdue['source_taux'] = 'avant_rupture';
    const avant = tauxAvant(o.jours, e.debut, FENETRE_AVANT_JOURS, o.joursMin);
    if (avant) { taux = avant.taux; mesure = avant.joursDispo; }
    else if (global.joursDispo >= o.joursMin) { taux = global.taux; mesure = global.joursDispo; source = 'historique'; }
    else if (o.repliTauxJour > 0) { taux = o.repliTauxJour; mesure = jours; source = 'velocite'; }
    if (taux <= 0) continue;
    /* On n'extrapole pas un taux au-delà de la durée sur laquelle il a
       été mesuré : trois ventes en trois semaines ne disent rien de trois
       mois. Sans ce plafond, un produit vendu brièvement puis épuisé
       « perdait » plus qu'il n'avait jamais vendu. */
    const valorises = Math.min(jours, mesure);
    const unites = taux * valorises * (1 - o.substitution);
    out.push({
      debut: e.debut, fin: e.en_cours ? null : e.fin, en_cours: e.en_cours, jours, jours_valorises: valorises,
      taux_jour: arrondi(taux, 4), source_taux: source, jours_mesure: mesure,
      unites: arrondi(unites, 2),
      ca_eur: arrondi(unites * o.prixHt, 2),
      marge_eur: o.margeUnit === null ? null : arrondi(unites * o.margeUnit, 2),
    });
  }
  return out;
}

/**
 * Série hebdomadaire de demande corrigée des ruptures, de la plus
 * ancienne à la plus récente, sur `semaines` semaines finissant
 * aujourd'hui et commençant au plus tôt au début du produit.
 *   7 jours disponibles   → ventes de la semaine
 *   4 à 6 jours            → ventes × 7 ÷ jours disponibles
 *   moins de 4 jours       → semaine censurée, retirée de la série
 */
export function serieHebdo(jours: JourStock[], aujourdhui: string, semaines: number, debut: string | null): { serie: number[]; censurees: number } {
  if (!debut) return { serie: [], censurees: 0 };
  const parJour: Record<string, JourStock> = {};
  for (const j of jours) parJour[j.jour] = j;
  const serie: number[] = [];
  let censurees = 0;
  for (let k = semaines - 1; k >= 0; k--) {
    const fin = ajouterJours(aujourdhui, -7 * k);
    const de = ajouterJours(fin, -6);
    if (de < debut) continue; // semaine antérieure au produit, ou incomplète
    let dispo = 0, ventes = 0;
    for (let i = 0; i < 7; i++) {
      const j = parJour[ajouterJours(de, i)];
      if (j?.dispo) { dispo += 1; ventes += j.ventes; }
    }
    if (dispo === 7) serie.push(ventes);
    else if (dispo >= 4) serie.push(ventes * 7 / dispo);
    else censurees += 1;
  }
  return { serie, censurees };
}
