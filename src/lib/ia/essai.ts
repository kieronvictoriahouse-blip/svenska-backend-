import type { DemandeIA, SchemaJson } from './types';

/* ═══════════════════════════════════════════════════════════════
   ESSAI DE CONNEXION À LA PASSERELLE

   Un seul appel, le plus petit possible : Haiku, réponse fixe « ok »,
   max_tokens ramené au plancher du schéma (plus la réserve de
   raisonnement), aucun cache. Il passe par demanderIA() comme les
   moteurs : contrôles, réservation, plafond en base, journal
   growth.ai_usage. Tâche « ia.essai » du moteur BLG : refusé tant que
   la passerelle est coupée ou BLG sous le niveau 2. Coût attendu :
   moins d'un millième de dollar.
   ═══════════════════════════════════════════════════════════════ */

export const SCHEMA_ESSAI: SchemaJson = {
  type: 'object', additionalProperties: false, required: ['reponse'],
  properties: { reponse: { type: 'string', enum: ['ok'] } },
};

export function demandeEssai(boutique: string): DemandeIA {
  return {
    boutique, engine: 'BLG', tache: 'ia.essai', gamme: 'haiku',
    systeme: 'Essai de connexion technique. Réponds uniquement avec l’objet JSON demandé.',
    consigne: 'Réponds ok.',
    schema: SCHEMA_ESSAI,
    max_tokens: 1, // relevé par la passerelle au plancher du schéma
    cache_jours: 0,
  };
}
