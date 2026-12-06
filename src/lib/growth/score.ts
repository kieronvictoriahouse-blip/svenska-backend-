import type { Risque } from './types';

/* Score de priorité d'une opportunité :
     valeur à 90 jours × confiance × qualité des données × facteur de risque
     ÷ max(coût, plancher)
   Le plancher évite qu'une action « gratuite » au gain minuscule passe
   devant tout le reste. Les facteurs viennent des réglages. */

export const FACTEUR_RISQUE_DEFAUT: Record<Risque, number> = { R0: 1, R1: 0.9, R2: 0.7, R3: 0.4 };
export const COUT_PLANCHER_DEFAUT = 5;

const borne01 = (x: number) => Math.min(1, Math.max(0, Number.isFinite(x) ? x : 0));

export function scorePriorite(
  o: { value_90d_eur: number; cost_eur?: number; confidence: number; data_quality: number; risk: Risque },
  facteurs: Record<Risque, number> = FACTEUR_RISQUE_DEFAUT,
  plancher: number = COUT_PLANCHER_DEFAUT,
): number {
  const valeur = Math.max(0, Number(o.value_90d_eur) || 0);
  const cout = Math.max(Number(o.cost_eur) || 0, plancher > 0 ? plancher : COUT_PLANCHER_DEFAUT);
  const risque = facteurs[o.risk] ?? FACTEUR_RISQUE_DEFAUT[o.risk] ?? 0;
  const s = (valeur * borne01(o.confidence) * borne01(o.data_quality) * risque) / cout;
  return Math.round(s * 10_000) / 10_000;
}
