import { developper } from '@/lib/lots';
import { categoriser } from '@/lib/mouvements';
import { ETIQUETTE_MASQUE, type DonneesPie, type ResultatPie } from '@/lib/growth/moteurs/pie/analyse';
import type { ReglagesPie } from '@/lib/growth/moteurs/pie/commun';
import { facteurMoyen } from '@/lib/growth/moteurs/pie/prevision';
import { debutProduit, rejouer, type Mouvements } from '@/lib/growth/moteurs/pie/ruptures';
import { ajouterJours } from '../commun';
import { HORIZONS, scenarios } from '../prevision/scenarios';
import { ecoulement, intervalles, type Ecoulement, type Intervalle, type Lot, type Publication } from './disponibilite';

/* ═══════════════════════════════════════════════════════════════
   S01 + S02 · CALCUL SUR LES DONNÉES ET LA PRÉVISION PIE (pur)

   Entrées : DonneesPie (lues par chargerDonneesPie, sans relecture),
   ResultatPie (analyser), journal de publication (301) et lots reçus
   (supply.v_receipts_v1). Sortie : les lignes des tables dérivées
   supply.disponibilite, supply.ecoulement_lots, supply.scenarios_demande.

   mouvementsParProduit reprend à l'identique la construction des
   mouvements de analyse.ts (PIE), qui ne l'exporte pas encore : demande
   faite à Growth de l'exporter, ce bloc sera alors remplacé par l'import.
   Le test « même rejeu que PIE » garde les deux alignés d'ici là.
   ═══════════════════════════════════════════════════════════════ */

const AJUSTEMENTS_PIE = new Set(['inventaire', 'controle', 'remplacement']);

export function mouvementsParProduit(d: Pick<DonneesPie, 'receptions' | 'ajustements' | 'commandes' | 'compositions'>): Record<string, Mouvements> {
  const mvt: Record<string, Mouvements> = {};
  const m = (id: string) => mvt[id] || (mvt[id] = { entrees: {}, sorties: {}, ventes: {} });
  const ajoute = (bac: Record<string, number>, j: string, q: number) => { bac[j] = (bac[j] || 0) + q; };
  for (const rec of d.receptions) {
    for (const l of rec.lignes || []) {
      const q = Number(l.qty) || 0;
      if (l.product_id && q > 0) ajoute(m(String(l.product_id)).entrees, rec.jour, q);
    }
  }
  for (const a of d.ajustements) {
    if (!a.product_id || !a.delta || !AJUSTEMENTS_PIE.has(categoriser(a.reason))) continue;
    if (a.delta > 0) ajoute(m(a.product_id).entrees, a.jour, a.delta);
    else ajoute(m(a.product_id).sorties, a.jour, -a.delta);
  }
  for (const o of d.commandes) {
    for (const l of developper(o.lignes || [], d.compositions)) {
      if (l.qty > 0) ajoute(m(l.product_id).ventes, o.jour, l.qty);
    }
  }
  return mvt;
}

export type ResumeProduit = { joursExposes90: number; joursRupture90: number; censure: boolean; etatActuel: Intervalle['etat'] | null };

export type ResultatDisponibilite = {
  intervalles: Array<Intervalle & { product_id: string }>;
  ecoulements: Array<Ecoulement & { product_id: string }>;
  resumes: Record<string, ResumeProduit>;
};

/**
 * Périmètre : produits suivis en stock, hors box (une box n'a pas de stock
 * propre). Un produit retiré à la main reste dans le calcul : ses jours
 * « not_listed » ne doivent pas compter comme une demande nulle.
 */
export function calculerDisponibilite(
  d: DonneesPie,
  publications: Record<string, Publication[]>,
  lots: Record<string, Lot[]>,
): ResultatDisponibilite {
  const auj = d.aujourdhui;
  const depuis90 = ajouterJours(auj, -89);
  const mvt = mouvementsParProduit(d);
  const out: ResultatDisponibilite = { intervalles: [], ecoulements: [], resumes: {} };
  for (const p of d.produits) {
    if (!p.track_stock || p.bundle) continue;
    const mv = mvt[p.id] || { entrees: {}, sorties: {}, ventes: {} };
    const debut = debutProduit(mv);
    if (!debut) continue;
    const { jours } = rejouer(mv, debut < auj ? debut : auj, auj);
    const iv = intervalles(jours.map(j => ({ jour: j.jour, stock: j.stock, ventes: j.ventes })), publications[p.id] || []);
    const dispo = new Set<string>();
    for (const i of iv) if (i.etat === 'available') for (let j = i.debut; j <= i.fin; j = ajouterJours(j, 1)) dispo.add(j);
    const ec = ecoulement(lots[p.id] || [], Object.entries(mv.ventes).map(([jour, quantite]) => ({ jour, quantite })), dispo);

    let exposes = 0, rupture = 0;
    for (const i of iv) {
      for (let j = i.debut < depuis90 ? depuis90 : i.debut; j <= i.fin; j = ajouterJours(j, 1)) {
        if (i.etat === 'available') exposes++;
        else if (i.etat === 'out_of_stock') rupture++;
      }
    }
    // Demande censurée : un lot récent épuisé en un jour d'exposition, ou un produit masqué pour rupture.
    const masque = !p.is_active && (p.tags || []).indexOf(ETIQUETTE_MASQUE) >= 0;
    const censure = masque || ec.some(e => e.censure && e.recu >= depuis90);
    out.resumes[p.id] = { joursExposes90: exposes, joursRupture90: rupture, censure, etatActuel: iv.length ? iv[iv.length - 1].etat : null };
    for (const i of iv) out.intervalles.push({ ...i, product_id: p.id });
    for (const e of ec) out.ecoulements.push({ ...e, product_id: p.id });
  }
  return out;
}

export type LigneScenario = {
  product_id: string; horizon_j: number; moyenne: number; prudent: number; central: number; optimiste: number;
  facteur_saison: number; confiance: 'haute' | 'moyenne' | 'basse'; censure: boolean; jours_exposes: number | null; jours_rupture: number | null;
};

/** Scénarios 7–90 jours, produit par produit, sur la prévision hebdomadaire de PIE. */
export function calculerScenarios(res: ResultatPie, d: DonneesPie, r: ReglagesPie, resumes: Record<string, ResumeProduit>): LigneScenario[] {
  const slugs: Record<string, string> = {};
  for (const c of d.categories) slugs[c.id] = c.slug;
  const produits: Record<string, DonneesPie['produits'][number]> = {};
  for (const p of d.produits) produits[p.id] = p;
  const lignes: LigneScenario[] = [];
  for (const a of res.produits) {
    const p = produits[a.id];
    const etiquettes = (p?.tags || []).concat(p?.categorie_id && slugs[p.categorie_id] ? [slugs[p.categorie_id]] : []);
    const rs = resumes[a.id];
    // Contre-audit Growth (6/12) : 0 à 6 jours exposés donnent 0 semaine (confiance basse), jamais le total PIE.
    const semainesExposees = rs ? Math.min(a.prevision.semaines, Math.floor(rs.joursExposes90 / 7)) : a.prevision.semaines;
    const sc = scenarios(
      { hebdo: a.prevision.hebdo, vmr: a.prevision.vmr, classe: a.prevision.classe, semainesExposees, censure: !!rs?.censure },
      h => facteurMoyen(res.aujourdhui, h, r.saisons, etiquettes),
    );
    for (const s of sc) {
      lignes.push({
        product_id: a.id, horizon_j: s.horizon, moyenne: s.moyenne, prudent: s.prudent, central: s.central, optimiste: s.optimiste,
        facteur_saison: s.facteurSaison, confiance: s.confiance, censure: !!rs?.censure,
        jours_exposes: rs ? rs.joursExposes90 : null, jours_rupture: rs ? rs.joursRupture90 : null,
      });
    }
  }
  return lignes;
}

/** Lundi de la semaine ISO d'un jour. */
export function lundi(jour: string): string {
  const js = new Date(jour + 'T00:00:00Z').getUTCDay(); // 0 = dimanche
  return ajouterJours(jour, -((js + 6) % 7));
}

/** Ventes réelles de [semaine, semaine + 6] par produit (box développées), pour mesurer l'erreur. */
export function ventesSemaine(mvt: Record<string, Mouvements>, semaine: string): Record<string, number> {
  const fin = ajouterJours(semaine, 6);
  const out: Record<string, number> = {};
  for (const [id, m] of Object.entries(mvt)) {
    let n = 0;
    for (const [j, q] of Object.entries(m.ventes)) if (j >= semaine && j <= fin) n += q;
    out[id] = n;
  }
  return out;
}

/** Jours distincts avec au moins une vente sur les 90 jours qui précèdent `aujourdhui` (exclu), par produit. */
export function joursDeVente90(mvt: Record<string, Mouvements>, aujourdhui: string): Record<string, number> {
  const debut = ajouterJours(aujourdhui, -90);
  const out: Record<string, number> = {};
  for (const [id, m] of Object.entries(mvt)) {
    out[id] = Object.entries(m.ventes).filter(([j, q]) => j >= debut && j < aujourdhui && q > 0).length;
  }
  return out;
}

export const HORIZON_ERREUR = HORIZONS[0];
