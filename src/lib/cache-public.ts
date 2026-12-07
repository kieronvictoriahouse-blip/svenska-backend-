/* ═══════════════════════════════════════════════════════════════
   CACHE CDN DES LECTURES PUBLIQUES (§ 7, sortie réseau Supabase)

   Relevé du 7/12/2026 sur les journaux Supabase (24 h) :
     - la sortie réseau est à plus de 90 % de l'API de la base
       (PostgREST), pas les images ;
     - /rest/v1/products : environ 3 100 appels par jour, et
       /rest/v1/orders environ 1 270 : chaque page vue de la vitrine
       redemande /api/products (tout le catalogue, ~365 Ko), qui relit
       le catalogue ET les commandes pour le stock réservé.

   Ces lectures sont identiques pour tous les visiteurs : le CDN de
   Vercel les garde quelques minutes. La vitrine gardait déjà le
   catalogue 5 minutes dans le navigateur (sd-api-client.js), ce délai
   n'est donc pas nouveau. Le paiement revérifie le stock réel (409) :
   un article épuisé entre-temps ne se vend pas.

   Règles :
     - seulement les réponses PUBLIQUES et réussies (200). Jamais une
       réponse du back-office : elle part en « private, no-store » ;
     - Vercel ne met jamais en cache une requête qui porte l'en-tête
       Authorization (critères du CDN Vercel) : le back-office lit
       toujours en direct, même sur la même adresse ;
     - le navigateur revalide à chaque fois (no-cache) : il ne sert
       jamais au back-office une copie publique gardée localement ;
     - le délai côté CDN passe par Vercel-CDN-Cache-Control, qui ne
       concerne que le CDN de Vercel.
   ═══════════════════════════════════════════════════════════════ */

/** Catalogue complet : 5 minutes, puis 10 minutes de copie servie pendant le rafraîchissement. */
export const CDN_CATALOGUE = 'max-age=300, stale-while-revalidate=600';
/** Fiche, rayons, textes : 2 minutes, puis 10 minutes pendant le rafraîchissement. */
export const CDN_FICHE = 'max-age=120, stale-while-revalidate=600';

/** Navigateur : garde la réponse mais la revalide toujours auprès du CDN. */
export const NAVIGATEUR_PUBLIC = 'public, no-cache';
/** Back-office ou réponse personnelle : ni CDN ni navigateur. */
export const PRIVE = 'private, no-store';

type AvecEntetes = { headers: Headers; status: number };

/**
 * Pose les en-têtes de cache d'une lecture publique réussie.
 * Une réponse autre que 200 n'est pas touchée (aucune erreur en cache).
 */
export function cachePublic<T extends AvecEntetes>(res: T, cdn: string = CDN_CATALOGUE): T {
  if (res.status !== 200) return res;
  res.headers.set('Cache-Control', NAVIGATEUR_PUBLIC);
  res.headers.set('Vercel-CDN-Cache-Control', cdn);
  return res;
}

/** Réponse du back-office : jamais en cache. */
export function cachePrive<T extends AvecEntetes>(res: T): T {
  res.headers.set('Cache-Control', PRIVE);
  res.headers.delete('Vercel-CDN-Cache-Control');
  return res;
}

/** Lecture publique ou back-office, selon le jeton validé par la route. */
export function cacheSelon<T extends AvecEntetes>(res: T, admin: boolean, cdn: string = CDN_CATALOGUE): T {
  return admin ? cachePrive(res) : cachePublic(res, cdn);
}
