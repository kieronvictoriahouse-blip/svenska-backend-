import { ajouterJours, arrondi, borne, COMPOSANTES, ecartJours, type Composante, type Motif, type Saison } from './commun';
import { dansSaison, saisonConcerne } from './prevision';

/* ═══════════════════════════════════════════════════════════════
   PIE — SCORE D'OPPORTUNITÉ PRODUIT (9 composantes)

   score = Σ poids_i × composante_i ÷ Σ poids_i, chaque composante entre
   0 et 1, poids réglables (growth.settings « pie.score.poids »).

   Une composante sans donnée (Search Console, Merchant ou Google Ads
   pas encore branchés, produit trop neuf) n'est pas inventée : elle
   prend la valeur neutre 0,5, l'explication le dit, et la qualité des
   données du produit baisse d'autant (part des poids réellement
   mesurés). Les scores restent comparables d'un produit à l'autre.

   Marge : la marge unitaire après coût de revient, en attendant la
   contribution par produit du Conversion Engine (contrat C06) ; quand
   elle est fournie (`contribution`), elle la remplace.
   ═══════════════════════════════════════════════════════════════ */

export const NEUTRE = 0.5;
/** Un produit plus jeune n'a pas d'historique de demande exploitable (même seuil que lib/reappro.ts). */
export const NEUF_JOURS = 45;

export type EntreeScore = {
  id: string;
  /** Ventes 90 j corrigées des ruptures (unités). */
  ventes90: number;
  alertes: number;
  ageJours: number | null;
  margeUnit: number | null;
  /** Contribution unitaire C06 (Conversion Engine), si livrée. */
  contribution?: number | null;
  enStock: boolean;
  couverture: number | null;
  acheteurs: number;
  racheteurs: number;
  categorie: string | null;
  etiquettes: string[];
  frais: boolean;
  retraitSeul: boolean;
  precommande: boolean;
  externes?: { impressions_gsc?: number | null; impressions_merchant?: number | null; clics?: number | null; commandes_clics?: number | null; potentiel_seo?: number | null; cpc?: number | null } | null;
};

export type DetailComposante = { valeur: number | null; utilisee: number; poids: number; explication: Motif };
export type Score = {
  id: string;
  score: number;
  data_quality: number;
  composantes: Record<Composante, DetailComposante>;
};

/** Rang centile (0..1) de x dans une population ; égalités au rang moyen. */
export function rangCentile(x: number, population: number[]): number {
  if (population.length <= 1) return NEUTRE;
  let inf = 0, egal = 0;
  for (const v of population) { if (v < x) inf += 1; else if (v === x) egal += 1; }
  return borne((inf + (egal - 1) / 2) / (population.length - 1), 0, 1);
}

/** Proximité d'un événement du calendrier : 1 pendant la fenêtre, décroît sur les 60 jours qui la précèdent. */
export function proximiteSaison(aujourdhui: string, saisons: Saison[], etiquettes: string[]): { valeur: number; code: string | null } {
  let best = 0, code: string | null = null;
  for (const s of saisons) {
    if (!s.tags || !s.tags.length || !saisonConcerne(s, etiquettes)) continue; // seules les saisons liées au produit
    for (let k = 0; k <= 60; k++) {
      if (dansSaison(s, ajouterJours(aujourdhui, k))) {
        const v = 1 - k / 60;
        if (v > best) { best = v; code = s.code; }
        break;
      }
    }
  }
  return { valeur: arrondi(best, 3), code };
}

export function scorer(entrees: EntreeScore[], o: { poids: Record<Composante, number>; couvertureOkJours: number; poidsImpression: number; saisons: Saison[]; aujourdhui: string }): Score[] {
  const demandeBrute = (e: EntreeScore) => e.ventes90 + e.alertes
    + o.poidsImpression * ((e.externes?.impressions_gsc || 0) + (e.externes?.impressions_merchant || 0));
  const connus = entrees.filter(e => !(e.ageJours !== null && e.ageJours < NEUF_JOURS && e.ventes90 === 0));
  const popDemande = connus.map(demandeBrute);
  const margeDe = (e: EntreeScore) => (e.contribution ?? null) !== null ? Number(e.contribution) : e.margeUnit;
  const popMarge = entrees.map(margeDe).filter((m): m is number => m !== null);

  // Réachat lissé vers la moyenne de la catégorie (a priori de 5 acheteurs).
  const parCat: Record<string, { a: number; r: number }> = {};
  let totA = 0, totR = 0;
  for (const e of entrees) {
    const k = e.categorie || '_';
    const c = parCat[k] || (parCat[k] = { a: 0, r: 0 });
    c.a += e.acheteurs; c.r += e.racheteurs; totA += e.acheteurs; totR += e.racheteurs;
  }
  const tauxGlobal = totA > 0 ? totR / totA : 0;
  const lisse = (e: EntreeScore) => {
    const c = parCat[e.categorie || '_'];
    const prior = c && c.a > 0 ? c.r / c.a : tauxGlobal;
    return (e.racheteurs + 5 * prior) / (e.acheteurs + 5);
  };
  const popReachat = entrees.filter(e => e.acheteurs > 0).map(lisse);

  return entrees.map(e => {
    const comp = {} as Record<Composante, DetailComposante>;
    const poser = (c: Composante, valeur: number | null, explication: Motif) => {
      const v = valeur === null ? null : arrondi(borne(valeur, 0, 1), 3);
      comp[c] = { valeur: v, utilisee: v === null ? NEUTRE : v, poids: o.poids[c] ?? 0, explication };
    };

    // 1. Demande
    if (e.ageJours !== null && e.ageJours < NEUF_JOURS && e.ventes90 === 0) poser('demande', null, { code: 'demande_neuf', age: e.ageJours });
    else {
      const ext = (e.externes?.impressions_gsc ?? null) !== null || (e.externes?.impressions_merchant ?? null) !== null;
      poser('demande', rangCentile(demandeBrute(e), popDemande), {
        code: ext ? 'demande_complete' : 'demande_ventes', ventes90: arrondi(e.ventes90, 1), alertes: e.alertes,
      });
    }
    // 2. Marge
    const m = margeDe(e);
    if (m === null) poser('marge', null, { code: 'marge_inconnue' });
    else poser('marge', rangCentile(m, popMarge), { code: (e.contribution ?? null) !== null ? 'marge_c06' : 'marge_unitaire', marge: arrondi(m, 2) });
    // 3. Stock
    if (!e.enStock) poser('stock', 0, { code: 'stock_rupture' });
    else if (e.couverture === null) poser('stock', 1, { code: 'stock_sans_demande' });
    else poser('stock', Math.min(1, e.couverture / o.couvertureOkJours), { code: 'stock_couverture', jours: e.couverture, seuil: o.couvertureOkJours });
    // 4. Conversion (commandes ÷ clics gratuits et organiques) : G01
    const clics = e.externes?.clics ?? null;
    if (clics === null || !(clics > 0)) poser('conversion', null, { code: 'source_absente', source: 'gsc_merchant' });
    else {
      const taux = (e.externes?.commandes_clics || 0) / clics;
      poser('conversion', Math.min(1, taux / 0.05), { code: 'conversion', taux: arrondi(taux, 4), clics });
    }
    // 5. Potentiel SEO : G01
    const seo = e.externes?.potentiel_seo ?? null;
    if (seo === null) poser('seo', null, { code: 'source_absente', source: 'gsc' });
    else poser('seo', seo, { code: 'seo', valeur: arrondi(seo, 3) });
    // 6. Réachat
    if (!e.acheteurs) poser('reachat', null, { code: 'reachat_sans_acheteur' });
    else poser('reachat', rangCentile(lisse(e), popReachat), { code: 'reachat', racheteurs: e.racheteurs, acheteurs: e.acheteurs });
    // 7. Saisonnalité
    const s = proximiteSaison(o.aujourdhui, o.saisons, e.etiquettes);
    poser('saisonnalite', s.valeur, s.code ? { code: 'saison_proche', saison: s.code } : { code: 'saison_aucune' });
    // 8. Contraintes logistiques
    const penalite = (e.frais ? 0.5 : 0) + (e.retraitSeul ? 0.3 : 0) + (e.precommande ? 0.2 : 0);
    poser('logistique', 1 - Math.min(1, penalite), { code: 'logistique', frais: e.frais, retrait: e.retraitSeul, precommande: e.precommande });
    // 9. Coût d'acquisition (CPC rapporté à la marge) : Google Ads
    const cpc = e.externes?.cpc ?? null;
    if (cpc === null || m === null || m <= 0) poser('cout_acquisition', null, { code: 'source_absente', source: 'ads' });
    else poser('cout_acquisition', 1 - Math.min(1, cpc / m), { code: 'cout_acquisition', cpc: arrondi(cpc, 2), marge: arrondi(m, 2) });

    let somme = 0, poids = 0, mesure = 0;
    for (const c of COMPOSANTES) {
      somme += comp[c].poids * comp[c].utilisee;
      poids += comp[c].poids;
      if (comp[c].valeur !== null) mesure += comp[c].poids;
    }
    return {
      id: e.id,
      score: poids > 0 ? arrondi(somme / poids, 4) : 0,
      data_quality: poids > 0 ? arrondi(mesure / poids, 3) : 0,
      composantes: comp,
    };
  });
}

/** Âge en jours d'un produit (null si inconnu). */
export const age = (creeLe: string | null | undefined, aujourdhui: string) =>
  creeLe ? Math.max(0, ecartJours(String(creeLe).slice(0, 10), aujourdhui)) : null;
