import { ErreurConfiguration, GOOGLE, appelerGoogle, borne, estJour, type AccesGoogle } from './google-api';

/* ═══════════════════════════════════════════════════════════════
   MERCHANT API, EN LECTURE (G01)

   Module pur : il reçoit { fetch, token }.

   - Produits : liste traitée par Google (après règles et sources
     complémentaires), statut par destination et problèmes.
   - Performances : clics et impressions par offre, par jour et par
     programme (gratuit = ORGANIC, annonces = ADS).

   Ce sont des clics mesurés par Google Shopping : jamais des
   sessions, à ne pas additionner aux chiffres GA4.
   ═══════════════════════════════════════════════════════════════ */

/** Pays dont on lit le statut de diffusion. */
export const PAYS_CIBLE = 'FR';
/** Garde-fou de pagination. */
const PAGES_MAX = 200;

export type StatutDestination = 'approved' | 'pending' | 'disapproved' | 'absent';

export type ProduitMerchant = {
  product_id: string;
  offer_id: string;
  content_language: string | null;
  feed_label: string | null;
  title: string | null;
  price: number | null;
  currency: string | null;
  availability: string | null;
  status_free_listings: StatutDestination;
  status_shopping_ads: StatutDestination;
  destination_statuses: unknown[];
  issues: unknown[];
};

export type LignePerfMerchant = {
  date: string;
  offer_id: string;
  program: 'free' | 'ads' | 'autre';
  clicks: number;
  impressions: number;
};

const texte = (v: unknown) => (typeof v === 'string' && v ? v : null);
const entier = (v: unknown) => {
  const n = Math.round(Number(v)); // int64 renvoyés en chaînes
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** Statut d'une destination (FREE_LISTINGS, SHOPPING_ADS…) pour un pays. */
export function statutDestination(destinations: unknown, contexte: string, pays = PAYS_CIBLE): StatutDestination {
  const liste = Array.isArray(destinations) ? destinations : [];
  const d = liste.find((x: any) => x?.reportingContext === contexte) as any;
  if (!d) return 'absent';
  const dans = (l: unknown) => Array.isArray(l) && l.includes(pays);
  if (dans(d.disapprovedCountries)) return 'disapproved';
  if (dans(d.pendingCountries)) return 'pending';
  if (dans(d.approvedCountries)) return 'approved';
  return 'absent';
}

export function versProduit(p: any, pays = PAYS_CIBLE): ProduitMerchant {
  // v1 : productAttributes ; v1beta : attributes.
  const a = p?.productAttributes ?? p?.attributes ?? {};
  const statut = p?.productStatus ?? {};
  const destinations = Array.isArray(statut.destinationStatuses) ? statut.destinationStatuses : [];
  const problemes = (Array.isArray(statut.itemLevelIssues) ? statut.itemLevelIssues : []).map((i: any) => ({
    code: texte(i?.code),
    severity: texte(i?.severity),
    attribute: texte(i?.attribute),
    reportingContext: texte(i?.reportingContext),
    description: texte(i?.description),
    detail: texte(i?.detail),
    resolution: texte(i?.resolution),
    applicableCountries: Array.isArray(i?.applicableCountries) ? i.applicableCountries : [],
  }));
  const nom = String(p?.name || '');
  const productId = nom.includes('/products/') ? nom.split('/products/')[1] : [p?.contentLanguage, p?.feedLabel, p?.offerId].join('~');
  // À VÉRIFIER : price { amountMicros, currencyCode } et availability dans productAttributes.
  const micros = Number(a?.price?.amountMicros);
  return {
    product_id: borne(productId),
    offer_id: borne(p?.offerId ?? ''),
    content_language: texte(p?.contentLanguage),
    feed_label: texte(p?.feedLabel),
    title: texte(a?.title),
    price: Number.isFinite(micros) ? Math.round(micros / 10_000) / 100 : null,
    currency: texte(a?.price?.currencyCode),
    availability: texte(a?.availability),
    status_free_listings: statutDestination(destinations, 'FREE_LISTINGS', pays),
    status_shopping_ads: statutDestination(destinations, 'SHOPPING_ADS', pays),
    destination_statuses: destinations,
    issues: problemes,
  };
}

/** products.list, toutes pages. */
export async function listerProduits(acces: AccesGoogle, compte: string, pays = PAYS_CIBLE): Promise<ProduitMerchant[]> {
  const out: ProduitMerchant[] = [];
  let pageToken: string | undefined;
  for (let i = 0; i < PAGES_MAX; i++) {
    const params = new URLSearchParams({ pageSize: String(GOOGLE.merchant.produitsParPage) });
    if (pageToken) params.set('pageToken', pageToken);
    const r = await appelerGoogle<{ products?: any[]; nextPageToken?: string }>(acces, 'merchant', `${GOOGLE.merchant.produits(compte)}?${params}`);
    for (const p of r.products || []) out.push(versProduit(p, pays));
    if (!r.nextPageToken) break;
    pageToken = r.nextPageToken;
  }
  return out;
}

/** Requête MCQL du rapport de performances (dates contrôlées : aucune injection). */
export function requetePerformance(du: string, au: string): string {
  if (!estJour(du) || !estJour(au)) throw new ErreurConfiguration(`Dates de rapport invalides : ${du} → ${au}`);
  return 'SELECT date, offer_id, marketing_method, clicks, impressions '
    + `FROM product_performance_view WHERE date BETWEEN '${du}' AND '${au}'`;
}

const programme = (m: unknown): LignePerfMerchant['program'] => (m === 'ORGANIC' ? 'free' : m === 'ADS' ? 'ads' : 'autre');
const jourDe = (d: any): string | null => {
  if (!d || !d.year || !d.month || !d.day) return null;
  return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
};

/** reports.search sur product_performance_view, toutes pages, agrégé par clé. */
export async function performance(acces: AccesGoogle, compte: string, du: string, au: string): Promise<LignePerfMerchant[]> {
  const query = requetePerformance(du, au);
  const parCle = new Map<string, LignePerfMerchant>();
  let pageToken: string | undefined;
  for (let i = 0; i < PAGES_MAX; i++) {
    const r = await appelerGoogle<{ results?: any[]; nextPageToken?: string }>(acces, 'merchant_rapports', GOOGLE.merchant.rapports(compte), {
      corps: { query, pageSize: GOOGLE.merchant.lignesRapportParPage, ...(pageToken ? { pageToken } : {}) },
    });
    for (const ligne of r.results || []) {
      const v = ligne?.productPerformanceView;
      const date = jourDe(v?.date);
      if (!v || !date || !v.offerId) continue;
      const l: LignePerfMerchant = {
        date, offer_id: borne(v.offerId), program: programme(v.marketingMethod),
        clicks: entier(v.clicks), impressions: entier(v.impressions),
      };
      const cle = `${l.date}|${l.offer_id}|${l.program}`;
      const deja = parCle.get(cle);
      if (deja) { deja.clicks += l.clicks; deja.impressions += l.impressions; }
      else parCle.set(cle, l);
    }
    if (!r.nextPageToken) break;
    pageToken = r.nextPageToken;
  }
  return Array.from(parCle.values());
}
