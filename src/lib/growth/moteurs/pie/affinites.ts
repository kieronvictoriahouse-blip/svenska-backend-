import { arrondi } from './commun';

/* ═══════════════════════════════════════════════════════════════
   PIE — PRODUITS ACHETÉS ENSEMBLE

   Cooccurrence dans les commandes payées, produits tels que vendus
   (une box reste une box : c'est le choix du client qui compte ici).
     support      = commandes avec A et B ÷ commandes
     confiance A→B = commandes avec A et B ÷ commandes avec A
     lift         = support(A,B) ÷ (support(A) × support(B))
   Seules les paires vues dans au moins `minCommandes` commandes sont
   gardées : à ces volumes, une paire vue une fois ne dit rien.

   Ces associations sont des candidates pour le Conversion Engine (PR08,
   recommandations en panier) : PIE ne les affiche pas sur la boutique.
   ═══════════════════════════════════════════════════════════════ */

export type Affinite = {
  product_a: string;
  product_b: string;
  n_ab: number;
  n_a: number;
  n_b: number;
  commandes: number;
  support: number;
  confidence_ab: number;
  confidence_ba: number;
  lift: number;
};

export function affinites(paniers: string[][], minCommandes: number): Affinite[] {
  const n: Record<string, number> = {};
  const paires: Record<string, number> = {};
  let commandes = 0;
  for (const p of paniers) {
    const ids = Array.from(new Set((p || []).filter(Boolean))).sort();
    if (!ids.length) continue;
    commandes += 1;
    for (const a of ids) n[a] = (n[a] || 0) + 1;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const k = ids[i] + '|' + ids[j];
        paires[k] = (paires[k] || 0) + 1;
      }
    }
  }
  const out: Affinite[] = [];
  for (const k of Object.keys(paires)) {
    const nab = paires[k];
    if (nab < Math.max(1, minCommandes)) continue;
    const [a, b] = k.split('|');
    const sa = n[a] / commandes, sb = n[b] / commandes, sab = nab / commandes;
    out.push({
      product_a: a, product_b: b, n_ab: nab, n_a: n[a], n_b: n[b], commandes,
      support: arrondi(sab, 5),
      confidence_ab: arrondi(nab / n[a], 4),
      confidence_ba: arrondi(nab / n[b], 4),
      lift: arrondi(sab / (sa * sb), 4),
    });
  }
  return out.sort((x, y) => y.lift - x.lift || y.n_ab - x.n_ab || (x.product_a + x.product_b).localeCompare(y.product_a + y.product_b));
}
