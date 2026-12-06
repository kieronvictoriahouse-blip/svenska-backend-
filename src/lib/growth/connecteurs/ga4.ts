import { GOOGLE, appelerGoogle, borne, type AccesGoogle } from './google-api';

/* ═══════════════════════════════════════════════════════════════
   GA4 DATA API, EN LECTURE (G01)

   Module pur : il reçoit { fetch, token }.

   runReport par date × groupe de canaux de la session × source ×
   support × campagne × page de destination : sessions, sessions
   engagées, événements clés, revenus d'achat.

   Ce sont des sessions GA4 : seules les visites qui ont accepté la
   mesure d'audience sont comptées. Elles ne se comparent ni ne
   s'additionnent aux clics Search Console ou Merchant.
   ═══════════════════════════════════════════════════════════════ */

export const DIMENSIONS_GA4 = ['date', 'sessionDefaultChannelGroup', 'sessionSource', 'sessionMedium', 'sessionCampaignName', 'landingPage'] as const;
export const METRIQUES_GA4 = ['sessions', 'engagedSessions', 'keyEvents', 'purchaseRevenue'] as const;
const PAGES_MAX = 50;

export type LigneGa4 = {
  date: string;
  channel_group: string;
  source: string;
  medium: string;
  campaign: string;
  landing_page: string;
  sessions: number;
  engaged_sessions: number;
  key_events: number;
  purchase_revenue: number;
};

export type RapportGa4 = {
  lignes: LigneGa4[];
  /** Des lignes ont été regroupées par GA4 sous « (other) » (cardinalité trop forte). */
  perteAutres: boolean;
  /** Seuils de confidentialité appliqués par GA4 (petits effectifs masqués). */
  seuils: boolean;
  /** Jetons restants pour la journée sur la propriété, si GA4 les renvoie. */
  quotaJourRestant: number | null;
};

const nombre = (v: unknown, decimales = 0) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  const f = 10 ** decimales;
  return Math.round(n * f) / f;
};
const jour = (v: unknown): string | null => {
  const s = String(v ?? '');
  return /^\d{8}$/.test(s) ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : null;
};

export function corpsRapport(du: string, au: string, limit: number, offset: number) {
  return {
    dateRanges: [{ startDate: du, endDate: au }],
    dimensions: DIMENSIONS_GA4.map(name => ({ name })),
    metrics: METRIQUES_GA4.map(name => ({ name })),
    limit: String(limit),
    offset: String(offset),
    keepEmptyRows: false,
    returnPropertyQuota: true,
  };
}

/** runReport, toutes pages, sur [du, au]. */
export async function rapportQuotidien(
  acces: AccesGoogle,
  propriete: string,
  du: string,
  au: string,
  opts: { lignesParPage?: number } = {},
): Promise<RapportGa4> {
  const limit = opts.lignesParPage ?? GOOGLE.ga4.lignesParPage;
  const parCle = new Map<string, LigneGa4>();
  const rapport: RapportGa4 = { lignes: [], perteAutres: false, seuils: false, quotaJourRestant: null };

  let offset = 0;
  for (let page = 0; page < PAGES_MAX; page++) {
    const r = await appelerGoogle<any>(acces, 'ga4', GOOGLE.ga4.runReport(propriete), {
      corps: corpsRapport(du, au, limit, offset),
    });
    // Les colonnes suivent les en-têtes renvoyés (ordre de la demande par défaut).
    const dims: string[] = Array.isArray(r?.dimensionHeaders) ? r.dimensionHeaders.map((h: any) => h?.name) : [...DIMENSIONS_GA4];
    const mets: string[] = Array.isArray(r?.metricHeaders) ? r.metricHeaders.map((h: any) => h?.name) : [...METRIQUES_GA4];
    const d = (row: any, nom: string) => row?.dimensionValues?.[dims.indexOf(nom)]?.value;
    const m = (row: any, nom: string) => row?.metricValues?.[mets.indexOf(nom)]?.value;

    const lignes: any[] = Array.isArray(r?.rows) ? r.rows : [];
    for (const row of lignes) {
      const date = jour(d(row, 'date'));
      if (!date) continue;
      const l: LigneGa4 = {
        date,
        channel_group: borne(d(row, 'sessionDefaultChannelGroup'), 200),
        source: borne(d(row, 'sessionSource'), 300),
        medium: borne(d(row, 'sessionMedium'), 200),
        campaign: borne(d(row, 'sessionCampaignName'), 300),
        landing_page: borne(d(row, 'landingPage')),
        sessions: nombre(m(row, 'sessions')),
        engaged_sessions: nombre(m(row, 'engagedSessions')),
        key_events: nombre(m(row, 'keyEvents'), 2),
        purchase_revenue: nombre(m(row, 'purchaseRevenue'), 2),
      };
      const cle = JSON.stringify([l.date, l.channel_group, l.source, l.medium, l.campaign, l.landing_page]);
      const deja = parCle.get(cle);
      if (deja) {
        deja.sessions += l.sessions;
        deja.engaged_sessions += l.engaged_sessions;
        deja.key_events = nombre(deja.key_events + l.key_events, 2);
        deja.purchase_revenue = nombre(deja.purchase_revenue + l.purchase_revenue, 2);
      } else parCle.set(cle, l);
    }

    if (r?.metadata?.dataLossFromOtherRow) rapport.perteAutres = true;
    if (r?.metadata?.subjectToThresholding) rapport.seuils = true;
    const restant = Number(r?.propertyQuota?.tokensPerDay?.remaining);
    if (Number.isFinite(restant)) rapport.quotaJourRestant = restant;

    const total = Number(r?.rowCount) || 0;
    offset += limit;
    if (!lignes.length || offset >= total) break;
  }
  rapport.lignes = Array.from(parCle.values());
  return rapport;
}
