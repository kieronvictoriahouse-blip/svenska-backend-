import { quantile } from '@/lib/growth/moteurs/pie/prevision';

/* ═══════════════════════════════════════════════════════════════
   S02 · SCÉNARIOS DE DEMANDE SUR LA PRÉVISION PIE

   Le taux hebdomadaire et la dispersion viennent de PIE (prevoirHebdo :
   Croston/SBA ou lissage, sur les seuls jours disponibles). Ce module
   n'estime rien de nouveau. Il :
   · projette sur 7, 14, 30, 60 et 90 jours, avec un indice saisonnier
     borné à [0,5 ; 2] (neutre sans signal) ;
   · donne trois scénarios, quantiles de la loi PIE (Poisson ou
     binomiale négative) : prudent q25, central q50, optimiste q90 ;
   · qualifie la confiance (un produit peu observé est en confiance
     basse) ;
   · mesure l'erreur (WAPE, biais) quand le réel arrive.
   tauxRetreci (vers la catégorie) est écrit et testé mais N'EST PAS
   branché (contre-revue Growth du 7/12) : le taux reste celui de PIE,
   seule source. Le brancher changerait la prévision de PIE ; à décider
   avec Growth, sur la mesure WAPE, pas par défaut.
   ═══════════════════════════════════════════════════════════════ */

export const HORIZONS = [7, 14, 30, 60, 90] as const;
export type Horizon = typeof HORIZONS[number];
export type Confiance = 'haute' | 'moyenne' | 'basse';

export type EntreePrevision = {
  hebdo: number;
  vmr: number;
  classe: string;
  /** Semaines où le produit était réellement disponible. */
  semainesExposees: number;
  /** Une partie de la demande observée est une borne basse (épuisement rapide, produit masqué). */
  censure: boolean;
};

export type Scenario = { horizon: Horizon; moyenne: number; prudent: number; central: number; optimiste: number; facteurSaison: number; confiance: Confiance };

export function confiance(e: EntreePrevision): Confiance {
  if (e.censure || e.semainesExposees < 4) return 'basse';
  if (e.semainesExposees >= 8 && (e.classe === 'regulier' || e.classe === 'erratique')) return 'haute';
  return 'moyenne';
}

export const borneSaison = (f: number) => (Number.isFinite(f) && f > 0 ? Math.min(2, Math.max(0.5, f)) : 1);

export function scenarios(e: EntreePrevision, facteurSaison: (horizon: Horizon) => number = () => 1): Scenario[] {
  const conf = confiance(e);
  return HORIZONS.map(h => {
    const f = borneSaison(facteurSaison(h));
    const mu = Math.max(0, e.hebdo) / 7 * h * f;
    const vmr = Math.max(1, e.vmr || 1);
    return {
      horizon: h,
      moyenne: Math.round(mu * 100) / 100,
      prudent: quantile(mu, vmr, 0.25).valeur,
      central: quantile(mu, vmr, 0.5).valeur,
      optimiste: quantile(mu, vmr, 0.9).valeur,
      facteurSaison: f,
      // Une demande censurée sous-estime : l'optimiste reste un plancher, signalé par la confiance basse.
      confiance: conf,
    };
  });
}

/**
 * Taux d'un produit peu observé, rétréci vers celui de sa catégorie :
 * (ventes + k × tauxCat × 1) / (exposition + k), en jours, k = 14 par défaut.
 * Avec beaucoup d'exposition, le taux propre domine.
 */
export function tauxRetreci(ventes: number, joursExposes: number, tauxCategorieJour: number | null, k = 14): number {
  const propre = joursExposes > 0 ? ventes / joursExposes : 0;
  if (tauxCategorieJour === null || !Number.isFinite(tauxCategorieJour) || tauxCategorieJour < 0) return propre;
  return (ventes + k * tauxCategorieJour) / (Math.max(0, joursExposes) + k);
}

/** Erreur d'une série de prévisions : WAPE = Σ|réel − prévu| / Σ réel ; biais = Σ(prévu − réel) / Σ réel. */
export function erreurs(paires: Array<{ prevu: number; reel: number }>): { wape: number | null; biais: number | null; n: number } {
  const reel = paires.reduce((s, p) => s + p.reel, 0);
  if (!paires.length || reel <= 0) return { wape: null, biais: null, n: paires.length };
  return {
    wape: paires.reduce((s, p) => s + Math.abs(p.reel - p.prevu), 0) / reel,
    biais: paires.reduce((s, p) => s + (p.prevu - p.reel), 0) / reel,
    n: paires.length,
  };
}
