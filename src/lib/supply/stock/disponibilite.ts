import { ajouterJours, ecartJours } from '../commun';

/* ═══════════════════════════════════════════════════════════════
   S01 · DISPONIBILITÉ, ÉCOULEMENT, DEMANDE CENSURÉE

   Entrées :
   · les jours rejoués par PIE (ruptures.ts « rejouer ») : stock au
     moment de vendre et ventes du jour ;
   · le journal de publication (migration 301) : actif ou non, masqué
     pour rupture ou non, à partir d'une date. Avant la première ligne
     du journal, la publication est INCONNUE et le reste.

   État d'un jour (contrat supply_availability_v1) :
   · available   : une vente a eu lieu, ou du stock et un produit en ligne ;
   · out_of_stock: plus de stock (masqué pour rupture ou non) ;
   · not_listed  : produit retiré volontairement (pas pour rupture) ;
   · unknown     : du stock, aucune vente, et publication inconnue.
   ═══════════════════════════════════════════════════════════════ */

export type EtatDispo = 'available' | 'out_of_stock' | 'not_listed' | 'unknown';
export type JourRejoue = { jour: string; stock: number; ventes: number };
export type Publication = { jour: string; actif: boolean | null; masqueRupture: boolean };
export type Intervalle = { debut: string; fin: string; etat: EtatDispo; jours: number; ventes: number };

function etatPublication(publications: Publication[], j: string): Publication | null {
  let courant: Publication | null = null;
  for (const p of publications) { if (p.jour <= j) courant = p; else break; }
  return courant;
}

export function etatDuJour(j: JourRejoue, pub: Publication | null): EtatDispo {
  if (j.ventes > 0) return 'available';
  if (j.stock <= 0) return 'out_of_stock';
  if (!pub || pub.actif === null) return 'unknown';
  if (pub.actif) return 'available';
  return pub.masqueRupture ? 'out_of_stock' : 'not_listed';
}

/** Intervalles contigus, sans chevauchement, couvrant tous les jours fournis. */
export function intervalles(jours: JourRejoue[], publications: Publication[]): Intervalle[] {
  const pubs = [...publications].sort((a, b) => a.jour.localeCompare(b.jour));
  const out: Intervalle[] = [];
  for (const j of [...jours].sort((a, b) => a.jour.localeCompare(b.jour))) {
    const etat = etatDuJour(j, etatPublication(pubs, j.jour));
    const dernier = out[out.length - 1];
    if (dernier && dernier.etat === etat && ajouterJours(dernier.fin, 1) === j.jour) {
      dernier.fin = j.jour; dernier.jours++; dernier.ventes += j.ventes;
    } else {
      out.push({ debut: j.jour, fin: j.jour, etat, jours: 1, ventes: j.ventes });
    }
  }
  return out;
}

export function resumeDisponibilite(iv: Intervalle[]) {
  const total = (e: EtatDispo) => iv.filter(i => i.etat === e).reduce((s, i) => s + i.jours, 0);
  return { available: total('available'), out_of_stock: total('out_of_stock'), not_listed: total('not_listed'), unknown: total('unknown') };
}

/* ─── Écoulement par lot (premier entré, premier sorti) ───────── */

export type Lot = { ref: string; jour: string; quantite: number };
export type Jalon = { pct: 25 | 50 | 80 | 100; jour: string | null; joursCalendaires: number | null; joursExposes: number | null };
export type Ecoulement = { lot: string; recu: string; quantite: number; vendu: number; jalons: Jalon[]; censure: boolean; tauxBorneBasseJour: number | null };

/**
 * Répartit les ventes sur les lots dans l'ordre de réception et date les
 * jalons 25, 50, 80 et 100 %. `joursExposes` compte les jours
 * « available » entre la réception et le jalon (jour du jalon compris).
 * Un lot vendu à 100 % en un jour d'exposition ou moins est « censuré » :
 * la demande réelle était au moins quantité ÷ jours, et on ne sait pas de
 * combien elle dépassait ce plancher. Un lot de 1 ou 2 unités vendu le
 * jour même ne dit presque rien de la demande : il n'est pas censuré
 * (seuil de 3 unités, contre-revue Growth du 7/12 ; réglable ici).
 */
export const CENSURE_MIN_UNITES = 3;

export function ecoulement(lots: Lot[], ventes: Array<{ jour: string; quantite: number }>, joursDisponibles: Set<string>): Ecoulement[] {
  const ordre = [...lots].filter(l => l.quantite > 0).sort((a, b) => a.jour.localeCompare(b.jour) || a.ref.localeCompare(b.ref));
  const restes = ordre.map(l => ({ l, reste: l.quantite, vendu: 0, jalons: new Map<number, string>() }));
  const exposes = (debut: string, fin: string) => {
    let n = 0;
    for (let j = debut; j <= fin; j = ajouterJours(j, 1)) if (joursDisponibles.has(j)) n++;
    return n;
  };
  for (const v of [...ventes].sort((a, b) => a.jour.localeCompare(b.jour))) {
    let q = v.quantite;
    for (const r of restes) {
      if (q <= 0) break;
      if (r.reste <= 0 || r.l.jour > v.jour) continue;
      const pris = Math.min(q, r.reste);
      r.reste -= pris; r.vendu += pris; q -= pris;
      for (const pct of [25, 50, 80, 100]) {
        if (!r.jalons.has(pct) && r.vendu >= Math.ceil(r.l.quantite * pct / 100)) r.jalons.set(pct, v.jour);
      }
    }
  }
  return restes.map(r => {
    const jalons: Jalon[] = ([25, 50, 80, 100] as const).map(pct => {
      const j = r.jalons.get(pct) || null;
      return { pct, jour: j, joursCalendaires: j ? ecartJours(r.l.jour, j) : null, joursExposes: j ? exposes(r.l.jour, j) : null };
    });
    const fini = jalons[3];
    const censure = fini.jour !== null && (fini.joursExposes ?? 99) <= 1 && r.l.quantite >= CENSURE_MIN_UNITES;
    return {
      lot: r.l.ref, recu: r.l.jour, quantite: r.l.quantite, vendu: r.vendu, jalons, censure,
      tauxBorneBasseJour: censure ? r.l.quantite / Math.max(1, fini.joursExposes || 1) : null,
    };
  });
}

/** Réceptions retenues : les réceptions annulées (ex. REC-0003, doublon) sont exclues, ainsi que leur annulation. */
export function receptionsRetenues<T extends { ref: string; statut: string }>(recs: T[], annulees: Set<string>): T[] {
  return recs.filter(r => r.statut !== 'cancelled' && !annulees.has(r.ref));
}
