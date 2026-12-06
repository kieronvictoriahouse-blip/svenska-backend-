/* ═══════════════════════════════════════════════════════════════
   PASSERELLE IA — AUCUNE DONNÉE PERSONNELLE VERS UN FOURNISSEUR

   Les moteurs n'envoient que des agrégats, le catalogue, le calendrier
   et des extraits de sources publiques. Ce contrôle est le dernier
   rempart : une demande qui contient une adresse e-mail, un numéro de
   téléphone ou une chaîne qui ressemble à un IBAN est refusée avant
   toute estimation et tout appel. Seule la nature de la donnée est
   journalisée, jamais sa valeur.

   Les codes produits (EAN/GTIN de 8 à 14 chiffres, sans indicatif) ne
   sont pas pris pour des numéros de téléphone.
   ═══════════════════════════════════════════════════════════════ */

export type DonneePersonnelle = 'email' | 'telephone' | 'iban';

/* Quantificateurs bornés : sans borne, une longue suite de lettres sans « @ »
   faisait un balayage quadratique (98 s pour 160 000 caractères en test). */
const EMAIL = /[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.[A-Za-z]{2,24}/;
// Avec indicatif international : +33 6 12 34 56 78, 0046 70 123 45 67…
const TEL_INTERNATIONAL = /(?:\+|\b00)[1-9][\d\s.\-()]{6,22}\d/g;
// France : 06 12 34 56 78, 01.23.45.67.89, 0612345678
const TEL_FRANCE = /(?:^|[^\d])0[1-9](?:[\s.\-]?\d{2}){4}(?![\d])/;
// Suède : 070-123 45 67, 08-123 456 78, 031 12 34 56
const TEL_SUEDE = /(?:^|[^\d])0\d{1,3}[\s-]\d{2,3}(?:[\s-]?\d{2,3}){1,3}(?![\d])/g;
// IBAN : deux lettres, deux chiffres, puis 11 à 30 caractères alphanumériques (espaces permis par groupes de 4).
const IBAN = /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/g;

const chiffres = (s: string) => (s.match(/\d/g) || []).length;

/** Natures de données personnelles trouvées dans un texte (vide = rien trouvé). */
export function donneesPersonnelles(texte: string): DonneePersonnelle[] {
  const t = String(texte || '');
  const out = new Set<DonneePersonnelle>();
  if (EMAIL.test(t)) out.add('email');
  for (const m of t.match(TEL_INTERNATIONAL) || []) {
    const n = chiffres(m);
    // « 00 » collé à des chiffres seuls peut être un code UPC/EAN : on exige alors un séparateur.
    const codeProduit = m.startsWith('00') && /^\d+$/.test(m);
    if (n >= 8 && n <= 15 && !codeProduit) { out.add('telephone'); break; }
  }
  if (TEL_FRANCE.test(t)) out.add('telephone');
  for (const m of t.match(TEL_SUEDE) || []) {
    const n = chiffres(m);
    if (n >= 8 && n <= 10) { out.add('telephone'); break; }
  }
  for (const m of t.match(IBAN) || []) {
    const compact = m.replace(/ /g, '');
    if (compact.length >= 15 && compact.length <= 34 && /\d{6,}/.test(compact.slice(4).replace(/[A-Z]/g, ''))) { out.add('iban'); break; }
  }
  return Array.from(out);
}
