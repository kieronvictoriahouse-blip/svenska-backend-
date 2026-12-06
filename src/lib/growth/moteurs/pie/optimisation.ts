import { arrondi, type Motif } from './commun';
import { probasAuMoins } from './prevision';

/* ═══════════════════════════════════════════════════════════════
   PIE — OPTIMISATION DE LA TOURNÉE SOUS BUDGET

   Glouton par contribution marginale attendue par euro, carton par
   carton. La j-ième unité achetée ne rapporte sa marge que si la
   demande sur l'horizon dépasse le stock déjà là de j unités :
     valeur(carton) = marge unitaire × Σ P(D ≥ position + j)
   Ces probabilités décroissent avec j : chaque carton de plus vaut
   moins que le précédent (rendements décroissants), ce qui rend le
   glouton optimal quand tous les cartons coûtent le même prix, et
   proche de l'optimum sinon (écart borné par la valeur d'un carton).

   On n'achète jamais plus que la quantité recommandée d'un produit, et
   jamais au-delà du budget. Budget null = sans contrainte : toute la
   recommandation est retenue.
   ═══════════════════════════════════════════════════════════════ */

export type Candidat = {
  id: string;
  pack: number;
  /** Prix d'achat d'une unité (en caisse), null si inconnu. */
  coutAchat: number | null;
  /** Marge unitaire, null si le coût de revient est inconnu. */
  margeUnit: number | null;
  /** Demande sur l'horizon : moyenne et rapport variance/moyenne. */
  moyenne: number;
  vmr: number;
  /** Disponible + en route. */
  position: number;
  /** Quantité recommandée, multiple du conditionnement. */
  qteMax: number;
};

export type Choix = { id: string; quantite: number; cout: number | null; margeAttendue: number | null };
export type Exclu = { id: string; quantite: number; motif: 'budget' | 'cout_manquant' | 'marge_nulle' };

/** Valeur attendue des unités position+de+1 … position+de+n. */
function valeurTranche(p: number[], position: number, de: number, n: number, marge: number): number {
  let s = 0;
  for (let j = de + 1; j <= de + n; j++) {
    const k = position + j;
    s += k <= 0 ? 1 : (p[k - 1] ?? 0);
  }
  return s * marge;
}

export function optimiser(candidats: Candidat[], budget: number | null): { choix: Choix[]; exclus: Exclu[]; depense: number } {
  const exclus: Exclu[] = [];
  const actifs: Array<Candidat & { p: number[]; q: number }> = [];
  for (const c of candidats) {
    if (!(c.qteMax > 0)) continue;
    if (budget !== null && (c.coutAchat === null || !(c.coutAchat > 0))) { exclus.push({ id: c.id, quantite: c.qteMax, motif: 'cout_manquant' }); continue; }
    if (budget !== null && (c.margeUnit === null || c.margeUnit <= 0)) {
      exclus.push({ id: c.id, quantite: c.qteMax, motif: c.margeUnit === null ? 'cout_manquant' : 'marge_nulle' });
      continue;
    }
    const nmax = Math.max(0, Math.ceil(c.position)) + c.qteMax;
    actifs.push({ ...c, pack: Math.max(1, Math.floor(c.pack) || 1), p: probasAuMoins(c.moyenne, c.vmr, nmax), q: 0 });
  }

  let depense = 0;
  if (budget === null) {
    for (const c of actifs) c.q = c.qteMax;
  } else {
    let reste = budget;
    for (;;) {
      let meilleur: (typeof actifs)[number] | null = null;
      let ratio = 0;
      for (const c of actifs) {
        if (c.q + c.pack > c.qteMax) continue;
        const cout = c.pack * (c.coutAchat as number);
        if (cout > reste + 1e-9) continue;
        const v = valeurTranche(c.p, Math.floor(c.position), c.q, c.pack, c.margeUnit as number);
        const r = v / cout;
        if (r > ratio + 1e-12 || (meilleur && Math.abs(r - ratio) <= 1e-12 && c.id < meilleur.id)) { meilleur = c; ratio = r; }
      }
      if (!meilleur || ratio <= 0) break;
      meilleur.q += meilleur.pack;
      reste -= meilleur.pack * (meilleur.coutAchat as number);
    }
  }

  const choix: Choix[] = [];
  for (const c of actifs) {
    if (c.q < c.qteMax) exclus.push({ id: c.id, quantite: c.qteMax - c.q, motif: 'budget' });
    if (c.q <= 0) continue;
    const cout = c.coutAchat !== null && c.coutAchat > 0 ? arrondi(c.q * c.coutAchat, 2) : null;
    if (cout) depense += cout;
    choix.push({
      id: c.id, quantite: c.q, cout,
      margeAttendue: c.margeUnit === null ? null : arrondi(valeurTranche(c.p, Math.floor(c.position), 0, c.q, c.margeUnit), 2),
    });
  }
  return { choix, exclus, depense: arrondi(depense, 2) };
}

/* ─── Liste de tournée ────────────────────────────────────────── */

export type LigneReassort = {
  product_id: string;
  nom: string;
  nom_sv: string | null;
  fournisseur_id: string | null;
  fournisseur: string;
  rayon: string;
  quantite: number;
  pack: number;
  cout_unitaire: number | null;
  cout_total: number | null;
  marge_attendue: number | null;
  couverture_avant: number | null;
  couverture_apres: number | null;
  pourquoi: Motif[];
  risques: Motif[];
  confiance: number;
};

/** Regroupe par fournisseur puis par rayon ; dans un groupe, la meilleure marge attendue d'abord. */
export function grouper(lignes: LigneReassort[]): Array<{ fournisseur_id: string | null; fournisseur: string; total: number; rayons: Array<{ rayon: string; lignes: LigneReassort[] }> }> {
  const parF: Record<string, { fournisseur_id: string | null; fournisseur: string; total: number; rayons: Record<string, LigneReassort[]> }> = {};
  for (const l of lignes) {
    const k = l.fournisseur_id || '_';
    const f = parF[k] || (parF[k] = { fournisseur_id: l.fournisseur_id, fournisseur: l.fournisseur, total: 0, rayons: {} });
    f.total += l.cout_total || 0;
    (f.rayons[l.rayon] = f.rayons[l.rayon] || []).push(l);
  }
  return Object.keys(parF).map(k => parF[k])
    .sort((a, b) => b.total - a.total || a.fournisseur.localeCompare(b.fournisseur))
    .map(f => ({
      fournisseur_id: f.fournisseur_id, fournisseur: f.fournisseur, total: arrondi(f.total, 2),
      rayons: Object.keys(f.rayons).sort((a, b) => a.localeCompare(b)).map(r => ({
        rayon: r,
        lignes: f.rayons[r].sort((a, b) => (b.marge_attendue ?? -1) - (a.marge_attendue ?? -1) || a.nom.localeCompare(b.nom)),
      })),
    }));
}

const champCsv = (v: unknown) => {
  const s = v === null || v === undefined ? '' : typeof v === 'number' ? String(v).replace('.', ',') : String(v);
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Export CSV (séparateur « ; », virgule décimale, BOM pour Excel), par fournisseur et par rayon. */
export function versCsv(lignes: LigneReassort[], libelleMotif: (m: Motif) => string): string {
  const entete = ['Fournisseur', 'Rayon', 'Produit', 'Nom suédois', 'Quantité', 'Conditionnement', 'Coût unitaire (€)', 'Coût total (€)',
    'Marge attendue (€)', 'Couverture avant (j)', 'Couverture après (j)', 'Pourquoi', 'Risques', 'Confiance'];
  const lignesCsv = [entete.map(champCsv).join(';')];
  for (const g of grouper(lignes)) {
    for (const r of g.rayons) {
      for (const l of r.lignes) {
        lignesCsv.push([
          g.fournisseur, r.rayon, l.nom, l.nom_sv || '', l.quantite, l.pack, l.cout_unitaire, l.cout_total,
          l.marge_attendue, l.couverture_avant, l.couverture_apres,
          l.pourquoi.map(libelleMotif).join(' · '), l.risques.map(libelleMotif).join(' · '), arrondi(l.confiance, 2),
        ].map(champCsv).join(';'));
      }
    }
  }
  return '﻿' + lignesCsv.join('\r\n');
}
