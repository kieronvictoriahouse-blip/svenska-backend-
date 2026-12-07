import Anthropic from '@anthropic-ai/sdk';
import { cleIA, demanderAvecRepli, demanderIA } from './passerelle';
import { stockageSupabase } from './stockage';
import type { DemandeIA, DependancesIA, ResultatAvecRepli, ResultatIA } from './types';

/* Point d'entrée des moteurs : demander(demande), ou demanderOuRepli()
   avec une règle fixe quand l'IA ne répond pas.
   Client officiel Anthropic, sans nouvelle tentative automatique : un
   appel réservé = un appel au plus. Clé : IA_ANTHROPIC_KEY, sinon
   ANTHROPIC_API_KEY (Vercel), voir cleIA(). */

const deps: DependancesIA = {
  stockage: stockageSupabase,
  client: (cle) => new Anthropic({ apiKey: cle, maxRetries: 0 }) as any,
};

/** Nom de la variable de clé que ce déploiement lit (jamais la valeur), ou null. */
export function variableCleIA(): string | null {
  return cleIA(process.env)?.nom ?? null;
}

export function demander(d: DemandeIA): Promise<ResultatIA> {
  return demanderIA(d, deps);
}

export function demanderOuRepli<T>(d: DemandeIA, repli: () => T | Promise<T>): Promise<ResultatAvecRepli<T>> {
  return demanderAvecRepli(d, deps, repli);
}

export type { DemandeIA, ResultatIA, ResultatAvecRepli, GammeModele, SchemaJson, MotifNonGenere } from './types';
