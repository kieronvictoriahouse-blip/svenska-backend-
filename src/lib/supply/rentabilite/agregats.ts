import type { calculerContribution } from '@/lib/conversion/contribution';

/* ═══════════════════════════════════════════════════════════════
   S06 · RENTABILITÉ PAR AXE, SUR LA CONTRIBUTION DE CONVERSION

   La contribution d'une commande est calculée par Conversion
   (calculerContribution) et n'est jamais recalculée ici. S06 la ventile
   par ligne au prorata de la recette, puis l'agrège par produit, lot,
   catégorie, fournisseur, canal ou campagne.

   Deux garde-fous :
   · une contribution manquante n'est jamais comptée comme 0 : l'axe
     affiche « N commandes sans contribution » à part ;
   · le transport entrant fait déjà partie du coût d'achat (règle du
     11/11 : transport de la tournée réparti au prorata). L'ajouter en
     plus serait un double comptage : refusé.
   ═══════════════════════════════════════════════════════════════ */

export type Contribution = ReturnType<typeof calculerContribution>;

export type LigneVente = {
  commande: string;
  productId: string;
  recetteMinor: number;
  axes: Partial<Record<Axe, string | null>>;
};

export type Axe = 'produit' | 'lot' | 'categorie' | 'fournisseur' | 'canal' | 'campagne' | 'mois';

export type Agregat = {
  cle: string;
  commandes: number;
  recetteMinor: number;
  /** Contribution des seules lignes dont la commande a une contribution connue. */
  contributionMinor: number;
  recetteCouverteMinor: number;
  /** Lignes dont la commande n'a pas de contribution calculable (coût manquant…). */
  lignesSansContribution: number;
  tauxContribution: number | null;
  estimee: boolean;
};

/** Ventile la contribution d'une commande sur ses lignes, au prorata de la recette ; l'arrondi va à la dernière ligne. */
export function ventiler(contributionMinor: number, recettes: number[]): number[] {
  const total = recettes.reduce((s, r) => s + r, 0);
  if (total <= 0) return recettes.map((_, i) => (i === recettes.length - 1 ? contributionMinor : 0));
  const parts = recettes.map(r => Math.trunc(contributionMinor * r / total));
  parts[parts.length - 1] += contributionMinor - parts.reduce((s, p) => s + p, 0);
  return parts;
}

/**
 * Contrat C06 v1 (Conversion, figé le 6/12) : les axes produit, lot,
 * catégorie, fournisseur, canal et mois utilisent la contribution AVANT
 * acquisition ; seul l'axe campagne porte l'acquisition. Sinon tout
 * l'axe produit serait « sans contribution » tant que l'acquisition
 * n'est pas justifiée commande par commande.
 */
export function montantPourAxe(c: Contribution | undefined, axe: Axe): { minor: number | null; estimee: boolean } {
  if (!c) return { minor: null, estimee: false };
  if (axe === 'campagne') return { minor: c.contributionMinor, estimee: c.etat === 'estimated' };
  // Avant acquisition : l'état publié porte sur la contribution complète ; seul « realized » garantit l'absence d'estimation.
  return { minor: c.contributionAvantAcquisitionMinor, estimee: c.etat !== 'realized' };
}

export function agreger(lignes: LigneVente[], contributions: Map<string, Contribution>, axe: Axe): Agregat[] {
  const parCommande = new Map<string, LigneVente[]>();
  for (const l of lignes) parCommande.set(l.commande, [...(parCommande.get(l.commande) || []), l]);
  const groupes = new Map<string, Agregat & { _cmd: Set<string> }>();
  const groupe = (cle: string) => {
    let g = groupes.get(cle);
    if (!g) {
      g = { cle, commandes: 0, recetteMinor: 0, contributionMinor: 0, recetteCouverteMinor: 0, lignesSansContribution: 0, tauxContribution: null, estimee: false, _cmd: new Set() };
      groupes.set(cle, g);
    }
    return g;
  };
  for (const [commande, ls] of Array.from(parCommande.entries())) {
    const m = montantPourAxe(contributions.get(commande), axe);
    const connue = m.minor !== null;
    const parts = connue ? ventiler(m.minor as number, ls.map(l => l.recetteMinor)) : [];
    ls.forEach((l, i) => {
      const g = groupe(l.axes[axe] || 'non_renseigne');
      g._cmd.add(commande);
      g.recetteMinor += l.recetteMinor;
      if (connue) {
        g.contributionMinor += parts[i];
        g.recetteCouverteMinor += l.recetteMinor;
        if (m.estimee) g.estimee = true;
      } else {
        g.lignesSansContribution++;
      }
    });
  }
  return Array.from(groupes.values()).map(({ _cmd, ...g }) => ({
    ...g,
    commandes: _cmd.size,
    tauxContribution: g.recetteCouverteMinor > 0 ? g.contributionMinor / g.recetteCouverteMinor : null,
  })).sort((a, b) => b.recetteMinor - a.recetteMinor);
}

/** Produits dont la contribution est négative ou sous un seuil (taux), sur une base suffisante. */
export function sousRentables(ag: Agregat[], seuilTaux = 0.15, recetteMin = 1000): Agregat[] {
  return ag.filter(a => a.tauxContribution !== null && a.recetteCouverteMinor >= recetteMin && a.tauxContribution < seuilTaux)
    .sort((a, b) => (a.tauxContribution ?? 0) - (b.tauxContribution ?? 0));
}

/**
 * Refuse un poste « transport entrant » ajouté à un coût d'achat qui le
 * contient déjà. Rend la liste des doubles comptages détectés.
 */
export function doublesTransportEntrant(postes: Array<{ commande: string; coutAchatInclutTransport: boolean; transportEntrantMinor: number | null }>): string[] {
  return postes.filter(p => p.coutAchatInclutTransport && (p.transportEntrantMinor ?? 0) > 0).map(p => p.commande);
}
