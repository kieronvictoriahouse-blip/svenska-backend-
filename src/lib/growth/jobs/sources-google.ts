import { growthDb, toutLire, verifier } from '../db';
import { sourceEnEchec, sourceReussie } from '../sources';
import { jourParis } from '../cadence';
import { identiteGoogleConfiguree, jetonAcces } from '../connecteurs/google-auth';
import {
  ErreurConfiguration, GOOGLE, SourceNonConfiguree, decaler, decouper, estJour, moisAvant, plusTard, plusTot,
  type AccesGoogle, type FetchLike,
} from '../connecteurs/google-api';
import { REQUETE_AUTRES, inspecterUrl, lireJours, listerSitemaps, urlsDesSitemaps } from '../connecteurs/gsc';
import { PAYS_CIBLE, listerProduits, performance, type ProduitMerchant } from '../connecteurs/merchant';
import { rapportQuotidien } from '../connecteurs/ga4';
import type { ContexteTache, ResultatTache, Tache } from '../types';

/* ═══════════════════════════════════════════════════════════════
   TÂCHES DES SOURCES GOOGLE (G01), en lecture seule

   - sources.gsc        (quotidienne) : performances Search Console.
   - sources.merchant   (quotidienne) : produits Merchant et performances.
   - sources.ga4        (quotidienne) : sessions GA4 par canal et page.
   - sources.gsc_index  (lundi)       : inspection des URL des sitemaps.

   Premier passage : historique (16 mois pour Search Console et GA4,
   90 jours pour Merchant), découpé en tranches. Ensuite : les 3
   derniers jours déjà relevés sont relus, puis les jours nouveaux.
   Chaque tranche relue remplace la précédente (suppression puis
   écriture), si bien qu'une ligne disparue chez Google disparaît ici.
   Passé ctx.echeance, la tâche rend la main avec un curseur et reprend
   au passage suivant.

   Variable absente : source marquée « non configurée », tâche
   « ignoré », aucune alerte (orc.fraicheur_sources ne surveille que
   les sources configurées). Erreur d'API : erreur notée sur la source,
   puis levée (l'orchestrateur journalise l'échec).

   Les clics des plateformes (gsc_daily, merchant_perf_daily) et les
   sessions GA4 (ga4_daily) restent dans des tables distinctes et ne
   s'additionnent jamais : la couverture de chaque source le rappelle.
   ═══════════════════════════════════════════════════════════════ */

/** Clés de conflit des écritures : identiques aux clés primaires de la migration 101. */
export const CONFLITS = {
  gsc_daily: 'boutique_id,date,page,query,country,device',
  gsc_page_index: 'boutique_id,url,checked_on',
  merchant_products: 'boutique_id,snapshot_date,product_id',
  merchant_perf_daily: 'boutique_id,date,offer_id,program',
  ga4_daily: 'boutique_id,date,channel_group,source,medium,campaign,landing_page',
} as const;
type TableFaits = keyof typeof CONFLITS;

export const REGLAGES_SOURCES = {
  /** Jours déjà relevés que l'on relit à chaque passage. */
  joursReprise: 3,
  trancheGscJours: 7,
  trancheMerchantJours: 30,
  trancheGa4Jours: 30,
  historiqueMerchantJours: 90,
  historiqueGa4Mois: 16,
  /** Inspections par jour : 20 % du quota de 2 000 par site. */
  inspectionsParJour: 400,
  /** Une URL inspectée n'est pas réinspectée avant ce délai. */
  reinspectionJours: 7,
  /** Lignes par écriture. */
  lot: 500,
};

const MESURE = {
  gsc: 'Clics et impressions Google Search, comptés par Google (plateforme). Ce ne sont pas des sessions : ne pas les additionner aux sessions GA4.',
  merchant: 'Clics et impressions Google Shopping, comptés par Google (plateforme). Ce ne sont pas des sessions : ne pas les additionner aux sessions GA4.',
  ga4: 'Sessions GA4. Seules les visites qui ont accepté la mesure d’audience sont comptées : ne pas les comparer aux clics Search Console ou Merchant.',
};

/* ─── Dépendances (remplacées par les tests) ────────────────────── */

type Env = Record<string, string | undefined>;
export type Dependances = {
  fetch: FetchLike;
  env: Env;
  jeton: (portees: string[]) => Promise<string>;
  attendre?: (ms: number) => Promise<void>;
};

const lire = (env: Env, nom: string) => (env[nom] || '').trim();
/** Identité Google : fédération sans clé (préférée) ou clé de compte de service. */
const IDENTITE = '@identite_google';

function siteGsc(env: Env): string {
  const v = lire(env, 'GSC_SITE_URL');
  if (v.startsWith('sc-domain:') && v.length > 'sc-domain:'.length) return v;
  // Propriété « préfixe d'URL » : Search Console exige la barre finale.
  if (/^https?:\/\/[^/\s]+/i.test(v)) return v.endsWith('/') ? v : v + '/';
  throw new ErreurConfiguration('GSC_SITE_URL attend « https://www.exemple.fr/ » ou « sc-domain:exemple.fr »');
}

function compteMerchant(env: Env): string {
  const v = lire(env, 'MERCHANT_ACCOUNT_ID').replace(/^accounts\//, '');
  if (!/^\d+$/.test(v)) throw new ErreurConfiguration('MERCHANT_ACCOUNT_ID attend l’identifiant numérique du compte Merchant Center');
  return v;
}

function proprieteGa4(env: Env): string {
  const v = lire(env, 'GA4_PROPERTY_ID').replace(/^properties\//, '');
  if (!/^\d+$/.test(v)) throw new ErreurConfiguration('GA4_PROPERTY_ID attend l’identifiant numérique de la propriété (pas l’ID de mesure G-…)');
  return v;
}

async function accesPour(d: Dependances, portee: string): Promise<AccesGoogle> {
  return { fetch: d.fetch, token: await d.jeton([portee]), attendre: d.attendre };
}

/* ─── Base : écritures par lots, bornes, plages ─────────────────── */

async function enregistrer(boutique: string, table: TableFaits, lignes: object[]): Promise<number> {
  const cles = CONFLITS[table].split(',');
  // Une même clé deux fois dans un lot ferait échouer l'upsert.
  const uniques = new Map<string, Record<string, unknown>>();
  for (const l of lignes) {
    const ligne: Record<string, unknown> = { boutique_id: boutique, ...(l as Record<string, unknown>) };
    uniques.set(JSON.stringify(cles.map(c => ligne[c])), ligne);
  }
  const tout = Array.from(uniques.values());
  for (let i = 0; i < tout.length; i += REGLAGES_SOURCES.lot) {
    verifier(await growthDb().from(table).upsert(tout.slice(i, i + REGLAGES_SOURCES.lot), { onConflict: CONFLITS[table] }), table);
  }
  return tout.length;
}

/** Remplace les lignes de [du, au] : appels Google d'abord, suppression ensuite. */
async function remplacerPeriode(boutique: string, table: TableFaits, colonne: string, du: string, au: string, lignes: object[]) {
  verifier(await growthDb().from(table).delete()
    .eq('boutique_id', boutique).gte(colonne, du).lte(colonne, au), table);
  return enregistrer(boutique, table, lignes);
}

async function dateExtreme(boutique: string, table: TableFaits, plusRecente: boolean): Promise<string | null> {
  const r = verifier(await growthDb().from(table).select('date')
    .eq('boutique_id', boutique).order('date', { ascending: !plusRecente }).limit(1), table) as any[];
  return r?.[0]?.date ?? null;
}

async function bornes(boutique: string, table: TableFaits) {
  return { du: await dateExtreme(boutique, table, false), au: await dateExtreme(boutique, table, true) };
}

/** Plage du passage : les derniers jours relevés sont relus, l'historique comblé au premier passage. */
async function plageIncrementale(boutique: string, table: TableFaits, au: string, plancher: string) {
  const dernier = await dateExtreme(boutique, table, true);
  const du = dernier ? decaler(dernier, -(REGLAGES_SOURCES.joursReprise - 1)) : plancher;
  return { du: plusTot(plusTard(du, plancher), au), au };
}

function lireCurseur(cursor: unknown, source: string): { du: string; au: string; [k: string]: unknown } | null {
  const c = cursor as any;
  if (!c || typeof c !== 'object' || c.source !== source) return null;
  if (!estJour(c.du) || !estJour(c.au) || c.du > c.au) return null;
  return c;
}

const partiel = (message: string, cursor: Record<string, unknown>, compteurs: Record<string, number>): ResultatTache =>
  ({ statut: 'partiel', message, cursor, compteurs });

/** Absence de configuration : « ignoré » sans alerte ; erreur : notée puis levée. */
async function avecSource(ctx: ContexteTache, source: string, requis: string[], env: Env, corps: () => Promise<ResultatTache>): Promise<ResultatTache> {
  try {
    const manquants = requis
      .filter(v => v === IDENTITE ? !identiteGoogleConfiguree(env) : !lire(env, v))
      .map(v => v === IDENTITE ? 'GCP_SERVICE_ACCOUNT_EMAIL (fédération) ou GOOGLE_SA_JSON' : v);
    if (manquants.length) throw new SourceNonConfiguree(manquants);
    return await corps();
  } catch (e: any) {
    const message = String(e?.message || e);
    if (e instanceof SourceNonConfiguree || e?.nonConfiguree === true) {
      await sourceEnEchec(ctx.boutique, source, message, false);
      return { statut: 'ignoré', message };
    }
    await sourceEnEchec(ctx.boutique, source, message, true).catch(() => {});
    throw e;
  }
}

/* ─── Search Console : performances ─────────────────────────────── */

async function tacheGsc(ctx: ContexteTache, d: Dependances): Promise<ResultatTache> {
  return avecSource(ctx, 'gsc', [IDENTITE,'GSC_SITE_URL'], d.env, async () => {
    const site = siteGsc(d.env);
    const acces = await accesPour(d, GOOGLE.portees.gsc);
    // Données définitives : J−2 au plus tôt.
    const au = decaler(jourParis(ctx.maintenant), -2);
    const plancher = moisAvant(au, GOOGLE.gsc.historiqueMois);
    const p = lireCurseur(ctx.cursor, 'gsc') ?? await plageIncrementale(ctx.boutique, 'gsc_daily', au, plancher);
    const tranches = decouper(p.du, p.au, REGLAGES_SOURCES.trancheGscJours);
    const compteurs = { lignes: 0, autres: 0, tranches: 0 };

    for (let i = 0; i < tranches.length; i++) {
      const t = tranches[i];
      if (i > 0 && Date.now() > ctx.echeance) {
        return partiel(`Search Console : reprise au ${t.du}`, { source: 'gsc', du: t.du, au: p.au }, compteurs);
      }
      const lignes = await lireJours(acces, site, t.du, t.au);
      compteurs.autres += lignes.filter(l => l.query === REQUETE_AUTRES).length;
      compteurs.lignes += await remplacerPeriode(ctx.boutique, 'gsc_daily', 'date', t.du, t.au, lignes);
      compteurs.tranches += 1;
    }

    const b = await bornes(ctx.boutique, 'gsc_daily');
    await sourceReussie(ctx.boutique, 'gsc', {
      mesure: MESURE.gsc,
      du: b.du, au: b.au,
      passage: { du: p.du, au: p.au, lignes: compteurs.lignes },
      requetes_anonymisees: `regroupées sous la requête « ${REQUETE_AUTRES} »`,
      donnees: 'définitives seulement (J−2 au plus tôt), jours au fuseau de Search Console (Pacifique)',
    });
    return { statut: 'ok', compteurs };
  });
}

/* ─── Search Console : inspection des URL des sitemaps ──────────── */

async function tacheGscIndex(ctx: ContexteTache, d: Dependances): Promise<ResultatTache> {
  return avecSource(ctx, 'gsc', [IDENTITE,'GSC_SITE_URL'], d.env, async () => {
    const site = siteGsc(d.env);
    const acces = await accesPour(d, GOOGLE.portees.gsc);
    const aujourdHui = jourParis(ctx.maintenant);

    const sitemaps = await listerSitemaps(acces, site);
    const secours = lire(d.env, 'GSC_SITEMAP_URL');
    if (!sitemaps.length && secours) sitemaps.push(secours);
    const urls = await urlsDesSitemaps(acces, site, sitemaps);

    // URL déjà inspectées récemment, et inspections déjà faites aujourd'hui (plafond quotidien).
    const recentes = await toutLire<{ url: string; checked_on: string }>((de, a) => growthDb().from('gsc_page_index')
      .select('url, checked_on').eq('boutique_id', ctx.boutique)
      .gte('checked_on', decaler(aujourdHui, -(REGLAGES_SOURCES.reinspectionJours - 1)))
      .order('url').order('checked_on').range(de, a), 'gsc_page_index');
    const vues = new Set(recentes.map(r => r.url));
    const faitesAujourdhui = recentes.filter(r => r.checked_on === aujourdHui).length;
    const aFaire = urls.filter(u => !vues.has(u));
    const lot = aFaire.slice(0, Math.max(0, REGLAGES_SOURCES.inspectionsParJour - faitesAujourdhui));

    const compteurs = { urls: urls.length, sitemaps: sitemaps.length, inspectees: 0, deja_vues: urls.length - aFaire.length };
    const enAttente: object[] = [];
    const vider = async () => { if (enAttente.length) await enregistrer(ctx.boutique, 'gsc_page_index', enAttente.splice(0)); };

    for (let i = 0; i < lot.length; i++) {
      const url = lot[i];
      if (i > 0 && Date.now() > ctx.echeance) break;
      const r = await inspecterUrl(acces, site, url);
      enAttente.push({ ...r, checked_on: aujourdHui, checked_at: new Date().toISOString() });
      compteurs.inspectees += 1;
      if (enAttente.length >= 50) await vider();
    }
    await vider();

    const restantes = aFaire.length - compteurs.inspectees;
    if (restantes > 0) {
      return partiel(`Inspection : ${restantes} URL au prochain passage`, { source: 'gsc_index', du: aujourdHui, au: aujourdHui }, compteurs);
    }
    return { statut: 'ok', compteurs };
  });
}

/* ─── Merchant : produits et performances ───────────────────────── */

function resumeProduits(produits: ProduitMerchant[]) {
  const compter = (cle: 'status_free_listings' | 'status_shopping_ads') => {
    const out: Record<string, number> = { approved: 0, pending: 0, disapproved: 0, absent: 0 };
    for (const p of produits) out[p[cle]] = (out[p[cle]] || 0) + 1;
    return out;
  };
  return {
    total: produits.length,
    fiches_gratuites: compter('status_free_listings'),
    annonces: compter('status_shopping_ads'),
    avec_problemes: produits.filter(p => p.issues.length > 0).length,
  };
}

async function tacheMerchant(ctx: ContexteTache, d: Dependances): Promise<ResultatTache> {
  return avecSource(ctx, 'merchant', [IDENTITE,'MERCHANT_ACCOUNT_ID'], d.env, async () => {
    const compte = compteMerchant(d.env);
    const acces = await accesPour(d, GOOGLE.portees.merchant);
    const aujourdHui = jourParis(ctx.maintenant);
    const reprise = lireCurseur(ctx.cursor, 'merchant');
    const compteurs = { produits: 0, lignes_perf: 0, tranches: 0 };

    // 1. Instantané du jour des produits (une fois par jour, pas à la reprise).
    let resume = (reprise?.produits as ReturnType<typeof resumeProduits> | undefined) ?? null;
    if (!reprise) {
      const produits = await listerProduits(acces, compte, PAYS_CIBLE);
      const lu = new Date().toISOString();
      compteurs.produits = await remplacerPeriode(ctx.boutique, 'merchant_products', 'snapshot_date', aujourdHui, aujourdHui,
        produits.map(p => ({ ...p, snapshot_date: aujourdHui, fetched_at: lu })));
      resume = resumeProduits(produits);
    }

    // 2. Performances, par tranches de 30 jours.
    const au = decaler(aujourdHui, -1);
    const plancher = decaler(au, -(REGLAGES_SOURCES.historiqueMerchantJours - 1));
    const p = reprise ?? await plageIncrementale(ctx.boutique, 'merchant_perf_daily', au, plancher);
    const tranches = decouper(p.du, p.au, REGLAGES_SOURCES.trancheMerchantJours);
    for (let i = 0; i < tranches.length; i++) {
      const t = tranches[i];
      if ((i > 0 || !reprise) && Date.now() > ctx.echeance) {
        return partiel(`Merchant : performances à reprendre au ${t.du}`, { source: 'merchant', du: t.du, au: p.au, produits: resume }, compteurs);
      }
      const lignes = await performance(acces, compte, t.du, t.au);
      compteurs.lignes_perf += await remplacerPeriode(ctx.boutique, 'merchant_perf_daily', 'date', t.du, t.au, lignes);
      compteurs.tranches += 1;
    }

    const b = await bornes(ctx.boutique, 'merchant_perf_daily');
    await sourceReussie(ctx.boutique, 'merchant', {
      mesure: MESURE.merchant,
      pays: PAYS_CIBLE,
      produits: resume,
      performances: { du: b.du, au: b.au },
      programmes: 'free = fiches gratuites (ORGANIC), ads = annonces (ADS)',
    });
    return { statut: 'ok', compteurs };
  });
}

/* ─── GA4 : sessions ────────────────────────────────────────────── */

async function tacheGa4(ctx: ContexteTache, d: Dependances): Promise<ResultatTache> {
  return avecSource(ctx, 'ga4', [IDENTITE,'GA4_PROPERTY_ID'], d.env, async () => {
    const propriete = proprieteGa4(d.env);
    const acces = await accesPour(d, GOOGLE.portees.ga4);
    const au = decaler(jourParis(ctx.maintenant), -1);
    const plancher = moisAvant(au, REGLAGES_SOURCES.historiqueGa4Mois);
    const p = lireCurseur(ctx.cursor, 'ga4') ?? await plageIncrementale(ctx.boutique, 'ga4_daily', au, plancher);
    const tranches = decouper(p.du, p.au, REGLAGES_SOURCES.trancheGa4Jours);
    const compteurs = { lignes: 0, tranches: 0 };
    let perteAutres = false;
    let seuils = false;
    let quota: number | null = null;

    for (let i = 0; i < tranches.length; i++) {
      const t = tranches[i];
      if (i > 0 && Date.now() > ctx.echeance) {
        return partiel(`GA4 : reprise au ${t.du}`, { source: 'ga4', du: t.du, au: p.au }, compteurs);
      }
      const r = await rapportQuotidien(acces, propriete, t.du, t.au);
      perteAutres ||= r.perteAutres;
      seuils ||= r.seuils;
      quota = r.quotaJourRestant ?? quota;
      compteurs.lignes += await remplacerPeriode(ctx.boutique, 'ga4_daily', 'date', t.du, t.au, r.lignes);
      compteurs.tranches += 1;
    }

    const b = await bornes(ctx.boutique, 'ga4_daily');
    await sourceReussie(ctx.boutique, 'ga4', {
      mesure: MESURE.ga4,
      consentement: 'visites consenties uniquement',
      du: b.du, au: b.au,
      passage: { du: p.du, au: p.au, lignes: compteurs.lignes },
      regroupement_other: perteAutres,
      seuils_confidentialite: seuils,
      jetons_restants_jour: quota,
    });
    return { statut: 'ok', compteurs };
  });
}

/* ─── Registre ──────────────────────────────────────────────────── */

export function creerTachesSources(sur: Partial<Dependances> = {}): Record<string, Tache> {
  const f: FetchLike = sur.fetch ?? ((url, init) => fetch(url, init));
  const env = sur.env ?? process.env;
  const d: Dependances = {
    fetch: f,
    env,
    jeton: sur.jeton ?? (portees => jetonAcces(portees, { fetch: f, env })),
    attendre: sur.attendre,
  };
  return {
    'sources.gsc': ctx => tacheGsc(ctx, d),
    'sources.merchant': ctx => tacheMerchant(ctx, d),
    'sources.ga4': ctx => tacheGa4(ctx, d),
    'sources.gsc_index': ctx => tacheGscIndex(ctx, d),
  };
}

export const TACHES_SOURCES: Record<string, Tache> = creerTachesSources();
