import { estLot } from './calendrier';
import type { ProduitRed } from './types';

/* ═══════════════════════════════════════════════════════════════
   QUALITÉ DES FICHES PRODUIT (tâche seo.fiches)

   Ce qui manque à une fiche active, par gravité :
   3 · ce qu'un acheteur doit pouvoir lire avant d'acheter une denrée
       (composition ou allergènes, règlement INCO 1169/2011, art. 14),
       ou une fiche sans photo ;
   2 · description courte ;
   1 · traductions, photos supplémentaires, GTIN, titre long, origine.
   L'adresse n'est pas un manque : sans slug figé, le site la calcule
   depuis le nom (url-fiche.ts), et la fiche est bien en ligne.
   Le poids n'est pas jugé ici : l'anomalie produit_sans_poids de Supply
   le tient déjà (et, après 20261207200000, prix_unitaire_motif).
   Une fiche dont la gravité totale atteint 3 devient une proposition
   SEO (« seo.fiche_incomplete ») : rien n'est corrigé automatiquement.
   ═══════════════════════════════════════════════════════════════ */

export type Defaut = { code: string; gravite: 1 | 2 | 3 };

const len = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().length;

/** Rayons « maison » : même règle que le front (scripts/lib/produits.js, HOME_CATS / isHome). */
export const RAYONS_MAISON = ['art-de-la-table', 'maison-deco'];

/** Denrée alimentaire : tout produit hors des rayons « maison » (règle unique du front). */
export const estDenree = (p: ProduitRed) => !RAYONS_MAISON.includes(String(p.categorie || ''));

export function auditerFiche(p: ProduitRed, descMin: number): Defaut[] {
  if (p.is_active === false) return [];
  const d: Defaut[] = [];
  const denree = estDenree(p);
  const lot = estLot(p);
  if (!p.image_url) d.push({ code: 'photo_absente', gravite: 3 });
  if (denree && !lot && len(p.ingredients_fr) === 0 && len(p.allergens_fr) === 0) d.push({ code: 'composition_absente', gravite: 3 });
  if (len(p.desc_fr) < descMin) d.push({ code: 'description_courte', gravite: 2 });
  if (len(p.desc_en) === 0) d.push({ code: 'traduction_en_absente', gravite: 1 });
  if (len(p.desc_sv) === 0) d.push({ code: 'traduction_sv_absente', gravite: 1 });
  if (!(Array.isArray(p.extra_images) && p.extra_images.length > 0)) d.push({ code: 'photos_supplementaires_absentes', gravite: 1 });
  if (!lot && !/^\d{8,14}$/.test(String(p.ean || '').trim())) d.push({ code: 'gtin_absent', gravite: 1 });
  if (len(p.name_fr) > 70) d.push({ code: 'titre_long', gravite: 1 });
  if (denree && !lot && len(p.origin_fr) === 0) d.push({ code: 'origine_absente', gravite: 1 });
  return d;
}

export const gravite = (d: Defaut[]) => d.reduce((s, x) => s + x.gravite, 0);

/** Fiches à proposer, de la plus grave à la moins grave (puis par identifiant, stable). */
export function fichesAProposer(produits: ProduitRed[], descMin: number, seuil = 3): Array<{ produit: ProduitRed; defauts: Defaut[]; gravite: number }> {
  return produits
    .map(produit => { const defauts = auditerFiche(produit, descMin); return { produit, defauts, gravite: gravite(defauts) }; })
    .filter(x => x.gravite >= seuil)
    .sort((a, b) => b.gravite - a.gravite || a.produit.id.localeCompare(b.produit.id));
}
