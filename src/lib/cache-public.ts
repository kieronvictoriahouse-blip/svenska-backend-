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
   catalogue 5 minutes dans le navigateur (sd-api-client.js). Le
   paiement revérifie le stock réel (409) : un article épuisé
   entre-temps ne se vend pas.

   Règles (contre-audit Conversion du 7/12, R1 à R3) :
     - seulement les réponses PUBLIQUES et réussies (200) ;
     - jamais le back-office (jeton valide) : « private, no-store » ;
     - jamais une requête qui nomme sa boutique par l'en-tête
       x-boutique : la clé du CDN ne contient que l'adresse, un tel
       appel aurait pu ranger le catalogue d'une autre boutique (ou un
       catalogue vide) sous l'adresse normale. Les vitrines passent par
       ?boutique=, qui fait partie de l'adresse ;
     - Vary: Authorization, X-Boutique sur chaque réponse publique :
       une requête portant un jeton ou une boutique en en-tête n'a pas
       la même clé et ne reçoit jamais la copie publique ;
     - navigateur : « public, max-age=0, must-revalidate » (il revalide
       toujours ; « no-cache » aurait pu exclure la réponse du CDN) ;
     - délai côté CDN : Vercel-CDN-Cache-Control, propre au CDN.
   ═══════════════════════════════════════════════════════════════ */

/** Catalogue complet : 5 minutes, puis 1 minute de copie servie pendant le rafraîchissement. */
export const CDN_CATALOGUE = 'max-age=300, stale-while-revalidate=60';
/** Fiche, rayons, textes : 2 minutes, puis 1 minute pendant le rafraîchissement. */
export const CDN_FICHE = 'max-age=120, stale-while-revalidate=60';

/** Navigateur : garde la réponse mais la revalide toujours auprès du CDN. */
export const NAVIGATEUR_PUBLIC = 'public, max-age=0, must-revalidate';
/** Back-office ou réponse personnelle : ni CDN ni navigateur. */
export const PRIVE = 'private, no-store';
/** En-têtes qui changent la réponse sans changer l'adresse. */
export const VARY_PUBLIC = 'Authorization, X-Boutique';

type AvecEntetes = { headers: Headers; status: number };
type Requete = { headers: Headers };

/**
 * Pose les en-têtes de cache d'une lecture publique réussie.
 * Une réponse autre que 200 n'est pas touchée (aucune erreur en cache).
 */
export function cachePublic<T extends AvecEntetes>(res: T, cdn: string = CDN_CATALOGUE): T {
  if (res.status !== 200) return res;
  res.headers.set('Cache-Control', NAVIGATEUR_PUBLIC);
  res.headers.set('Vercel-CDN-Cache-Control', cdn);
  res.headers.append('Vary', VARY_PUBLIC);
  return res;
}

/** Réponse du back-office ou non partageable : jamais en cache. */
export function cachePrive<T extends AvecEntetes>(res: T): T {
  res.headers.set('Cache-Control', PRIVE);
  res.headers.delete('Vercel-CDN-Cache-Control');
  return res;
}

/**
 * Lecture publique ou non, selon le jeton validé par la route et l'en-tête x-boutique.
 * Une requête qui porte x-boutique ou un jeton n'est jamais partagée.
 */
export function cacheSelon<T extends AvecEntetes>(req: Requete, res: T, admin: boolean, cdn: string = CDN_CATALOGUE): T {
  if (admin || req.headers.has('x-boutique') || req.headers.has('authorization')) return cachePrive(res);
  return cachePublic(res, cdn);
}
