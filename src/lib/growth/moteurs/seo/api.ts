import { jourParis } from '../../cadence';
import { growthDb, toutLire, verifier } from '../../db';
import { problemeIndex, urlPage, type Inspection } from './detecteurs';
import { ajouterJours, chargerGa4, chargerInspections, chargerMerchant, dernierJour } from './donnees';

/* Données de l'écran Croissance → Acquisition. Lecture seule.
   Trois familles de chiffres qui ne s'additionnent JAMAIS :
   - clics et impressions Google Search (Search Console, comptés par Google) ;
   - clics et impressions Google Shopping (Merchant Center, comptés par Google) ;
   - sessions GA4 (visites consenties seulement). */

const FENETRE = 28;

type Totaux = { clics: number; impressions: number; position: number | null };

function totaux(lignes: Array<{ clicks: number; impressions: number; position?: number | null }>): Totaux {
  let clics = 0; let impressions = 0; let pos = 0; let impPos = 0;
  for (const l of lignes) {
    const i = Number(l.impressions) || 0;
    clics += Number(l.clicks) || 0;
    impressions += i;
    if (l.position !== null && l.position !== undefined && Number.isFinite(Number(l.position))) { pos += Number(l.position) * i; impPos += i; }
  }
  return { clics, impressions, position: impPos ? Math.round((pos / impPos) * 10) / 10 : null };
}

/** Couverture de l'index : dernière inspection de chaque URL, par problème. */
export function couvertureIndex(inspections: Inspection[]) {
  const dernieres = new Map<string, Inspection>();
  for (const i of inspections) {
    const u = urlPage(i.url);
    const d = dernieres.get(u);
    if (!d || i.checked_on > d.checked_on) dernieres.set(u, i);
  }
  const parProbleme: Record<string, number> = {};
  let indexees = 0;
  dernieres.forEach(i => {
    const p = problemeIndex(i);
    if (!p) indexees += 1;
    else parProbleme[p] = (parProbleme[p] || 0) + 1;
  });
  return { urls: dernieres.size, indexees, par_probleme: parProbleme };
}

/** État Merchant du jour : statuts et motifs (offres distinctes par motif). */
export function resumeMerchant(produits: Array<{ offer_id: string; status_free_listings: string; issues: any[] }>) {
  const statuts: Record<string, number> = {};
  const motifs = new Map<string, Set<string>>();
  for (const p of produits) {
    statuts[p.status_free_listings] = (statuts[p.status_free_listings] || 0) + 1;
    for (const i of p.issues || []) {
      if (!i?.code || !['FREE_LISTINGS', 'SHOPPING_ADS'].includes(String(i.reportingContext))) continue;
      const cle = `${i.code}${i.attribute ? ` (${i.attribute})` : ''}${String(i.severity).toUpperCase() === 'DISAPPROVED' ? ' · refus' : ''}`;
      const s = motifs.get(cle) || new Set<string>();
      s.add(p.offer_id);
      motifs.set(cle, s);
    }
  }
  return {
    produits: produits.length, statuts,
    motifs: Array.from(motifs.entries()).map(([motif, s]) => ({ motif, produits: s.size })).sort((a, b) => b.produits - a.produits).slice(0, 12),
  };
}

export async function donneesEcranAcquisition(boutique: string) {
  const jour = jourParis(new Date());
  const [auGsc, auPerf] = await Promise.all([dernierJour(boutique, 'gsc_daily', 'date'), dernierJour(boutique, 'merchant_perf_daily', 'date')]);

  const gscFenetre = async (au: string | null) => {
    if (!au) return { periode: null, actuel: totaux([]), precedent: totaux([]), pages: [] as any[] };
    const du = ajouterJours(au, -(FENETRE - 1));
    const duAvant = ajouterJours(du, -FENETRE);
    const lignes = await toutLire<any>((de, a) => growthDb().from('gsc_daily')
      .select('date, page, clicks, impressions, position').eq('boutique_id', boutique).gte('date', duAvant).lte('date', au)
      .order('date').order('page').order('query').order('country').order('device').range(de, a), 'search console');
    const actuelles = lignes.filter(l => String(l.date) >= du);
    const pages = new Map<string, any[]>();
    for (const l of actuelles) {
      const p = urlPage(l.page);
      pages.set(p, [...(pages.get(p) || []), l]);
    }
    return {
      periode: { du, au, precedent: { du: duAvant, au: ajouterJours(du, -1) } },
      actuel: totaux(actuelles),
      precedent: totaux(lignes.filter(l => String(l.date) < du)),
      pages: Array.from(pages.entries()).map(([page, l]) => ({ page, ...totaux(l) }))
        .sort((a, b) => b.clics - a.clics || b.impressions - a.impressions).slice(0, 15),
    };
  };

  const shoppingFenetre = async (au: string | null) => {
    if (!au) return { periode: null, gratuit: { clics: 0, impressions: 0 } };
    const du = ajouterJours(au, -(FENETRE - 1));
    const lignes = await toutLire<any>((de, a) => growthDb().from('merchant_perf_daily')
      .select('program, clicks, impressions').eq('boutique_id', boutique).gte('date', du).lte('date', au)
      .order('date').order('offer_id').order('program').range(de, a), 'performances merchant');
    const gratuit = totaux(lignes.filter(l => l.program === 'free'));
    return { periode: { du, au }, gratuit: { clics: gratuit.clics, impressions: gratuit.impressions } };
  };

  const [gsc, shopping, ga4, inspections, merchant, opportunites, mie, sources, taches] = await Promise.all([
    gscFenetre(auGsc),
    shoppingFenetre(auPerf),
    chargerGa4(boutique, ajouterJours(jour, -FENETRE), ajouterJours(jour, -1)),
    chargerInspections(boutique, ajouterJours(jour, -35)),
    chargerMerchant(boutique),
    growthDb().from('opportunities')
      .select('id, engine, type, subject_type, subject_ref, title, signals, value_90d_eur, confidence, priority_score, status, detected_at, updated_at, expires_at')
      .eq('boutique_id', boutique).in('engine', ['SEO', 'SHP']).in('status', ['new', 'queued'])
      .order('priority_score', { ascending: false }).limit(100),
    growthDb().from('v_opportunites_seo_v1')
      .select('opportunite_id, type, sujet, produit_id, page_cible, score, detecte_le')
      .eq('boutique_id', boutique).order('score', { ascending: false }).limit(30),
    growthDb().from('source_status')
      .select('source, configured, last_success_at, last_error, last_error_at, freshness_days')
      .eq('boutique_id', boutique).in('source', ['gsc', 'merchant', 'ga4']),
    growthDb().from('jobs')
      .select('code, cadence, enabled, last_run_at, last_status, last_message')
      .eq('boutique_id', boutique).in('code', ['seo.detecteurs', 'shp.diagnostics', 'sources.gsc', 'sources.merchant', 'sources.ga4', 'sources.gsc_index']),
  ]);

  const canaux = new Map<string, { sessions: number; ca: number }>();
  for (const l of ga4) {
    const c = canaux.get(l.channel_group || '(non défini)') || { sessions: 0, ca: 0 };
    c.sessions += l.sessions; c.ca += l.purchase_revenue;
    canaux.set(l.channel_group || '(non défini)', c);
  }

  return {
    jour,
    recherche: gsc,
    shopping,
    ga4: {
      periode: { du: ajouterJours(jour, -FENETRE), au: ajouterJours(jour, -1) },
      consentement: 'visites ayant accepté la mesure d’audience seulement',
      canaux: Array.from(canaux.entries()).map(([canal, c]) => ({ canal, sessions: c.sessions, ca_eur: Math.round(c.ca * 100) / 100 }))
        .sort((a, b) => b.sessions - a.sessions),
    },
    index: couvertureIndex(inspections),
    merchant: { jour: merchant.jour, ...resumeMerchant(merchant.produits) },
    opportunites: verifier(opportunites, 'opportunités') || [],
    mie_seo: verifier(mie, 'contrat SEO de la MIE') || [],
    sources: verifier(sources, 'sources') || [],
    taches: verifier(taches, 'tâches') || [],
  };
}
