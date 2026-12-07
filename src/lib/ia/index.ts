import Anthropic from '@anthropic-ai/sdk';
import { demanderIA } from './passerelle';
import { stockageSupabase } from './stockage';
import type { DemandeIA, ResultatIA } from './types';

/* Point d'entrée des moteurs : demander(demande).
   Client officiel Anthropic, sans nouvelle tentative automatique : un
   appel réservé = un appel au plus. Clé : IA_ANTHROPIC_KEY (Vercel). */

export function demander(d: DemandeIA): Promise<ResultatIA> {
  return demanderIA(d, {
    stockage: stockageSupabase,
    client: (cle) => new Anthropic({ apiKey: cle, maxRetries: 0 }) as any,
  });
}

export type { DemandeIA, ResultatIA, GammeModele, SchemaJson, MotifNonGenere } from './types';
