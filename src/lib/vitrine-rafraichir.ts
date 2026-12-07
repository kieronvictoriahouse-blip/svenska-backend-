/* ═══════════════════════════════════════════════════════════════
   RECONSTRUCTION NOCTURNE DE LA VITRINE (Merchant, § 2 et § 7)

   La vitrine est un site statique : fiches pré-générées, sitemap et
   flux Google Shopping (google-shopping.xml) ne sont recalculés qu'au
   build (scripts/build.js du dépôt vitrine). Le workflow GitHub
   « Rafraîchir le site » devait relancer ce build toutes les 4 heures,
   mais son secret VERCEL_DEPLOY_HOOK n'a jamais été posé : il ne
   faisait rien.

   Constat du 7/12/2026 : aucun déploiement de la vitrine du 19/11 au
   4/12. Pendant 15 jours, les fiches des produits masqués sont restées
   en ligne avec « en stock » dans leurs données structurées ; la source
   « Trouvé par Google » de Merchant Center les a relevées, et 48
   produits masqués y étaient encore visibles, dont 42 « en stock ».

   Ce module appelle, une fois par nuit, le Deploy Hook de la vitrine
   (variable FRONT_DEPLOY_HOOK_URL du back). Heure : 21 h 30 UTC, soit
   22 h 30 à Paris l'hiver et 23 h 30 l'été, avant la lecture du flux
   par Merchant (chaque jour à minuit, heure de Paris).

   Sans la variable : rien n'est appelé, la tâche répond « ignorée ».
   Seule une adresse de Deploy Hook Vercel est acceptée (aucun appel
   vers une autre destination, même si la variable est mal remplie).
   L'adresse n'est jamais renvoyée ni journalisée : c'est un secret.
   ═══════════════════════════════════════════════════════════════ */

export type ResultatRafraichissement =
  | { statut: 'ignore'; raison: string }
  | { statut: 'demande'; code: number }
  | { statut: 'erreur'; raison: string; code?: number };

/** Adresse de Deploy Hook Vercel : https://api.vercel.com/v1/integrations/deploy/<projet>/<clé>. */
export function adresseHookValide(brut: unknown): URL | null {
  if (typeof brut !== 'string' || !brut.trim()) return null;
  let u: URL;
  try { u = new URL(brut.trim()); } catch { return null; }
  if (u.protocol !== 'https:' || u.hostname !== 'api.vercel.com' || u.username || u.password || u.port) return null;
  if (!/^\/v1\/integrations\/deploy\/[A-Za-z0-9_]+\/[A-Za-z0-9_]+\/?$/.test(u.pathname)) return null;
  return u;
}

type Fetch = (url: string, init?: { method?: string; signal?: AbortSignal }) => Promise<{ ok: boolean; status: number }>;

/** Demande un déploiement de la vitrine. Ne lève jamais : renvoie un statut lisible. */
export async function rafraichirVitrine(brut: unknown, fetcher: Fetch, delaiMs = 10_000): Promise<ResultatRafraichissement> {
  if (typeof brut !== 'string' || !brut.trim()) {
    return { statut: 'ignore', raison: 'FRONT_DEPLOY_HOOK_URL absent : aucune reconstruction demandée' };
  }
  const u = adresseHookValide(brut);
  if (!u) return { statut: 'erreur', raison: 'FRONT_DEPLOY_HOOK_URL n\'est pas une adresse de Deploy Hook Vercel' };
  const ctrl = new AbortController();
  const minuterie = setTimeout(() => ctrl.abort(), delaiMs);
  try {
    const r = await fetcher(u.toString(), { method: 'POST', signal: ctrl.signal });
    if (!r.ok) return { statut: 'erreur', raison: `Vercel a refusé la demande (HTTP ${r.status})`, code: r.status };
    return { statut: 'demande', code: r.status };
  } catch (e: any) {
    return { statut: 'erreur', raison: e?.name === 'AbortError' ? 'Vercel n\'a pas répondu à temps' : 'Appel à Vercel impossible' };
  } finally {
    clearTimeout(minuterie);
  }
}
