import type { Saisie } from './jeton';

/* ═══════════════════════════════════════════════════════════════
   S08 · écriture des saisies de l'assistant d'achat (contre-audit
   Conversion du 7/12, écarts 1 et 2).

   · Lot empoisonné : un lot refusé par une contrainte est rejoué saisie
     par saisie ; seule la fautive est refusée, avec sa vraie raison. Le
     message « migration 313 » est réservé à l'absence du type.
   · Plafond par acheteur, sur 24 heures glissantes : au-delà, l'envoi est
     refusé (429) et un événement part dans system_events. Un jeton fuité
     ne peut plus remplir la base ni le stockage sans limite.
   Fonctions pures, testées sans base.
   ═══════════════════════════════════════════════════════════════ */

export const PLAFOND_SAISIES_24H = 2000;
export const PLAFOND_TICKETS_24H = 60;
export const DUREE_DEFAUT_JOURS = 7; // une tournée ; 30 jours au plus sur demande

export type Refus = { cleClient: string; erreur: string };
type ErreurBase = { message?: string; code?: string } | null | undefined;

/** Erreur due à une contrainte de la table (et non à la base indisponible). */
export function estViolation(e: ErreurBase): boolean {
  if (!e) return false;
  return /^23/.test(String(e.code || '')) || /violates|check constraint|not-null/i.test(String(e.message || ''));
}

/** Raison lisible d'une contrainte refusée. */
export function raisonContrainte(e: ErreurBase): string {
  const m = String(e?.message || '');
  if (/saisies_terrain_type_check/.test(m)) return 'type pas encore activé (migration 313)';
  if (/saisies_terrain_313_check/.test(m)) return 'saisie incomplète : substitution sans produit prévu, ticket sans photo ou frais sans montant en kr';
  const c = m.match(/constraint "([a-z0-9_]+)"/i);
  return 'refusée par la base' + (c ? ` (${c[1]})` : '');
}

/**
 * Refus avant écriture, quand la saisie ne peut pas passer :
 * · une substitution dont le produit prévu n'est plus au catalogue de la boutique ;
 * · un ticket envoyé sans sa photo par la route des saisies (il passe par /kvitto).
 */
export function refusAvantEcriture(s: Saisie, productIdRetenu: string | null): string | null {
  if (s.type === 'substitution' && !productIdRetenu) return 'substitution : le produit prévu n’est plus au catalogue';
  if (s.type === 'kvitto') return 'ticket : à envoyer avec sa photo';
  return null;
}

/**
 * Écrit un lot ; en cas de contrainte refusée, rejoue saisie par saisie.
 * Toute autre erreur (base indisponible…) remonte telle quelle : rien n'est confirmé.
 */
export async function ecrireParLot<L extends { cle_client: string }>(
  lignes: L[],
  ecrire: (lot: L[]) => Promise<{ error: ErreurBase }>,
): Promise<{ acceptees: string[]; refusees: Refus[]; erreur: string | null }> {
  if (!lignes.length) return { acceptees: [], refusees: [], erreur: null };
  const { error } = await ecrire(lignes);
  if (!error) return { acceptees: lignes.map(l => l.cle_client), refusees: [], erreur: null };
  if (!estViolation(error)) return { acceptees: [], refusees: [], erreur: String(error.message || 'erreur base') };
  const acceptees: string[] = [];
  const refusees: Refus[] = [];
  for (const l of lignes) {
    const r = await ecrire([l]);
    if (!r.error) acceptees.push(l.cle_client);
    else if (estViolation(r.error)) refusees.push({ cleClient: l.cle_client, erreur: raisonContrainte(r.error) });
    else return { acceptees, refusees, erreur: String(r.error.message || 'erreur base') };
  }
  return { acceptees, refusees, erreur: null };
}

/** Plafond sur 24 heures glissantes : déjà reçues + envoi courant. */
export function depassePlafond(dejaRecues: number, envoi: number, plafond: number): boolean {
  return dejaRecues + envoi > plafond;
}
