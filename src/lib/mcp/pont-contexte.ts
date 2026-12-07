import type { User } from '@supabase/supabase-js';

/* ═══════════════════════════════════════════════════════════════════
   Pont interne MCP → routes admin existantes

   Le MCP réutilise les routes du back-office (mêmes validations, mêmes
   garde-fous, aucun calcul recopié) en les appelant dans le processus.
   requireAuth reconnaît ces requêtes par l'OBJET lui-même : seule une
   requête construite par lib/mcp/pont.ts, enregistrée ici dans une
   WeakMap, porte un acteur. Aucun en-tête, cookie ni jeton ne peut la
   simuler depuis l'extérieur. L'acteur est l'administrateur réel dont le
   profil MCP a été vérifié (droits, niveau, outil) juste avant.
   ═══════════════════════════════════════════════════════════════════ */

const internes = new WeakMap<object, User>();

export function marquerRequeteInterne(req: object, utilisateur: User): void {
  internes.set(req, utilisateur);
}

/** Acteur MCP si `req` a été construite par le pont, sinon undefined. */
export function acteurInterne(req: object): User | undefined {
  return internes.get(req);
}
