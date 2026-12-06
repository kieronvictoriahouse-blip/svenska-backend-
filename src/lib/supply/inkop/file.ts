/* ═══════════════════════════════════════════════════════════════
   S08 · FILE D'ATTENTE HORS CONNEXION DE L'ASSISTANT D'ACHAT (pur)

   En magasin, le réseau manque souvent. Chaque saisie reçoit sur le
   téléphone une clé unique, est rangée dans la file (localStorage), puis
   envoyée dès que possible. Le serveur ignore une clé déjà reçue : un
   envoi rejoué ne crée jamais de doublon. Une saisie ne quitte la file
   que lorsque le serveur a confirmé sa clé.
   ═══════════════════════════════════════════════════════════════ */

export type SaisieLocale = {
  cleClient: string;
  type: 'prix' | 'indisponible' | 'nouveaute' | 'achat' | 'colis' | 'kilometrage' | 'temps';
  ean: string | null;
  productId: string | null;
  valeur: number | null;
  unite: 'sek' | 'kg' | 'km' | 'minutes' | 'unites' | null;
  saisieLe: string;
};

export const UNITE_PAR_TYPE: Record<SaisieLocale['type'], SaisieLocale['unite']> = {
  prix: 'sek', indisponible: null, nouveaute: 'sek', achat: 'unites', colis: 'kg', kilometrage: 'km', temps: 'minutes',
};

/** Clé client : 20 caractères aléatoires [A-Za-z0-9], compatible avec la contrainte de supply.saisies_terrain. */
export function nouvelleCle(aleatoire: (n: number) => Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(aleatoire(20), b => alphabet[b % alphabet.length]).join('');
}

export function ajouter(file: SaisieLocale[], s: SaisieLocale): SaisieLocale[] {
  return file.some(x => x.cleClient === s.cleClient) ? file : [...file, s];
}

/** Retire de la file ce que le serveur a confirmé (reçu ou déjà présent). Les refusées restent, pour correction. */
export function retirerConfirmees(file: SaisieLocale[], confirmees: string[]): SaisieLocale[] {
  const ok = new Set(confirmees);
  return file.filter(s => !ok.has(s.cleClient));
}

export function lireFile(brut: string | null): SaisieLocale[] {
  try {
    const v = JSON.parse(brut || '[]');
    return Array.isArray(v) ? v.filter(s => s && typeof s.cleClient === 'string') : [];
  } catch { return []; }
}
