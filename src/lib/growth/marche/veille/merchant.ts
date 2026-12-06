import { ErreurConfiguration, GOOGLE, appelerGoogle, borne, estJour, type AccesGoogle } from '../../connecteurs/google-api';

/* ═══════════════════════════════════════════════════════════════
   GOOGLE SHOPPING : RAPPORTS MERCHANT DU COMPTE DE LA BOUTIQUE

   API officielle et gratuite (reports.search, même connecteur que G01),
   lue avec l'accès Google configuré par Growth. Trois vues :
   - price_competitiveness_product_view : prix de référence (benchmark)
     des offres comparables, par offre de la boutique ;
   - price_insights_product_view : prix suggéré par Google et effets
     prévus (impressions, clics, conversions) ;
   - competitive_visibility_competitor_view : domaines concurrents vus
     sur Google Shopping, pour la DÉCOUVERTE de nouveaux concurrents.

   L'offre (offer_id) du flux est l'identifiant du produit du catalogue
   (google-shopping.xml, <g:id>).

   À VÉRIFIER au premier appel réel : noms des champs et éligibilité du
   compte (les vues de compétitivité exigent un historique de diffusion).
   Les tests portent sur des réponses SIMULÉES au format documenté.
   ═══════════════════════════════════════════════════════════════ */

const PAGES_MAX = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DOMAINE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export type ReferencePrix = {
  product_id: string; titre: string | null; prix: number | null; devise: string | null;
  reference: number | null; suggere: number | null;
  effets: { impressions: number | null; clics: number | null; conversions: number | null; efficacite: string | null } | null;
};
export type DomaineVu = { domaine: string; categorie: number; jours: number; rang_moyen: number | null; recouvrement: number | null; visibilite_relative: number | null; position_superieure: number | null };

const montant = (m: any): number | null => {
  const micros = Number(m?.amountMicros);
  return Number.isFinite(micros) && micros > 0 ? Math.round(micros / 10_000) / 100 : null;
};
const fraction = (v: unknown): number | null => {
  const n = Number(v);
  return v === undefined || v === null || !Number.isFinite(n) ? null : Math.round(n * 1000) / 1000;
};

async function toutesPages(acces: AccesGoogle, compte: string, query: string): Promise<any[]> {
  const lignes: any[] = [];
  let pageToken: string | undefined;
  for (let i = 0; i < PAGES_MAX; i++) {
    const r = await appelerGoogle<{ results?: any[]; nextPageToken?: string }>(acces, 'merchant_rapports', GOOGLE.merchant.rapports(compte), {
      corps: { query, pageSize: GOOGLE.merchant.lignesRapportParPage, ...(pageToken ? { pageToken } : {}) },
    });
    lignes.push(...(r.results || []));
    if (!r.nextPageToken) break;
    pageToken = r.nextPageToken;
  }
  return lignes;
}

export const REQUETE_COMPETITIVITE = "SELECT offer_id, title, price, benchmark_price FROM price_competitiveness_product_view WHERE report_country_code = 'FR'";
export const REQUETE_SUGGESTIONS = 'SELECT offer_id, title, price, suggested_price, predicted_impressions_change_fraction, '
  + 'predicted_clicks_change_fraction, predicted_conversions_change_fraction, effectiveness FROM price_insights_product_view';

export function requeteVisibilite(du: string, au: string, categorie: number): string {
  if (!estJour(du) || !estJour(au) || !Number.isInteger(categorie) || categorie <= 0) throw new ErreurConfiguration('Requête de visibilité invalide');
  return 'SELECT date, domain, is_your_domain, rank, page_overlap_rate, higher_position_rate, relative_visibility '
    + `FROM competitive_visibility_competitor_view WHERE date BETWEEN '${du}' AND '${au}' `
    + `AND report_country_code = 'FR' AND report_category_id = ${categorie} AND traffic_source = 'ALL'`;
}

/** Prix de référence et prix suggérés, par produit du catalogue. */
export async function lireReferencesPrix(acces: AccesGoogle, compte: string): Promise<ReferencePrix[]> {
  const parProduit = new Map<string, ReferencePrix>();
  const fiche = (offre: unknown) => {
    const id = borne(offre ?? '', 64).toLowerCase();
    if (!UUID.test(id)) return null;
    let r = parProduit.get(id);
    if (!r) { r = { product_id: id, titre: null, prix: null, devise: null, reference: null, suggere: null, effets: null }; parProduit.set(id, r); }
    return r;
  };
  for (const l of await toutesPages(acces, compte, REQUETE_COMPETITIVITE)) {
    const v = l?.priceCompetitivenessProductView;
    const r = v && fiche(v.offerId);
    if (!r) continue;
    r.titre = typeof v.title === 'string' ? v.title.slice(0, 300) : r.titre;
    r.prix = montant(v.price) ?? r.prix;
    r.devise = typeof v.price?.currencyCode === 'string' ? v.price.currencyCode : r.devise;
    // Le prix de référence n'est retenu qu'en euros (même devise que notre offre).
    if (!v.benchmarkPrice?.currencyCode || v.benchmarkPrice.currencyCode === 'EUR') r.reference = montant(v.benchmarkPrice);
  }
  for (const l of await toutesPages(acces, compte, REQUETE_SUGGESTIONS)) {
    const v = l?.priceInsightsProductView;
    const r = v && fiche(v.offerId);
    if (!r) continue;
    r.titre = r.titre ?? (typeof v.title === 'string' ? v.title.slice(0, 300) : null);
    r.prix = r.prix ?? montant(v.price);
    if (!v.suggestedPrice?.currencyCode || v.suggestedPrice.currencyCode === 'EUR') r.suggere = montant(v.suggestedPrice);
    r.effets = {
      impressions: fraction(v.predictedImpressionsChangeFraction), clics: fraction(v.predictedClicksChangeFraction),
      conversions: fraction(v.predictedConversionsChangeFraction), efficacite: typeof v.effectiveness === 'string' ? v.effectiveness : null,
    };
  }
  return Array.from(parProduit.values());
}

/** Domaines concurrents vus sur Google Shopping (France), agrégés sur la période. */
export async function lireDomainesConcurrents(acces: AccesGoogle, compte: string, du: string, au: string, categories: number[]): Promise<DomaineVu[]> {
  const acc = new Map<string, { categorie: number; jours: Set<string>; rangs: number[]; recouvrement: number[]; visibilite: number[]; superieure: number[] }>();
  for (const categorie of categories) {
    for (const l of await toutesPages(acces, compte, requeteVisibilite(du, au, categorie))) {
      const v = l?.competitiveVisibilityCompetitorView;
      const domaine = String(v?.domain || '').toLowerCase().replace(/^www\./, '');
      if (!v || v.isYourDomain === true || !DOMAINE.test(domaine) || domaine.length > 120) continue;
      const a = acc.get(domaine) ?? { categorie, jours: new Set<string>(), rangs: [], recouvrement: [], visibilite: [], superieure: [] };
      const d = v.date;
      if (d?.year) a.jours.add(`${d.year}-${d.month}-${d.day}`);
      const push = (t: number[], x: unknown) => { const n = Number(x); if (x !== undefined && x !== null && Number.isFinite(n)) t.push(n); };
      push(a.rangs, v.rank); push(a.recouvrement, v.pageOverlapRate); push(a.visibilite, v.relativeVisibility); push(a.superieure, v.higherPositionRate);
      acc.set(domaine, a);
    }
  }
  const moy = (t: number[]) => (t.length ? Math.round((t.reduce((s, x) => s + x, 0) / t.length) * 1000) / 1000 : null);
  return Array.from(acc.entries()).map(([domaine, a]) => ({
    domaine, categorie: a.categorie, jours: a.jours.size, rang_moyen: moy(a.rangs), recouvrement: moy(a.recouvrement),
    visibilite_relative: moy(a.visibilite), position_superieure: moy(a.superieure),
  })).sort((x, y) => (y.recouvrement ?? 0) - (x.recouvrement ?? 0) || x.domaine.localeCompare(y.domaine));
}
