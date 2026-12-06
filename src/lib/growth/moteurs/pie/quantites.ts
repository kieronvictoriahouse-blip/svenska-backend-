import { arrondi, ecartJours, type Motif } from './commun';
import { quantile } from './prevision';

/* ═══════════════════════════════════════════════════════════════
   PIE — COUVERTURE, ROTATION, PÉREMPTION, QUANTITÉ À COMMANDER

   Recommandations seulement : rien ici ne passe de commande. La
   quantité suggérée sert à la liste de la tournée d'achats.
   ═══════════════════════════════════════════════════════════════ */

/** Couverture en jours : (disponible + en route) ÷ demande par jour. null = aucune demande prévue. */
export function couverture(disponible: number, enRoute: number, tauxJour: number): number | null {
  const position = (Number(disponible) || 0) + (Number(enRoute) || 0);
  if (!(tauxJour > 0)) return null;
  return arrondi(Math.max(0, position) / tauxJour, 1);
}

/** Rotation sur 90 jours : unités vendues ÷ stock moyen. null si le stock moyen est nul. */
export function rotation(unites90: number, stockMoyen: number): number | null {
  if (!(stockMoyen > 0)) return null;
  return arrondi(unites90 / stockMoyen, 2);
}

/**
 * Quantités déjà commandées et pas encore reçues, par produit. Même
 * règle que lib/reappro.ts (bons « sent », « confirmed », « partial »,
 * « draft » ; reste = qty − received_qty), où le calcul est écrit en
 * ligne dans donneesReappro() et ne s'importe pas. Sert aux produits
 * masqués par la rupture, que l'écran d'achat ne charge pas.
 */
export function quantitesEnRoute(achats: Array<{ lines: any }>, lire: (v: any) => any[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const po of achats || []) {
    for (const l of lire(po.lines)) {
      const reste = (Number(l.qty) || 0) - (Number(l.received_qty) || 0);
      if (l.product_id && reste > 0) out[l.product_id] = (out[l.product_id] || 0) + reste;
    }
  }
  return out;
}

/* ─── Péremption (DLUO / DDM) ─────────────────────────────────────
   growth.stock_lots ne se décrémente pas à chaque vente : on suppose un
   écoulement « premier périmé, premier sorti ». Le stock physique
   d'aujourd'hui est donc porté par les lots aux dates les plus
   lointaines, les plus anciens étant réputés vendus. */

export type LotDluo = { quantity: number; best_before: string; created_at?: string | null };

export type Peremption = {
  /** Lots encore en rayon, du plus proche au plus lointain. */
  restants: Array<{ quantite: number; best_before: string }>;
  premiereDluo: string | null;
  /** Unités qui ne se vendront pas avant leur date moins la marge. */
  unitesARisque: number;
  /** Plus courte durée de vie observée à l'entrée (jours), null sans historique. */
  dureeVieJours: number | null;
};

export function analyserPeremption(lots: LotDluo[], stockPhysique: number, tauxJour: number, aujourdhui: string, marge: number): Peremption {
  const valides = (lots || []).filter(l => l && l.best_before && Number(l.quantity) > 0);
  const durees = valides
    .filter(l => l.created_at)
    .map(l => ecartJours(String(l.created_at).slice(0, 10), l.best_before))
    .filter(d => d > 0);
  const dureeVieJours = durees.length ? Math.min(...durees) : null;

  // Allocation du stock physique aux lots les plus lointains.
  let reste = Math.max(0, Math.floor(Number(stockPhysique) || 0));
  const restants: Array<{ quantite: number; best_before: string }> = [];
  for (const l of valides.slice().sort((a, b) => (a.best_before < b.best_before ? 1 : -1))) {
    if (reste <= 0) break;
    const q = Math.min(reste, Math.floor(Number(l.quantity)));
    restants.push({ quantite: q, best_before: l.best_before });
    reste -= q;
  }
  restants.reverse();

  // Écoulement au taux prévu, lot par lot dans l'ordre des dates.
  let unitesARisque = 0;
  let vendusCumul = 0;
  for (const l of restants) {
    const joursUtiles = Math.max(0, ecartJours(aujourdhui, l.best_before) - marge);
    const vendablesAvant = Math.max(0, tauxJour * joursUtiles - vendusCumul);
    const vendus = Math.min(l.quantite, vendablesAvant);
    unitesARisque += l.quantite - vendus;
    vendusCumul += vendus;
  }
  return {
    restants,
    premiereDluo: restants[0]?.best_before || null,
    unitesARisque: Math.floor(unitesARisque + 1e-9),
    dureeVieJours,
  };
}

/**
 * Plafond de péremption de la commande : les unités achetées arrivent
 * après le délai et partent après le stock déjà là (premier périmé,
 * premier sorti). Leur date la plus proche possible est l'arrivée plus
 * la plus courte durée de vie déjà observée sur ce produit ; on ne
 * commande pas plus que la demande attendue entre leur mise en vente et
 * cette date, moins la marge de sécurité. null = pas de plafond (aucun
 * lot connu).
 */
export function plafondPeremption(o: {
  dureeVieJours: number | null; delaiJours: number; marge: number;
  tauxJour: number; position: number;
}): number | null {
  if (o.dureeVieJours === null) return null;
  if (!(o.tauxJour > 0)) return 0;
  const finVente = o.delaiJours + o.dureeVieJours - o.marge; // en jours depuis aujourd'hui
  const epuisement = Math.max(o.delaiJours, Math.max(0, o.position) / o.tauxJour);
  return Math.max(0, Math.floor(o.tauxJour * Math.max(0, finVente - epuisement)));
}

export type Quantite = {
  /** Demande moyenne sur l'horizon (délai + revue). */
  moyenne: number;
  /** Stock cible = quantile du niveau de service. */
  cible: number;
  securite: number;
  besoin: number;
  arrondie: number;
  finale: number;
  motifs: Motif[];
};

/**
 * Quantité à acheter :
 *   cible   = quantile « niveau de service » de la demande sur l'horizon
 *             (= prévision + stock de sécurité)
 *   besoin  = cible − (disponible + en route)
 *   arrondi au conditionnement supérieur, plafonné par la péremption,
 *   puis écarté s'il reste sous la quantité minimale utile.
 */
export function quantiteACommander(o: {
  moyenne: number; vmr: number; service: number; position: number; pack: number;
  besoinMin: number; plafond: number | null;
}): Quantite {
  const motifs: Motif[] = [];
  const pack = Math.max(1, Math.floor(o.pack) || 1);
  const cible = quantile(o.moyenne, o.vmr, o.service).valeur;
  const securite = Math.max(0, cible - o.moyenne);
  const besoin = Math.max(0, cible - o.position);
  if (besoin <= 0 || besoin < o.besoinMin) {
    return { moyenne: o.moyenne, cible, securite, besoin, arrondie: 0, finale: 0, motifs: besoin > 0 ? [{ code: 'sous_minimum', besoin: arrondi(besoin, 2) }] : [] };
  }
  const arrondie = Math.ceil(besoin / pack) * pack;
  if (arrondie !== besoin) motifs.push({ code: 'arrondi_pack', pack, besoin: arrondi(besoin, 2) });
  let finale = arrondie;
  if (o.plafond !== null && finale > o.plafond) {
    finale = Math.floor(o.plafond / pack) * pack;
    motifs.push({ code: 'plafond_peremption', plafond: o.plafond });
  }
  return { moyenne: o.moyenne, cible, securite, besoin, arrondie, finale: Math.max(0, finale), motifs };
}
