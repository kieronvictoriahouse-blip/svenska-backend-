import { DELAI_REQUETE_MS, ErreurApiGoogle, GOOGLE, appelerGoogle, borne, type AccesGoogle, type ReponseHttp } from './google-api';

/* ═══════════════════════════════════════════════════════════════
   SEARCH CONSOLE, EN LECTURE (G01)

   Module pur : il reçoit { fetch, token } et ne touche ni à la base
   ni à l'environnement.

   - Performances : date × page × requête × pays × appareil, données
     définitives seulement, paginées par startRow. Google retire les
     requêtes anonymisées du détail ; un second appel sans la dimension
     « requête » donne les totaux par page, et l'écart est rangé sous la
     requête « (autres) », pour que les totaux restent ceux de l'interface.
   - Inspection d'URL : état d'indexation des URL des sitemaps.

   Ce sont des clics et impressions mesurés par Google Search : jamais
   des sessions, à ne pas additionner aux chiffres GA4.
   ═══════════════════════════════════════════════════════════════ */

export const REQUETE_AUTRES = '(autres)';
const DIMENSIONS_DETAIL = ['date', 'page', 'query', 'country', 'device'];
const DIMENSIONS_TOTAUX = ['date', 'page', 'country', 'device'];
/** Garde-fou de pagination : 40 pages de 25 000 lignes par tranche. */
const PAGES_MAX = 40;

export type LigneGsc = {
  date: string;
  page: string;
  query: string;
  country: string;
  device: string;
  clicks: number;
  impressions: number;
  position: number | null;
};

type LigneBrute = { keys?: string[]; clicks?: number; impressions?: number; position?: number };

const entier = (v: unknown) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : 0;
};
const position = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.round(n * 100) / 100) : null;
};

/** searchAnalytics.query, toutes pages. */
export async function requeteAnalytics(
  acces: AccesGoogle,
  site: string,
  demande: { startDate: string; endDate: string; dimensions: string[] },
  opts: { lignesParPage?: number } = {},
): Promise<LigneBrute[]> {
  const rowLimit = opts.lignesParPage ?? GOOGLE.gsc.lignesParPage;
  const out: LigneBrute[] = [];
  for (let page = 0; page < PAGES_MAX; page++) {
    const r = await appelerGoogle<{ rows?: LigneBrute[] }>(acces, 'gsc', GOOGLE.gsc.searchAnalytics(site), {
      corps: {
        startDate: demande.startDate,
        endDate: demande.endDate,
        dimensions: demande.dimensions,
        type: 'web',
        dataState: 'final',
        aggregationType: 'auto',
        rowLimit,
        startRow: page * rowLimit,
      },
    });
    const lignes = Array.isArray(r.rows) ? r.rows : [];
    out.push(...lignes);
    if (lignes.length < rowLimit) return out;
  }
  return out;
}

/** Lignes quotidiennes de [du, au], requêtes anonymisées comprises sous « (autres) ». */
export async function lireJours(
  acces: AccesGoogle,
  site: string,
  du: string,
  au: string,
  opts: { lignesParPage?: number } = {},
): Promise<LigneGsc[]> {
  const detail = await requeteAnalytics(acces, site, { startDate: du, endDate: au, dimensions: DIMENSIONS_DETAIL }, opts);
  const totaux = await requeteAnalytics(acces, site, { startDate: du, endDate: au, dimensions: DIMENSIONS_TOTAUX }, opts);

  const lignes: LigneGsc[] = [];
  const sommes = new Map<string, { clics: number; impressions: number; posImpr: number }>();
  const cle = (k: unknown[]) => JSON.stringify(k);

  for (const r of detail) {
    const [date, page, query, country, device] = r.keys || [];
    if (!date || !page) continue;
    const l: LigneGsc = {
      date, page: borne(page), query: borne(query ?? ''), country: country ?? '', device: device ?? '',
      clicks: entier(r.clicks), impressions: entier(r.impressions), position: position(r.position),
    };
    lignes.push(l);
    const k = cle([date, page, country ?? '', device ?? '']);
    const s = sommes.get(k) || { clics: 0, impressions: 0, posImpr: 0 };
    s.clics += l.clicks;
    s.impressions += l.impressions;
    s.posImpr += (Number(r.position) || 0) * l.impressions;
    sommes.set(k, s);
  }

  for (const t of totaux) {
    const [date, page, country, device] = t.keys || [];
    if (!date || !page) continue;
    const s = sommes.get(cle([date, page, country ?? '', device ?? ''])) || { clics: 0, impressions: 0, posImpr: 0 };
    const totalImpr = entier(t.impressions);
    const clics = entier(t.clicks) - s.clics;
    const impressions = totalImpr - s.impressions;
    if (clics <= 0 && impressions <= 0) continue;
    // Position moyenne pondérée des requêtes absentes du détail.
    let pos: number | null = null;
    if (impressions > 0 && Number(t.position) > 0) {
      const p = (Number(t.position) * totalImpr - s.posImpr) / impressions;
      if (Number.isFinite(p) && p >= 1) pos = Math.round(p * 100) / 100;
    }
    lignes.push({
      date, page: borne(page), query: REQUETE_AUTRES, country: country ?? '', device: device ?? '',
      clicks: Math.max(0, clics), impressions: Math.max(0, impressions), position: pos,
    });
  }
  return lignes;
}

/* ─── Inspection d'URL ──────────────────────────────────────────── */

export type LigneIndex = {
  url: string;
  verdict: string | null;
  coverage_state: string | null;
  indexing_state: string | null;
  robots_txt_state: string | null;
  page_fetch_state: string | null;
  last_crawl: string | null;
  google_canonical: string | null;
  user_canonical: string | null;
  crawled_as: string | null;
};

const texte = (v: unknown) => (typeof v === 'string' && v ? v : null);

export async function inspecterUrl(acces: AccesGoogle, site: string, url: string, langue = 'fr-FR'): Promise<LigneIndex> {
  const r = await appelerGoogle<any>(acces, 'gsc_inspection', GOOGLE.gsc.inspection, {
    corps: { inspectionUrl: url, siteUrl: site, languageCode: langue },
  });
  const s = r?.inspectionResult?.indexStatusResult || {};
  return {
    url: borne(url),
    verdict: texte(s.verdict),
    coverage_state: texte(s.coverageState),
    indexing_state: texte(s.indexingState),
    robots_txt_state: texte(s.robotsTxtState),
    page_fetch_state: texte(s.pageFetchState),
    last_crawl: texte(s.lastCrawlTime),
    google_canonical: texte(s.googleCanonical),
    user_canonical: texte(s.userCanonical),
    crawled_as: texte(s.crawledAs),
  };
}

/** L'URL appartient-elle à la propriété (préfixe d'URL ou domaine) ? */
export function urlDansPropriete(url: string, site: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
  if (site.startsWith('sc-domain:')) {
    const domaine = site.slice('sc-domain:'.length).toLowerCase();
    const hote = u.hostname.toLowerCase();
    return hote === domaine || hote.endsWith('.' + domaine);
  }
  return url.startsWith(site);
}

/** Sitemaps déclarés dans Search Console pour la propriété. */
export async function listerSitemaps(acces: AccesGoogle, site: string): Promise<string[]> {
  const r = await appelerGoogle<{ sitemap?: Array<{ path?: string }> }>(acces, 'gsc_sitemaps', GOOGLE.gsc.sitemaps(site));
  return (r.sitemap || []).map(s => s.path || '').filter(p => urlDansPropriete(p, site));
}

const decoderXml = (s: string) => s
  .replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&amp;/g, '&')
  .trim();

function balisesLoc(xml: string): string[] {
  return Array.from(xml.matchAll(/<loc>\s*([\s\S]*?)\s*<\/loc>/gi), m => decoderXml(m[1]));
}

/** URL des pages listées par les sitemaps (index de sitemaps suivi sur un niveau).
    Les sitemaps sont publics : la requête ne porte aucun jeton Google. Seules
    les adresses de la propriété sont lues et retenues. */
export async function urlsDesSitemaps(
  acces: Pick<AccesGoogle, 'fetch'>,
  site: string,
  sitemaps: string[],
  max = 5_000,
): Promise<string[]> {
  const pages = new Set<string>();
  const vus = new Set<string>();
  const lire = async (adresse: string, profondeur: number): Promise<void> => {
    if (vus.has(adresse) || vus.size >= 50 || pages.size >= max || !urlDansPropriete(adresse, site)) return;
    vus.add(adresse);
    let rep: ReponseHttp;
    try {
      rep = await acces.fetch(adresse, { method: 'GET', headers: { accept: 'application/xml,text/xml' }, signal: AbortSignal.timeout(DELAI_REQUETE_MS), cache: 'no-store' });
    } catch (e: any) {
      throw new ErreurApiGoogle('sitemap', 0, null, `réseau : ${String(e?.message || e)}`);
    }
    if (!rep.ok) throw new ErreurApiGoogle('sitemap', rep.status, null, `sitemap illisible : ${adresse}`);
    const xml = await rep.text();
    if (/<sitemapindex[\s>]/i.test(xml)) {
      if (profondeur > 0) return;
      for (const enfant of balisesLoc(xml)) await lire(enfant, profondeur + 1);
      return;
    }
    for (const loc of balisesLoc(xml)) {
      if (pages.size >= max) break;
      if (urlDansPropriete(loc, site)) pages.add(loc);
    }
  };
  for (const s of sitemaps) await lire(s, 0);
  return Array.from(pages).sort();
}
