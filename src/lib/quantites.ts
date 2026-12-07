/* ═══════════════════════════════════════════════════════════════
   QUANTITÉS D'UN PRODUIT — lecture des colonnes calculées par la base
   (migration 20261207200000_conversion_quantites_produits.sql).

   Une seule méthode pour la fiche, le flux Merchant, Supply et la veille
   (décision du titulaire du 07/12/2026) : la base lit `weight` et la
   composition des lots, à chaque écriture d'un produit. Ce module ne lit
   AUCUN texte de poids : il relit ces colonnes.
     · quantité nette (g ou ml) : lot = somme de ses composants ;
     · quantité du prix à l'unité (égouttée pour une conserve), absente
       pour un lot de produits différents ou un poids approximatif ;
     · poids brut pour la logistique (weight tel quel ; lot sans weight :
       somme de ses composants).
   ═══════════════════════════════════════════════════════════════ */

export const CHAMPS_QUANTITES =
  'quantite_nette, quantite_unite, quantite_origine, quantite_prix_unitaire, prix_unitaire_motif, poids_brut_g, poids_brut_origine';

export type MotifPrixUnitaire = 'sans_poids' | 'illisible' | 'ambigu' | 'approximatif' | 'lot_heterogene' | 'lot_sans_composition'
  | 'composant_absent' | 'composant_sans_quantite' | 'composition_circulaire';

export type QuantitesProduit = {
  quantite_nette: number | string | null;
  quantite_unite: 'g' | 'ml' | null;
  quantite_origine: 'fiche' | 'composition' | null;
  quantite_prix_unitaire: number | string | null;
  prix_unitaire_motif: MotifPrixUnitaire | null;
  poids_brut_g: number | string | null;
  poids_brut_origine: 'fiche' | 'composition' | null;
};

type Lu = Partial<QuantitesProduit> | null | undefined;
const positif = (v: unknown): number | null => {
  const n = v === null || v === undefined || v === '' ? NaN : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};
const unite = (p: Lu): 'g' | 'ml' | null => (p?.quantite_unite === 'g' || p?.quantite_unite === 'ml' ? p.quantite_unite : null);

/** Quantité nette (lot : somme de ses composants), ou null. */
export function quantiteNette(p: Lu): { quantite: number; unite: 'g' | 'ml' } | null {
  const q = positif(p?.quantite_nette);
  const u = unite(p);
  return q !== null && u ? { quantite: q, unite: u } : null;
}

/** Quantité sur laquelle se calcule le prix au kilo (g) ou au litre (ml) ; null quand il ne doit pas s'afficher. */
export function quantitePrixUnitaire(p: Lu): { quantite: number; unite: 'g' | 'ml' } | null {
  const q = positif(p?.quantite_prix_unitaire);
  const u = unite(p);
  return q !== null && u ? { quantite: q, unite: u } : null;
}

/** Prix au kilo ou au litre (2 décimales) ; null sans prix à l'unité. */
export function prixUnitaire(prix: number | null | undefined, p: Lu): number | null {
  const q = quantitePrixUnitaire(p);
  if (!q || prix === null || prix === undefined || !Number.isFinite(prix) || prix <= 0) return null;
  return Math.round((prix * 1000 / q.quantite) * 100) / 100;
}

/** Poids logistique en grammes (étiquettes, tournées, port), ou null. */
export function poidsBrutGrammes(p: Lu): number | null {
  return positif(p?.poids_brut_g);
}
