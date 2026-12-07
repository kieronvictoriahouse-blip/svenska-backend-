/* ═══════════════════════════════════════════════════════════════
   S08 · PHOTO DU TICKET DE CAISSE (pur)

   La photo part en base64 depuis le téléphone, vers un bucket PRIVÉ
   (inkop-kvitton, migration 313 préparée). Le type est déduit des
   premiers octets, jamais du nom ni de l'en-tête déclaré ; 3 Mo au plus.
   Aucune lecture par une IA : le titulaire saisit le ticket comme avant
   (la photo est la pièce justificative).
   ═══════════════════════════════════════════════════════════════ */

export const BUCKET_KVITTON = 'inkop-kvitton';
export const TAILLE_MAX_PHOTO = 3 * 1024 * 1024;

export type PhotoLue = { ok: true; octets: Uint8Array; type: 'image/jpeg' | 'image/png' | 'image/webp'; extension: 'jpg' | 'png' | 'webp' } | { ok: false; erreur: string };

export function lirePhoto(base64OuDataUrl: unknown): PhotoLue {
  if (typeof base64OuDataUrl !== 'string' || !base64OuDataUrl) return { ok: false, erreur: 'photo absente' };
  const brut = base64OuDataUrl.replace(/^data:[^;,]{0,40};base64,/, '');
  if (!/^[A-Za-z0-9+/=\s]+$/.test(brut)) return { ok: false, erreur: 'photo illisible' };
  if (brut.length > Math.ceil(TAILLE_MAX_PHOTO * 4 / 3) + 8) return { ok: false, erreur: 'photo trop lourde (3 Mo au plus)' };
  const octets = Uint8Array.from(Buffer.from(brut, 'base64'));
  if (octets.length < 12) return { ok: false, erreur: 'photo illisible' };
  if (octets.length > TAILLE_MAX_PHOTO) return { ok: false, erreur: 'photo trop lourde (3 Mo au plus)' };
  const debut = (sig: number[], depuis = 0) => sig.every((b, i) => octets[depuis + i] === b);
  if (debut([0xff, 0xd8, 0xff])) return { ok: true, octets, type: 'image/jpeg', extension: 'jpg' };
  if (debut([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { ok: true, octets, type: 'image/png', extension: 'png' };
  if (debut([0x52, 0x49, 0x46, 0x46]) && debut([0x57, 0x45, 0x42, 0x50], 8)) return { ok: true, octets, type: 'image/webp', extension: 'webp' };
  return { ok: false, erreur: 'format refusé (JPEG, PNG ou WebP)' };
}

/** Chemin privé : boutique/jour/clé. La clé client rend l'envoi rejouable sans doublon. */
export function cheminPhoto(boutique: string, cleClient: string, saisieLe: string, extension: string): string | null {
  if (!/^[a-z]{2,8}$/.test(boutique) || !/^[A-Za-z0-9_-]{8,64}$/.test(cleClient) || !/^(jpg|png|webp)$/.test(extension)) return null;
  const jour = new Date(saisieLe);
  if (Number.isNaN(jour.getTime())) return null;
  return `${boutique}/${jour.toISOString().slice(0, 10)}/${cleClient}.${extension}`;
}
