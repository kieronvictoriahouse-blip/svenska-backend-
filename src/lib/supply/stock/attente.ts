import type { AnalyseProduit } from '@/lib/growth/moteurs/pie/analyse';

/* ═══════════════════════════════════════════════════════════════
   S01 · DEMANDE EN ATTENTE (alertes « prévenez-moi »)

   Plan § 10.4 : « signal additif dédoublonné ». Une alerte en attente
   est déjà unique par produit et par adresse (index partiel
   stock_alerts_une_en_attente, migration 062) : une adresse compte une
   fois par produit. Seuls des COMPTES par produit entrent ici : aucune
   adresse n'est lue (la lecture ne sélectionne que product_id).

   Périmètre : les produits que PIE suit (en ligne, ou masqués pour
   rupture) et qui n'ont plus de stock disponible, ou sont masqués. Les
   demandes posées sur un produit de la boutique que PIE ne suit pas
   (retiré à la main, sans suivi de stock, box) sont comptées à part,
   jamais mêlées aux autres.

   Aucune conversion n'est supposée : une demande en attente n'est pas
   une vente prévue. La prévision PIE et les quantités proposées ne
   changent pas ; ce fait dit seulement qui attend quoi.
   ═══════════════════════════════════════════════════════════════ */

export type LigneAttente = {
  product_id: string; nom: string; demandes: number; masque: boolean;
  disponible: number; en_route: number; quantite_pie: number;
};

export type DemandeAttente = {
  demandes: number;
  produits: number;
  /** Produits sans rien en route : personne n'est en train de les réapprovisionner. */
  sansRoute: { demandes: number; produits: number };
  /** Demandes sur des produits de la boutique hors du suivi PIE. */
  horsSuivi: { demandes: number; produits: number };
  liste: LigneAttente[];
};

type ProduitPie = Pick<AnalyseProduit, 'id' | 'nom' | 'masque' | 'disponible' | 'en_route'> & { quantite: { finale: number } };

export function demandeEnAttente(analyses: ProduitPie[], alertes: Record<string, number>, produitsBoutique: readonly string[]): DemandeAttente {
  const n = (id: string) => { const x = Math.floor(Number(alertes[id])); return Number.isFinite(x) && x > 0 ? x : 0; };
  const suivis = new Set<string>();
  const liste: LigneAttente[] = [];
  for (const a of analyses) {
    suivis.add(a.id);
    const d = n(a.id);
    if (!d || (a.disponible > 0 && !a.masque)) continue;
    liste.push({ product_id: a.id, nom: a.nom, demandes: d, masque: !!a.masque, disponible: a.disponible,
      en_route: Math.max(0, a.en_route || 0), quantite_pie: Math.max(0, Number(a.quantite?.finale) || 0) });
  }
  // Les plus attendus d'abord ; à égalité, ceux que rien ne réapprovisionne.
  liste.sort((x, y) => y.demandes - x.demandes || Number(x.en_route > 0) - Number(y.en_route > 0) || x.nom.localeCompare(y.nom, 'fr'));
  const sansRoute = liste.filter(x => x.en_route <= 0);
  const hors = new Set<string>();
  let horsDemandes = 0;
  for (const id of produitsBoutique) {
    if (suivis.has(id) || hors.has(id)) continue;
    const d = n(id);
    if (d) { hors.add(id); horsDemandes += d; }
  }
  return {
    demandes: liste.reduce((s, x) => s + x.demandes, 0),
    produits: liste.length,
    sansRoute: { demandes: sansRoute.reduce((s, x) => s + x.demandes, 0), produits: sansRoute.length },
    horsSuivi: { demandes: horsDemandes, produits: hors.size },
    liste,
  };
}
