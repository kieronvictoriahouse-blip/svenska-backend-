import { cleValide, normaliserSujet } from '../normaliser';
import type { PointSignal } from '../types';

/* ═══════════════════════════════════════════════════════════════
   MIE M2 — PAGES VUES WIKIPEDIA (source « wikipedia_vues »)

   API REST officielle de Wikimedia (Pageviews), sans clé, gratuite,
   historique depuis juillet 2015. Règles d'usage respectées :
   User-Agent identifié avec l'adresse du site, un appel par article et
   par semaine, aucune donnée personnelle (compteurs publics agrégés).
   Agent « user » : les robots identifiés sont exclus par Wikimedia.

   Mesure : intérêt culturel en langue française (fr.wikipedia), pas une
   intention d'achat. Les points sont hebdomadaires (lundi → dimanche),
   et seules les semaines complètes sont écrites.
   ═══════════════════════════════════════════════════════════════ */

export const USER_AGENT_WIKIMEDIA = 'SwedishCravingsMIE/1.0 (https://www.swedishcravings.fr; veille saisonniere)';
export const BASE_PAGES_VUES = 'https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/fr.wikipedia.org/all-access/user/';
export const ARTICLES_MAX = 40;

export type ArticleSuivi = { cle: string; article: string };

/** Réglage mie.wikipedia_articles : { "clé ou terme": "Titre de l'article" }. */
export function articlesSuivis(reglage: unknown): ArticleSuivi[] {
  const out: ArticleSuivi[] = [];
  const vus = new Set<string>();
  if (!reglage || typeof reglage !== 'object' || Array.isArray(reglage)) return out;
  for (const [terme, titre] of Object.entries(reglage as Record<string, unknown>)) {
    if (typeof titre !== 'string' || !titre.trim() || titre.length > 200) continue;
    const cle = normaliserSujet(terme).cle;
    if (!cleValide(cle) || vus.has(cle)) continue;
    vus.add(cle);
    out.push({ cle, article: titre.trim() });
    if (out.length >= ARTICLES_MAX) break;
  }
  return out;
}

const compact = (jour: string) => jour.replace(/-/g, '') + '00';

export function urlPagesVues(article: string, du: string, au: string): string {
  return BASE_PAGES_VUES + encodeURIComponent(article.replace(/ /g, '_')) + '/daily/' + compact(du) + '/' + compact(au);
}

const jourDe = (ts: unknown) => {
  const s = String(ts ?? '');
  return /^\d{10}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null;
};
const plus = (jour: string, n: number) => new Date(Date.parse(jour + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Réponse Pageviews → points hebdomadaires. `du` doit être un lundi et
 * `au` un dimanche ; un jour absent de la réponse vaut 0 (Wikimedia
 * n'écrit pas les jours sans vue).
 */
export function pointsWikipedia(suivi: ArticleSuivi, reponse: unknown, du: string, au: string): PointSignal[] {
  if (new Date(du + 'T00:00:00Z').getUTCDay() !== 1 || new Date(au + 'T00:00:00Z').getUTCDay() !== 0 || au < du) {
    throw new Error('Période Wikipedia : du un lundi, au un dimanche');
  }
  const items = (reponse as any)?.items;
  if (!Array.isArray(items)) throw new Error('Réponse Wikimedia inattendue : « items » absent');
  const parJour = new Map<string, number>();
  for (const it of items) {
    const j = jourDe(it?.timestamp);
    const v = Number(it?.views);
    if (!j || !Number.isFinite(v) || v < 0) throw new Error('Réponse Wikimedia inattendue : jour ou valeur illisible');
    if (it?.granularity && it.granularity !== 'daily') throw new Error('Réponse Wikimedia inattendue : granularité ' + it.granularity);
    parJour.set(j, (parJour.get(j) || 0) + v);
  }
  const out: PointSignal[] = [];
  for (let lundi = du; lundi <= au; lundi = plus(lundi, 7)) {
    const dimanche = plus(lundi, 6);
    if (dimanche > au) break;
    let total = 0;
    for (let k = 0; k < 7; k++) total += parJour.get(plus(lundi, k)) || 0;
    out.push({
      source: 'wikipedia_vues', sujet_cle: suivi.cle, sujet_brut: suivi.article.slice(0, 300), langue: 'fr', geo: 'FR',
      granularite: 'semaine', periode_debut: lundi, periode_fin: dimanche, mesure: 'pages_vues', valeur: total,
      intention: 'culturel', reference_externe: 'https://fr.wikipedia.org/wiki/' + encodeURIComponent(suivi.article.replace(/ /g, '_')),
    });
  }
  return out;
}

export type FetchWiki = (url: string, init: { headers: Record<string, string> }) => Promise<{ status: number; ok: boolean; json(): Promise<unknown> }>;

/** Un article : null si Wikimedia ne le connaît pas (404), sinon ses points. */
export async function lireArticle(f: FetchWiki, suivi: ArticleSuivi, du: string, au: string): Promise<PointSignal[] | null> {
  const r = await f(urlPagesVues(suivi.article, du, au), { headers: { 'User-Agent': USER_AGENT_WIKIMEDIA, 'Api-User-Agent': USER_AGENT_WIKIMEDIA, Accept: 'application/json' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Wikimedia a répondu ${r.status} pour « ${suivi.article} »`);
  return pointsWikipedia(suivi, await r.json(), du, au);
}
