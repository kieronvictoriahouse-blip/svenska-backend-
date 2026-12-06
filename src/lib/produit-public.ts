/* ═══════════════════════════════════════════════════════════════
   FICHE PRODUIT PUBLIQUE

   La vitrine lit /api/products, /api/products/[id] et /api/homepage
   sans authentification : tout ce qui en sort est lisible par
   n'importe qui. Ces routes font select('*') : les champs réservés au
   back-office (prix d'achat en tête) sont retirés ici, en un seul
   endroit. La base les réserve aussi au back-office (migration 055).
   ═══════════════════════════════════════════════════════════════ */

export const CHAMPS_INTERNES = ['cost_price', 'reorder_qty', 'stock_alert'] as const;

/** Retire les champs internes d'une fiche (en place) et la renvoie. */
export function pourVitrine<T extends Record<string, any>>(p: T): T {
  if (p) for (const k of CHAMPS_INTERNES) delete (p as any)[k];
  return p;
}
