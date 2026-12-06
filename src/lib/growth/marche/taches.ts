import { supabaseAdmin } from '@/lib/supabase';
import { growthDb, toutLire, verifier } from '../db';
import { jourParis } from '../cadence';
import { lireReglages } from '../config';
import { proposerOpportunite } from '../file';
import { sourceEnEchec, sourceReussie } from '../sources';
import type { ContexteTache, ResultatTache, Tache } from '../types';
import { detecter, reglagesMie } from './detecteurs';
import { estRequeteDeMarque } from './normaliser';
import { indexerCatalogue, resoudre } from './resolution';
import {
  ajouterJours, dimancheDeReference, pointsGsc, pointsProduits, pointsSuggestions,
  type LigneGsc, type LigneProduit, type LigneSuggestion,
} from './sources/internes';
import { SourceTrendsNonConfiguree, collecterTrendsApi, manquantsTrendsApi, termesSuivis } from './sources/trends-api';
import { jetonAcces } from '../connecteurs/google-auth';
import type { FetchLike } from '../connecteurs/google-api';
import type { Fenetre, PointSignal, ProduitCatalogue, Resolution } from './types';

/* ═══════════════════════════════════════════════════════════════
   TÂCHES DU MOTEUR MIE (G07)

   - mie.collecte  (quotidienne) : sources internes → points hebdomadaires.
     Premier passage d'une source : 70 semaines ; ensuite les 16
     dernières, relues et remplacées (suppression puis écriture), si bien
     qu'une correction en amont se retrouve ici. Aucun appel externe.
   - mie.detection (lundi) : rapprochement avec le catalogue, détecteurs,
     propositions dans growth.opportunities. Rien n'est exécuté : le
     moteur MIE reste au niveau 1 → 2 (il propose).
   ═══════════════════════════════════════════════════════════════ */

const LOT = 500;
const SEMAINES_HISTORIQUE = 70;
const SEMAINES_REPRISE = 16;

export const CHAMPS_PRODUITS = 'id, name_fr, name_sv, name_en, manufacturer, tags, is_active, stock, track_stock, price, cost_price, slug';

export async function chargerProduits(boutique: string): Promise<ProduitCatalogue[]> {
  return toutLire<ProduitCatalogue>((de, a) => supabaseAdmin.from('products').select(CHAMPS_PRODUITS)
    .eq('boutique_id', boutique).order('id').range(de, a), 'produits');
}

async function rpcPagine<T>(fonction: string, args: Record<string, unknown>): Promise<T[]> {
  return toutLire<T>((de, a) => (growthDb().rpc(fonction, args) as any).range(de, a), fonction);
}

/** Remplace les points d'une source sur [du, au] (suppression puis écriture). */
export async function remplacerPoints(boutique: string, source: string, du: string, au: string, points: PointSignal[], sujets?: string[]) {
  let suppression = growthDb().from('market_signal_points').delete()
    .eq('boutique_id', boutique).eq('source', source).gte('periode_debut', du).lte('periode_debut', au);
  if (sujets) suppression = suppression.in('sujet_cle', sujets);
  verifier(await suppression, 'points ' + source);
  const lignes = points.map(p => ({ boutique_id: boutique, ...p, collecte_le: new Date().toISOString() }));
  for (let i = 0; i < lignes.length; i += LOT) {
    verifier(await growthDb().from('market_signal_points').upsert(lignes.slice(i, i + LOT),
      { onConflict: 'boutique_id,source,sujet_cle,mesure,geo,granularite,periode_debut' }), 'points ' + source);
  }
  return lignes.length;
}

async function dejaCollectee(boutique: string, source: string): Promise<boolean> {
  const r = verifier(await growthDb().from('source_status').select('last_success_at')
    .eq('boutique_id', boutique).eq('source', source).limit(1), 'source') as any[];
  return !!r?.[0]?.last_success_at;
}

type Collecte = { source: string; lire: (du: string, au: string) => Promise<PointSignal[]>; couverture: string };

/* ─── Collecte ──────────────────────────────────────────────────── */

const collecte: Tache = async (ctx: ContexteTache): Promise<ResultatTache> => {
  const reglages = await lireReglages(ctx.boutique);
  const marque: string[] = Array.isArray(reglages['mie.termes_marque']) ? reglages['mie.termes_marque'] : [];
  const au = dimancheDeReference(jourParis(ctx.maintenant));
  const produits = new Map((await chargerProduits(ctx.boutique)).map(p => [p.id, p]));
  const fait = new Set<string>(Array.isArray((ctx.cursor as any)?.faites) ? (ctx.cursor as any).faites : []);

  const collectes: Collecte[] = [
    { source: 'gsc', couverture: 'Search Console, France, requêtes hors marque, par semaine',
      lire: async (du, a) => pointsGsc(await rpcPagine<LigneGsc>('mie_gsc_semaines', { p_boutique: ctx.boutique, p_du: du, p_au: a }), marque) },
    { source: 'suggestions_clients', couverture: 'nom du produit demandé seulement',
      lire: async (du, a) => pointsSuggestions(await rpcPagine<LigneSuggestion>('mie_suggestions_semaines', { p_boutique: ctx.boutique, p_du: du, p_au: a })) },
    { source: 'alertes_stock', couverture: 'inscriptions par produit, sans adresse',
      lire: async (du, a) => pointsProduits((await rpcPagine<any>('mie_alertes_semaines', { p_boutique: ctx.boutique, p_du: du, p_au: a }))
        .map((l): LigneProduit => ({ semaine: l.semaine, product_id: l.product_id, valeur: l.demandes })), produits, 'alertes_stock', 'demandes') },
    { source: 'paniers_agregats', couverture: 'ajouts au panier par produit, compteurs anonymes',
      lire: async (du, a) => pointsProduits((await rpcPagine<any>('mie_paniers_semaines', { p_boutique: ctx.boutique, p_du: du, p_au: a }))
        .map((l): LigneProduit => ({ semaine: l.semaine, product_id: l.product_id, valeur: l.ajouts })), produits, 'paniers_agregats', 'ajouts_panier') },
  ];

  const compteurs: Record<string, number> = {};
  const erreurs: string[] = [];
  for (const c of collectes) {
    if (fait.has(c.source)) continue;
    if (fait.size > 0 && Date.now() > ctx.echeance) {
      return { statut: 'partiel', message: `Collecte MIE : reprise à ${c.source}`, cursor: { faites: Array.from(fait) }, compteurs };
    }
    // gsc : la fraîcheur de la source est tenue par sources.gsc ; la MIE n'écrit que sa propre couverture.
    const statut = c.source === 'gsc' ? 'mie_gsc' : c.source;
    try {
      const semaines = (await dejaCollectee(ctx.boutique, statut)) ? SEMAINES_REPRISE : SEMAINES_HISTORIQUE;
      const du = ajouterJours(au, -(semaines * 7) + 1);
      const points = await c.lire(du, au);
      compteurs[c.source] = await remplacerPoints(ctx.boutique, c.source, du, au, points);
      await sourceReussie(ctx.boutique, statut, { mesure: c.couverture, du, au, points: points.length }, 8);
    } catch (e: any) {
      const message = String(e?.message || e);
      erreurs.push(`${c.source} : ${message}`);
      await sourceEnEchec(ctx.boutique, statut, message).catch(() => {});
    }
    fait.add(c.source);
  }
  if (erreurs.length === collectes.length) throw new Error('Collecte MIE impossible : ' + erreurs.join(' ; '));
  return erreurs.length
    ? { statut: 'partiel', message: erreurs.join(' ; '), compteurs }
    : { statut: 'ok', compteurs };
};

/* ─── Détection ─────────────────────────────────────────────────── */

export async function chargerFenetres(boutique: string, ref: string): Promise<Fenetre[]> {
  const lignes = await rpcPagine<any>('mie_fenetres', { p_boutique: boutique, p_ref: ref });
  const n = (v: unknown) => Number(v) || 0;
  const nn = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return lignes.map(l => ({
    source: l.source, sujet_cle: l.sujet_cle, mesure: l.mesure, geo: l.geo,
    sujet_brut: l.sujet_brut, intention: l.intention ?? null, reference_externe: l.reference_externe ?? null,
    s13: n(l.s13), m13: nn(l.m13), n13: n(l.n13),
    d4: n(l.d4), m_d4: nn(l.m_d4), n_d4: n(l.n_d4),
    p4: n(l.p4), m_p4: nn(l.m_p4), n_p4: n(l.n_p4),
    a4: n(l.a4), m_a4: nn(l.m_a4), n_a4: n(l.n_a4),
    semaines: n(l.semaines), premiere: l.premiere ? String(l.premiere).slice(0, 10) : null, derniere: l.derniere ? String(l.derniere).slice(0, 10) : null,
  }));
}

/**
 * Rapproche chaque sujet du catalogue. Un sujet tranché à la main
 * (resolu_par = manuel) n'est jamais réécrit par la règle.
 */
export async function resoudreSujets(
  boutique: string, cles: string[], produits: ProduitCatalogue[], termesMarque: string[], libelles: Map<string, string> = new Map(),
): Promise<Map<string, Resolution>> {
  const existants = await toutLire<any>((de, a) => growthDb().from('market_topics')
    .select('cle, type, product_id, catalog_match, resolu_par').eq('boutique_id', boutique).order('cle').range(de, a), 'sujets');
  const manuels = new Map(existants.filter(t => t.resolu_par === 'manuel').map(t => [t.cle, t]));
  const index = indexerCatalogue(produits);
  const noms = new Map(produits.map(p => [p.id, p.name_fr]));
  const out = new Map<string, Resolution>();
  const aEcrire: Record<string, unknown>[] = [];
  const maintenant = new Date().toISOString();
  for (const cle of cles) {
    const m = manuels.get(cle);
    if (m) {
      out.set(cle, { cle, type: m.type, catalog_match: m.catalog_match, product_id: m.product_id, produit_nom: m.product_id ? noms.get(m.product_id) ?? null : null, score: 1, resolu_par: 'manuel' });
      continue;
    }
    const r: Resolution = estRequeteDeMarque(cle, termesMarque)
      ? { cle, type: 'theme', catalog_match: 'exclu', product_id: null, produit_nom: null, score: 1, resolu_par: 'regle' }
      : resoudre(cle, index);
    out.set(cle, r);
    aEcrire.push({ boutique_id: boutique, cle, libelle: (libelles.get(cle) || cle).slice(0, 300), type: r.type, product_id: r.product_id, catalog_match: r.catalog_match, resolu_par: 'regle', verifie_le: maintenant, updated_at: maintenant });
  }
  for (let i = 0; i < aEcrire.length; i += LOT) {
    verifier(await growthDb().from('market_topics').upsert(aEcrire.slice(i, i + LOT), { onConflict: 'boutique_id,cle' }), 'sujets');
  }
  return out;
}

export async function lancerDetection(boutique: string, maintenant: Date) {
  const reglages = await lireReglages(boutique);
  const r = reglagesMie(reglages);
  const marque: string[] = Array.isArray(reglages['mie.termes_marque']) ? reglages['mie.termes_marque'] : [];
  const ref = dimancheDeReference(jourParis(maintenant));
  const [fenetres, produits] = await Promise.all([chargerFenetres(boutique, ref), chargerProduits(boutique)]);
  const cles = Array.from(new Set(fenetres.map(f => f.sujet_cle)));
  const libelles = new Map<string, string>();
  for (const f of fenetres) if (!libelles.has(f.sujet_cle) || f.source === 'gsc' || f.source === 'suggestions_clients') libelles.set(f.sujet_cle, f.sujet_brut);
  const resolutions = await resoudreSujets(boutique, cles, produits, marque, libelles);
  const opportunites = detecter({ fenetres, resolutions, produits, reglages: r, ref, verifieLe: maintenant.toISOString() });
  for (const o of opportunites) await proposerOpportunite(boutique, o, reglages);
  return { ref, series: fenetres.length, sujets: cles.length, opportunites: opportunites.length };
}

const detection: Tache = async (ctx: ContexteTache): Promise<ResultatTache> => {
  const r = await lancerDetection(ctx.boutique, ctx.maintenant);
  return { statut: 'ok', message: `Semaine close le ${r.ref}`, compteurs: { series: r.series, sujets: r.sujets, opportunites: r.opportunites } };
};

/* ─── Google Trends API (M4) : ignorée tant que l'accès n'est pas actif ── */

export function creerTacheTrendsApi(dep: { env?: Record<string, string | undefined>; fetch?: FetchLike; jeton?: (portees: string[]) => Promise<string> } = {}): Tache {
  return async (ctx: ContexteTache): Promise<ResultatTache> => {
    const env = dep.env ?? process.env;
    try {
      const manquants = manquantsTrendsApi(env);
      if (manquants.length) throw new SourceTrendsNonConfiguree('Non configurée : ' + manquants.join(', '));
      const reglages = await lireReglages(ctx.boutique);
      const termes = termesSuivis(reglages['mie.trends_termes']);
      const f: FetchLike = dep.fetch ?? ((url, init) => fetch(url, init));
      const portee = (env.TRENDS_API_SCOPE || '').trim();
      const token = await (dep.jeton ?? (p => jetonAcces(p, { fetch: f, env })))([portee]);
      const points = await collecterTrendsApi(env, { fetch: f, token }, termes);
      const n = await remplacerPoints(ctx.boutique, 'trends_api', '1900-01-01', '2999-12-31', points, termes.map(t => t.cle));
      await sourceReussie(ctx.boutique, 'trends_api', { mesure: 'Intérêt relatif 0–100, API officielle, France, hebdomadaire', termes: termes.length, points: n }, 14);
      return { statut: 'ok', compteurs: { termes: termes.length, points: n } };
    } catch (e: any) {
      const message = String(e?.message || e);
      if (e instanceof SourceTrendsNonConfiguree || e?.nonConfiguree === true) {
        await sourceEnEchec(ctx.boutique, 'trends_api', message, false);
        return { statut: 'ignoré', message };
      }
      await sourceEnEchec(ctx.boutique, 'trends_api', message, true).catch(() => {});
      throw e;
    }
  };
}

export const TACHES_MIE: Record<string, Tache> = {
  'mie.collecte': collecte,
  'mie.trends_api': creerTacheTrendsApi(),
  'mie.detection': detection,
};
