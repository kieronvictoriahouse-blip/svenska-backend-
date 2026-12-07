import type { AnalyseProduit } from '@/lib/growth/moteurs/pie/analyse';
import { ecartJours, versMinor } from '../commun';
import type { Ecoulement } from './disponibilite';

/* ═══════════════════════════════════════════════════════════════
   S01 · STOCK EN EUROS : CAPITAL IMMOBILISÉ, DORMANT, PÉREMPTION,
   LANCEMENTS ÉPUISÉS

   Rien n'est recalculé de ce que PIE sait déjà : la péremption vient de
   AnalyseProduit.peremption (growth.stock_lots, seule table de lots et
   DLUO, décision du 6/12), la dernière vente et le coût de PIE aussi.
   S01 les chiffre au coût d'achat. Une unité sans coût n'est jamais
   valorisée à 0 : elle est comptée à part (« sans coût »).
   Toutes ces valeurs sont des ESTIMATIONS (C) : coût moyen catalogue.
   ═══════════════════════════════════════════════════════════════ */

type Produit = Pick<AnalyseProduit, 'id' | 'nom' | 'disponible' | 'cout_achat' | 'jours_depuis_vente' | 'derniere_vente' | 'peremption' | 'masque'>;

export type Montant = { minor: number; unites: number; unitesSansCout: number };
const zero = (): Montant => ({ minor: 0, unites: 0, unitesSansCout: 0 });
function ajouter(m: Montant, unites: number, cout: number | null) {
  m.unites += unites;
  if (cout && cout > 0) m.minor += versMinor(unites * cout); else m.unitesSansCout += unites;
}

export const TRANCHES_AGE = ['0_30', '31_60', '61_90', '91_180', 'plus_180', 'age_inconnu'] as const;
export type TrancheAge = typeof TRANCHES_AGE[number];

const tranche = (jours: number): TrancheAge =>
  jours <= 30 ? '0_30' : jours <= 60 ? '31_60' : jours <= 90 ? '61_90' : jours <= 180 ? '91_180' : 'plus_180';

/**
 * Capital immobilisé par âge : le stock physique est porté par les lots
 * reçus le plus récemment (premier entré, premier sorti) ; l'excédent sans
 * réception connue va en « âge inconnu ».
 */
export function capitalParAge(produits: Produit[], ecoulements: Array<Ecoulement & { product_id: string }>, aujourdhui: string) {
  const lots = new Map<string, Array<Ecoulement & { product_id: string }>>();
  for (const e of ecoulements) lots.set(e.product_id, [...(lots.get(e.product_id) || []), e]);
  const tranches = Object.fromEntries(TRANCHES_AGE.map(t => [t, zero()])) as Record<TrancheAge, Montant>;
  const total = zero();
  const parProduit: Array<{ id: string; nom: string; minor: number | null; unites: number; ageMoyenJours: number | null }> = [];
  for (const p of produits) {
    let reste = Math.max(0, Math.floor(p.disponible));
    if (!reste) continue;
    ajouter(total, reste, p.cout_achat);
    let agePondere = 0, unitesDatees = 0;
    for (const l of (lots.get(p.id) || []).slice().sort((a, b) => b.recu.localeCompare(a.recu))) {
      if (reste <= 0) break;
      const q = Math.min(reste, l.quantite);
      const age = Math.max(0, ecartJours(l.recu, aujourdhui));
      ajouter(tranches[tranche(age)], q, p.cout_achat);
      agePondere += age * q; unitesDatees += q;
      reste -= q;
    }
    if (reste > 0) ajouter(tranches.age_inconnu, reste, p.cout_achat);
    parProduit.push({ id: p.id, nom: p.nom, minor: p.cout_achat && p.cout_achat > 0 ? versMinor(Math.floor(p.disponible) * p.cout_achat) : null,
      unites: Math.floor(p.disponible), ageMoyenJours: unitesDatees ? Math.round(agePondere / unitesDatees) : null });
  }
  parProduit.sort((a, b) => (b.minor ?? -1) - (a.minor ?? -1));
  return { total, tranches, parProduit };
}

/**
 * Âge de l'unité la plus ancienne du stock physique (portée par les lots
 * les plus récents), par produit. Null : aucune réception connue.
 */
export function agePlusAncien(produits: Produit[], ecoulements: Array<Ecoulement & { product_id: string }>, aujourdhui: string): Map<string, number | null> {
  const out = new Map<string, number | null>();
  for (const p of produits) {
    let reste = Math.max(0, Math.floor(p.disponible));
    let age: number | null = null;
    for (const l of ecoulements.filter(e => e.product_id === p.id).sort((a, b) => b.recu.localeCompare(a.recu))) {
      if (reste <= 0) break;
      age = Math.max(0, ecartJours(l.recu, aujourdhui));
      reste -= l.quantite;
    }
    out.set(p.id, reste > 0 ? null : age);
  }
  return out;
}

/**
 * Stock dormant : aucune vente depuis `jours`. Un produit jamais vendu
 * n'est dormant que si son stock a au moins `jours` jours (ou un âge
 * inconnu) : une nouveauté reçue il y a 3 semaines n'est pas dormante.
 */
export function stockDormant(produits: Produit[], jours = 60, ages: Map<string, number | null> = new Map()) {
  const total = zero();
  const liste: Array<{ id: string; nom: string; unites: number; minor: number | null; joursSansVente: number | null; masque: boolean }> = [];
  for (const p of produits) {
    const q = Math.max(0, Math.floor(p.disponible));
    if (!q || (p.jours_depuis_vente !== null && p.jours_depuis_vente < jours)) continue;
    if (p.jours_depuis_vente === null) {
      const age = ages.has(p.id) ? ages.get(p.id)! : null;
      if (age !== null && age < jours) continue;
    }
    ajouter(total, q, p.cout_achat);
    liste.push({ id: p.id, nom: p.nom, unites: q, minor: p.cout_achat && p.cout_achat > 0 ? versMinor(q * p.cout_achat) : null,
      joursSansVente: p.jours_depuis_vente, masque: p.masque });
  }
  liste.sort((a, b) => (b.minor ?? -1) - (a.minor ?? -1));
  return { total, liste };
}

/**
 * Péremption chiffrée : unités à risque de PIE × coût. Couverture : part
 * du stock dont la DLUO est connue (lots saisis) ; sans lot, le risque
 * est inconnu, pas nul.
 */
export function risquePeremption(produits: Produit[]) {
  const total = zero();
  let stock = 0, couvert = 0;
  const liste: Array<{ id: string; nom: string; unites: number; minor: number | null; premiereDluo: string | null }> = [];
  for (const p of produits) {
    const q = Math.max(0, Math.floor(p.disponible));
    stock += q;
    couvert += Math.min(q, p.peremption.restants.reduce((s, l) => s + l.quantite, 0));
    const r = p.peremption.unitesARisque;
    if (r <= 0) continue;
    ajouter(total, r, p.cout_achat);
    liste.push({ id: p.id, nom: p.nom, unites: r, minor: p.cout_achat && p.cout_achat > 0 ? versMinor(r * p.cout_achat) : null, premiereDluo: p.peremption.premiereDluo });
  }
  liste.sort((a, b) => (a.premiereDluo || '9999').localeCompare(b.premiereDluo || '9999'));
  return { total, liste, couvertureDluo: stock ? couvert / stock : null, unitesStock: stock, unitesAvecDluo: couvert };
}

/** Sans aucune DLUO saisie sur un stock non vide, le risque est inconnu : jamais « 0 € ». */
export const peremptionConnue = (r: { unitesStock: number; unitesAvecDluo: number }) => r.unitesStock === 0 || r.unitesAvecDluo > 0;

/**
 * Lancement épuisé : le PREMIER lot reçu d'un produit vendu à 100 % en
 * `joursMax` jours d'exposition ou moins (cas Kalles Kaviar). La demande
 * observée n'est qu'un plancher : le réassort se décide sur ce plancher,
 * jamais sur la moyenne de 90 jours qui l'écrase.
 */
export function lancementsEpuises(ecoulements: Array<Ecoulement & { product_id: string }>, joursMax = 14, depuis: string | null = null) {
  const premiers = new Map<string, Ecoulement & { product_id: string }>();
  for (const e of ecoulements) {
    const p = premiers.get(e.product_id);
    if (!p || e.recu < p.recu || (e.recu === p.recu && e.lot < p.lot)) premiers.set(e.product_id, e);
  }
  const out: Array<{ product_id: string; lot: string; recu: string; quantite: number; epuiseLe: string; joursExposes: number; plancherJour: number }> = [];
  for (const e of Array.from(premiers.values())) {
    if (depuis && e.recu < depuis) continue;
    const fin = e.jalons.find(j => j.pct === 100);
    if (!fin || !fin.jour || fin.joursExposes === null || fin.joursExposes > joursMax) continue;
    out.push({ product_id: e.product_id, lot: e.lot, recu: e.recu, quantite: e.quantite, epuiseLe: fin.jour, joursExposes: fin.joursExposes,
      plancherJour: Math.round((e.quantite / Math.max(1, fin.joursExposes)) * 100) / 100 });
  }
  return out.sort((a, b) => b.plancherJour - a.plancherJour);
}

export type EvenementSaison = { code: string; nom: string; debut: string; pic: string; tags: string[] };
export type Saison = { code: string; nom: string; pic: string; passee: boolean };

/**
 * Saison d'un produit (revue Growth du 7/12, L4) : ses étiquettes et le slug de sa catégorie
 * croisés avec les étiquettes produits des événements du calendrier (growth.calendar_events,
 * Noël → « noel »…). Un lancement de saison vite épuisé ne doit pas être reproposé une fois la
 * saison passée. Choix : la saison en cours (début ≤ aujourd'hui ≤ pic), sinon la dernière
 * passée depuis moins de 120 jours, sinon la prochaine. Aucune correspondance → null.
 */
export function saisonDe(cles: string[], evenements: EvenementSaison[], aujourdhui: string): Saison | null {
  const k = new Set(cles.filter(Boolean).map(x => String(x).toLowerCase()));
  if (!k.size) return null;
  const lies = evenements.filter(e => e.tags.some(t => k.has(String(t).toLowerCase())));
  if (!lies.length) return null;
  const parPic = [...lies].sort((a, b) => (a.pic < b.pic ? -1 : a.pic > b.pic ? 1 : 0));
  const enCours = parPic.find(e => e.debut <= aujourdhui && aujourdhui <= e.pic);
  const passees = parPic.filter(e => e.pic < aujourdhui && ecartJours(e.pic, aujourdhui) <= 120);
  const choix = enCours ?? passees[passees.length - 1] ?? parPic.find(e => e.pic > aujourdhui);
  return choix ? { code: choix.code, nom: choix.nom, pic: choix.pic, passee: choix.pic < aujourdhui } : null;
}
