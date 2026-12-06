import { createHmac } from 'node:crypto';

/* ═══════════════════════════════════════════════════════════════
   PSEUDONYMES DE CONTACT (contrat C12, commun avec le Conversion Engine)

   Même clé serveur et même dérivation que src/lib/conversion/
   contact-growth-c12.ts : HMAC-SHA-256 hexadécimal d'un tableau JSON
   préfixé par un domaine. Le schéma growth ne reçoit que ces empreintes,
   jamais l'adresse ni l'identifiant du brouillon.
   ═══════════════════════════════════════════════════════════════ */

export const DOMAINE_CONTACT = 'growth:c12:contact:v1';
export const DOMAINE_REQUETE = 'growth:c12:request:v1';

/** Clé commune, ou null si absente ou trop courte (moins de 32 octets). */
export function cleContact(env: Record<string, string | undefined> = process.env): string | null {
  const cle = env.CONVERSION_GROWTH_CONTACT_KEY_SECRET;
  return cle && Buffer.byteLength(cle, 'utf8') >= 32 ? cle : null;
}

const hmac = (cle: string, champs: string[]) => createHmac('sha256', cle).update(JSON.stringify(champs)).digest('hex');

export const normaliserEmail = (email: string) => String(email || '').trim().toLowerCase();

export function pseudonymeContact(cle: string, email: string): string | null {
  const e = normaliserEmail(email);
  return /^[^@\s]+@[^@\s]+$/.test(e) ? hmac(cle, [DOMAINE_CONTACT, e]) : null;
}

/** Référence d'idempotence d'une relance R1/R2 : boutique, brouillon, rang. */
export function referenceRelance(cle: string, boutique: string, commandeId: string, rang: 1 | 2): string {
  return hmac(cle, [DOMAINE_REQUETE, boutique, String(commandeId).toLowerCase(), String(rang)]);
}

/** Référence d'une preuve (source + horodatage) sans donnée lisible. */
export function referencePreuve(cle: string, source: string, contact: string, horodatage: string): string {
  return hmac(cle, ['growth:c09:preuve:v1', source, contact, horodatage]);
}
