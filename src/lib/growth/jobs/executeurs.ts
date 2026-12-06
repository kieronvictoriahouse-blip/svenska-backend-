import type { Executeur } from '../types';

/* Registre des exécuteurs, par type d'action. Vide en G00 : chaque
   moteur ajoute les siens dans sa PR (une ligne par type). Tant qu'un
   type n'a pas d'exécuteur, ses actions approuvées attendent. */
export const EXECUTEURS: Record<string, Executeur> = {
};
