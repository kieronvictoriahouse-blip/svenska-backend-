import { supabaseAdmin } from '@/lib/supabase';
import { growthDb, toutLire, verifier } from '../../db';
import type { ContributionSupply, Inspection, LigneGa4, LigneGsc, PerfOffre, ProduitBoutique, ProduitMerchant } from './detecteurs';

/* Lectures du module SEO & Shopping, partagées par les tâches (seo.detecteurs,
   shp.diagnostics) et l'écran Croissance → Acquisition. Lecture seule. */

export const ajouterJours = (jour: string, n: number) => new Date(Date.parse(jour + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

/** Dernier jour présent dans une table de source (les données Google arrivent avec 2 à 3 jours de retard). */
export async function dernierJour(boutique: string, table: 'gsc_daily' | 'merchant_perf_daily' | 'ga4_daily' | 'merchant_products', colonne: 'date' | 'snapshot_date'): Promise<string | null> {
  const r = verifier(await growthDb().from(table).select(colonne).eq('boutique_id', boutique)
    .order(colonne, { ascending: false }).limit(1), table) as any[];
  return r?.[0]?.[colonne] ? String(r[0][colonne]).slice(0, 10) : null;
}

/** Lignes Search Console d'une fenêtre ; pays au format de Search Console (« fra »), vide = tous. */
export async function chargerGsc(boutique: string, du: string, au: string, pays: string): Promise<LigneGsc[]> {
  const lignes = await toutLire<any>((de, a) => {
    let q = growthDb().from('gsc_daily').select('page, query, clicks, impressions, position')
      .eq('boutique_id', boutique).gte('date', du).lte('date', au);
    if (pays) q = q.eq('country', pays);
    return q.order('date').order('page').order('query').order('country').order('device').range(de, a);
  }, 'search console');
  return lignes.map(l => ({
    page: String(l.page), query: String(l.query), clicks: Number(l.clicks) || 0, impressions: Number(l.impressions) || 0,
    position: l.position === null || l.position === undefined ? null : Number(l.position),
  }));
}

/** Inspections d'URL depuis une date (toutes ; le détecteur garde la dernière de chaque URL). */
export async function chargerInspections(boutique: string, depuis: string): Promise<Inspection[]> {
  return toutLire<Inspection>((de, a) => growthDb().from('gsc_page_index')
    .select('url, checked_on, verdict, coverage_state, indexing_state, robots_txt_state, page_fetch_state, google_canonical, user_canonical')
    .eq('boutique_id', boutique).gte('checked_on', depuis).order('url').order('checked_on').range(de, a), 'inspections');
}

export async function chargerGa4(boutique: string, du: string, au: string): Promise<LigneGa4[]> {
  const lignes = await toutLire<any>((de, a) => growthDb().from('ga4_daily')
    .select('channel_group, sessions, purchase_revenue')
    .eq('boutique_id', boutique).gte('date', du).lte('date', au)
    .order('date').order('channel_group').order('source').order('medium').order('campaign').order('landing_page').range(de, a), 'ga4');
  return lignes.map(l => ({ channel_group: String(l.channel_group || ''), sessions: Number(l.sessions) || 0, purchase_revenue: Number(l.purchase_revenue) || 0 }));
}

export async function chargerProduitsSeo(boutique: string): Promise<ProduitBoutique[]> {
  return toutLire<ProduitBoutique>((de, a) => supabaseAdmin.from('products')
    .select('id, name_fr, is_active, stock, track_stock, price, image_url, slug')
    .eq('boutique_id', boutique).order('id').range(de, a), 'produits');
}

/** Contribution des ventes web à marge calculable (réelle ou estimée) sur 90 jours, tenue par
    Supply (C06) : growth.mie_veille_economie_v2 (121), sommée sur les produits, avec le nombre
    de lignes réellement constatées pour afficher « estimée » tant qu'elles ne le sont pas toutes. */
export async function chargerContribution(boutique: string): Promise<ContributionSupply> {
  const lignes = await toutLire<any>((de, a) => (growthDb().rpc('mie_veille_economie_v2', { p_boutique: boutique, p_jours: 90 }) as any).range(de, a), 'économie supply');
  return lignes.reduce((s: ContributionSupply, l: any) => ({
    lignes: s.lignes + (Number(l.lignes_c06) || 0),
    lignes_realisees: (s.lignes_realisees || 0) + (Number(l.lignes_realisees) || 0),
    recette_minor: s.recette_minor + (Number(l.recette_minor) || 0),
    contribution_minor: s.contribution_minor + (Number(l.contribution_minor) || 0),
  }), { lignes: 0, lignes_realisees: 0, recette_minor: 0, contribution_minor: 0 });
}

/** Propositions MIE « page à améliorer » ouvertes, par produit (contrat SEO v1 de la MIE). */
export async function chargerMieOuvertes(boutique: string): Promise<Map<string, string>> {
  const lignes = verifier(await growthDb().from('v_opportunites_seo_v1').select('opportunite_id, produit_id')
    .eq('boutique_id', boutique).eq('type', 'page_a_ameliorer').not('produit_id', 'is', null).limit(1000), 'contrat seo mie') as any[];
  return new Map((lignes || []).map(l => [String(l.produit_id).toLowerCase(), String(l.opportunite_id)]));
}

/** Dernier instantané Merchant (un par jour). */
export async function chargerMerchant(boutique: string): Promise<{ jour: string | null; produits: ProduitMerchant[] }> {
  const jour = await dernierJour(boutique, 'merchant_products', 'snapshot_date');
  if (!jour) return { jour: null, produits: [] };
  const lignes = await toutLire<any>((de, a) => growthDb().from('merchant_products')
    .select('offer_id, title, price, availability, status_free_listings, status_shopping_ads, issues')
    .eq('boutique_id', boutique).eq('snapshot_date', jour).order('product_id').range(de, a), 'merchant');
  return {
    jour,
    produits: lignes.map(l => ({
      offer_id: String(l.offer_id), title: l.title ?? null, price: l.price === null || l.price === undefined ? null : Number(l.price),
      availability: l.availability ?? null, status_free_listings: l.status_free_listings, status_shopping_ads: l.status_shopping_ads,
      issues: Array.isArray(l.issues) ? l.issues : [],
    })),
  };
}

export async function chargerPerf(boutique: string, du: string, au: string): Promise<PerfOffre[]> {
  const lignes = await toutLire<any>((de, a) => growthDb().from('merchant_perf_daily')
    .select('offer_id, program, clicks, impressions')
    .eq('boutique_id', boutique).gte('date', du).lte('date', au)
    .order('date').order('offer_id').order('program').range(de, a), 'performances merchant');
  return lignes.map(l => ({ offer_id: String(l.offer_id), program: String(l.program), clicks: Number(l.clicks) || 0, impressions: Number(l.impressions) || 0 }));
}

/** Termes de marque (réglage commun à la MIE), sinon le nom de la boutique. */
export function termesMarque(reglages: Record<string, any>): string[] {
  const t = reglages['mie.termes_marque'];
  return Array.isArray(t) && t.length ? t.filter((x: unknown) => typeof x === 'string') : ['swedish cravings', 'swedishcravings'];
}
