import { supabaseAdmin } from '@/lib/supabase';
import { configBoutique } from '@/lib/boutique';
import { resolveShipping } from '@/lib/shipping';
import { effectiveUnitPrice, resolveDiscount } from '@/lib/product-price';
import { CHAMPS_QUANTITES, quantitePrixUnitaire, type QuantitesProduit } from '@/lib/quantites';
import { growthDb, toutLire, verifier } from '../../db';
import { jourParis, joursemaineParis } from '../../cadence';
import { lireReglages } from '../../config';
import { proposerOpportunite } from '../../file';
import { sourceEnEchec, sourceReussie } from '../../sources';
import type { ContexteTache, ResultatTache, Tache } from '../../types';
import { GOOGLE, type AccesGoogle, type FetchLike } from '../../connecteurs/google-api';
import { identiteGoogleConfiguree, jetonAcces } from '../../connecteurs/google-auth';
import { cleValide, normaliserSujet } from '../normaliser';
import { CHAMPS_PRODUITS, resoudreSujets } from '../taches';
import type { ProduitCatalogue } from '../types';
import { lireDomainesConcurrents, lireReferencesPrix, type ReferencePrix } from './merchant';
import {
  alertesEvenements, positionner, reglagesVeille,
  type EconomieProduit, type EvenementVeille, type LivraisonConnue, type ProduitVeille, type ReferenceGoogle, type ReleveVeille,
} from './positionnement';
import { construireRapport, type PositionNommee } from './rapport';
import { AGENT_DEFAUT, collecterSites, type Cible, type FetchSite } from './sites';

/* ═══════════════════════════════════════════════════════════════
   TÂCHES DE LA VEILLE CONCURRENTIELLE (MIE, plage 340–399)

   mie.veille (390, quotidienne), en trois étapes reprenables :
   1. merchant  : prix de référence Google Shopping (API Merchant du compte
      de la boutique) et, le lundi, domaines concurrents vus sur Google
      Shopping → candidats proposés au titulaire ;
   2. sites     : pages produit enregistrées des concurrents AUTORISÉS en
      base (validé + conditions « auto_possible » + autorisation datée) ;
   3. positions : positionnement de chaque produit relevé, propositions
      (prix R2, rupture → Supply, arguments → Growth), alertes promotion.
   mie.veille_rapport (396, lundi) : rapport de la semaine écoulée.

   Aucune écriture sur public.products : nos prix ne bougent jamais ici.
   ═══════════════════════════════════════════════════════════════ */

const LOT = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CONSERVATION_POSITIONS_J = 400;
const ETAPES = ['merchant', 'sites', 'positions'] as const;
type Etape = typeof ETAPES[number];

export type DependancesVeille = {
  env?: Record<string, string | undefined>;
  fetchSite?: FetchSite;
  fetchGoogle?: FetchLike;
  jeton?: (portees: string[]) => Promise<string>;
  horloge?: () => number;
  attendre?: (ms: number) => Promise<void>;
};

export type ConcurrentLu = {
  code: string; nom: string; role: ReleveVeille['role']; domaine: string | null; valide: boolean; actif: boolean;
  collecte_auto_statut: string; cgu_verdict: string; auto_autorise_par: string | null; auto_autorise_le: string | null; delai_entre_pages_s: number;
};

/** Collecte automatique permise : mêmes conditions que la contrainte competitors_auto_autorisee, revérifiées ici. */
export const autoriseAuto = (c: ConcurrentLu) => c.valide && c.actif && c.collecte_auto_statut === 'autorisee'
  && c.cgu_verdict === 'auto_possible' && !!c.auto_autorise_par && !!c.auto_autorise_le;

const ajouter = (jour: string, n: number) => new Date(Date.parse(jour + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
const num = (v: unknown): number | null => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const message = (e: any) => String(e?.message || e).slice(0, 300);

async function chargerConcurrents(boutique: string): Promise<ConcurrentLu[]> {
  return toutLire<ConcurrentLu>((de, a) => growthDb().from('competitors')
    .select('code, nom, role, domaine, valide, actif, collecte_auto_statut, cgu_verdict, auto_autorise_par, auto_autorise_le, delai_entre_pages_s')
    .eq('boutique_id', boutique).order('code').range(de, a), 'concurrents');
}

type ProduitLu = ProduitCatalogue & Partial<QuantitesProduit> & { discount_type: any; discount_value: any; discount_start: any; discount_end: any; categories: any };

async function chargerProduitsVeille(boutique: string): Promise<ProduitLu[]> {
  return toutLire<ProduitLu>((de, a) => supabaseAdmin.from('products')
    .select(`${CHAMPS_PRODUITS}, ${CHAMPS_QUANTITES}, discount_type, discount_value, discount_start, discount_end, categories(discount_type, discount_value, discount_start, discount_end)`)
    .eq('boutique_id', boutique).order('id').range(de, a), 'produits');
}

export function produitVeille(p: ProduitLu, jour: string): ProduitVeille {
  const base = Number(p.price) || 0;
  const categorie = Array.isArray(p.categories) ? p.categories[0] : p.categories;
  const cout = num(p.cost_price);
  return {
    id: p.id, nom: p.name_fr || p.name_en || p.name_sv || p.id, prix_base: base,
    prix: effectiveUnitPrice(base, resolveDiscount(p, categorie, jour), jour),
    cout: cout !== null && cout > 0 ? cout : null,
    // Quantité calculée par la base (même méthode que la fiche, Merchant et Supply) : aucun texte relu ici.
    quantite: (q => (q ? { ...q, unites: 1 } : null))(quantitePrixUnitaire(p)),
    en_stock: p.is_active !== false && (p.track_stock === false || (Number(p.stock) || 0) > 0),
  };
}

async function ecrireObservations(lignes: Record<string, unknown>[]) {
  for (let i = 0; i < lignes.length; i += LOT) {
    verifier(await growthDb().from('competitor_observations').upsert(lignes.slice(i, i + LOT),
      { onConflict: 'boutique_id,competitor_code,observe_le,type,sujet_cle_k' }), 'observations veille');
  }
}

/* ─── 1. Google Shopping (Merchant) ─────────────────────────────── */

type ResultatEtape = { statut: 'ok' | 'ignoré' | 'erreur' | 'partiel'; message?: string; compteurs: Record<string, number> };

async function etapeMerchant(ctx: ContexteTache, d: DependancesVeille, concurrents: ConcurrentLu[], produits: Map<string, ProduitVeille>,
  reglages: Record<string, any>, jour: string, google: Map<string, ReferenceGoogle>): Promise<ResultatEtape> {
  const b = ctx.boutique;
  const env = d.env ?? process.env;
  const fiche = concurrents.find(c => c.code === 'google_shopping');
  if (!fiche || !autoriseAuto(fiche)) {
    await sourceEnEchec(b, 'merchant_concurrence', 'Google Shopping non validé ou lecture automatique non autorisée par le titulaire', false);
    return { statut: 'ignoré', message: 'Google Shopping : non autorisé', compteurs: {} };
  }
  const compte = String(env.MERCHANT_ACCOUNT_ID || '').trim().replace(/^accounts\//, '');
  if (!identiteGoogleConfiguree(env) || !/^\d+$/.test(compte)) {
    await sourceEnEchec(b, 'merchant_concurrence', 'Accès Google non configuré (identité Google, MERCHANT_ACCOUNT_ID)', false);
    return { statut: 'ignoré', message: 'Google Shopping : accès non configuré', compteurs: {} };
  }
  try {
    const f: FetchLike = d.fetchGoogle ?? ((url, init) => fetch(url, init));
    const token = await (d.jeton ?? (p => jetonAcces(p, { fetch: f, env })))([GOOGLE.portees.merchant]);
    const acces: AccesGoogle = { fetch: f, token };
    const refs: ReferencePrix[] = await lireReferencesPrix(acces, compte);
    const vus = new Set<string>();
    const lignes: Record<string, unknown>[] = [];
    const maintenant = new Date().toISOString();
    for (const r of refs) {
      const p = produits.get(r.product_id);
      if (!p) continue;
      google.set(r.product_id, { reference: r.reference, suggere: r.suggere, effets: r.effets });
      const cle = normaliserSujet(p.nom).cle;
      if (r.reference === null || !cleValide(cle) || vus.has(cle)) continue;
      vus.add(cle);
      lignes.push({
        boutique_id: b, competitor_code: 'google_shopping', observe_le: jour, type: 'produit', sujet_cle: cle,
        libelle: `Prix de référence Google Shopping : ${p.nom}`.slice(0, 300), gtin: null, prix_eur: r.reference, prix_barre_eur: null,
        disponible: null, nouveaute: false, url: null, origine: 'merchant', product_id: r.product_id, collecte_le: maintenant,
      });
    }
    await ecrireObservations(lignes);
    let domaines = 0;
    let nouveaux = 0;
    // Découverte : une fois par semaine (lundi), sur les 28 derniers jours.
    if (joursemaineParis(ctx.maintenant) === 1) {
      const categories = (Array.isArray(reglages['mie.veille_categories_google']) ? reglages['mie.veille_categories_google'] : [422])
        .map(Number).filter((n: number) => Number.isInteger(n) && n > 0).slice(0, 5);
      const vusGoogle = await lireDomainesConcurrents(acces, compte, ajouter(jour, -28), ajouter(jour, -1), categories);
      domaines = vusGoogle.length;
      nouveaux = await proposerCandidats(b, concurrents, vusGoogle.map(v => ({ domaine: v.domaine, indicateurs: v })), 'merchant_visibilite', jour);
    }
    await sourceReussie(b, 'merchant_concurrence', {
      mesure: 'Prix de référence des offres comparables (Google Shopping, France), rapports du compte Merchant',
      references: lignes.length, produits_lus: refs.length, domaines_vus: domaines,
    }, 7);
    return { statut: 'ok', compteurs: { references_google: lignes.length, domaines_google: domaines, candidats_nouveaux: nouveaux } };
  } catch (e: any) {
    await sourceEnEchec(b, 'merchant_concurrence', message(e), true).catch(() => {});
    return { statut: 'erreur', message: 'Google Shopping : ' + message(e), compteurs: {} };
  }
}

/** Domaines vus ailleurs que dans la liste : proposés au titulaire, jamais ajoutés seuls. */
export async function proposerCandidats(boutique: string, concurrents: ConcurrentLu[], vus: { domaine: string; indicateurs: unknown }[], source: string, jour: string) {
  const connus = new Set(concurrents.map(c => c.domaine).filter(Boolean) as string[]);
  const utiles = vus.filter(v => !connus.has(v.domaine) && !Array.from(connus).some(c => v.domaine.endsWith('.' + c)));
  if (!utiles.length) return 0;
  const existants = verifier(await growthDb().from('competitor_candidates')
    .select('domaine, source, premiere_vue, vues, statut, decide_par, decide_le')
    .eq('boutique_id', boutique).in('domaine', utiles.map(v => v.domaine)), 'candidats') as any[] || [];
  const parDomaine = new Map(existants.map(x => [x.domaine, x]));
  const lignes = utiles.map(v => {
    const x = parDomaine.get(v.domaine);
    return {
      boutique_id: boutique, domaine: v.domaine, source: x?.source ?? source, premiere_vue: x?.premiere_vue ?? jour, derniere_vue: jour,
      vues: (Number(x?.vues) || 0) + 1, indicateurs: (v.indicateurs && typeof v.indicateurs === 'object' ? v.indicateurs : {}) as Record<string, unknown>,
      statut: x?.statut ?? 'nouveau', decide_par: x?.decide_par ?? null, decide_le: x?.decide_le ?? null,
    };
  });
  verifier(await growthDb().from('competitor_candidates').upsert(lignes, { onConflict: 'boutique_id,domaine' }), 'candidats');
  return lignes.filter(l => !parDomaine.has(l.domaine)).length;
}

/* ─── 2. Pages produit des concurrents autorisés ───────────────── */

async function etapeSites(ctx: ContexteTache, d: DependancesVeille, concurrents: ConcurrentLu[], reglages: Record<string, any>, jour: string): Promise<ResultatEtape> {
  const b = ctx.boutique;
  const env = d.env ?? process.env;
  const horloge = d.horloge ?? Date.now;
  const autorises = concurrents.filter(c => autoriseAuto(c) && c.domaine && c.code !== 'google_shopping');
  if (!autorises.length) {
    await sourceEnEchec(b, 'veille_sites', 'Aucun concurrent autorisé en collecte automatique : relevés manuels ou CSV seulement', false);
    return { statut: 'ignoré', message: 'Sites : aucun concurrent autorisé', compteurs: {} };
  }
  const cibles = await toutLire<any>((de, a) => growthDb().from('competitor_cibles')
    .select('id, competitor_code, url, product_id, sujet_cle, derniere_collecte_le')
    .eq('boutique_id', b).eq('actif', true).in('competitor_code', autorises.map(c => c.code))
    .order('derniere_collecte_le', { ascending: true, nullsFirst: true }).order('id').range(de, a), 'cibles');
  const luAujourdhui = (x: any) => !!x.derniere_collecte_le && jourParis(new Date(x.derniere_collecte_le)) === jour;
  const deja = cibles.filter(luAujourdhui).length;
  const aLire: Cible[] = cibles.filter(x => !luAujourdhui(x))
    .map(x => ({ id: Number(x.id), competitor_code: x.competitor_code, url: x.url, product_id: x.product_id ?? null, sujet_cle: x.sujet_cle ?? null }));
  if (!aLire.length) return { statut: 'ok', message: cibles.length ? 'Sites : pages déjà lues aujourd’hui' : 'Sites : aucune page suivie', compteurs: { pages_deja_lues: deja } };
  const pagesMax = Math.max(0, Math.min(500, Number(reglages['mie.veille_pages_max_jour']) || 30) - deja);
  const budgetMs = 1000 * Math.min(240, Math.max(10, Number(reglages['mie.veille_budget_s']) || 60));
  const debut = horloge();
  const finAvant = Math.min(ctx.echeance, debut + budgetMs);
  const taux = Number(reglages['mie.taux_sek_eur']);
  const r = await collecterSites(
    {
      fetch: d.fetchSite ?? ((url, init) => fetch(url, { ...init, cache: 'no-store' } as RequestInit) as any),
      maintenant: horloge, attendre: d.attendre ?? (ms => new Promise(ok => setTimeout(ok, ms))),
      agent: (env.MIE_VEILLE_USER_AGENT || '').trim().slice(0, 120) || AGENT_DEFAUT,
    },
    autorises.map(c => ({ code: c.code, domaine: c.domaine!, delai_entre_pages_s: Number(c.delai_entre_pages_s) || 10 })),
    aLire, { jour, finAvant, pagesMax, tauxSek: Number.isFinite(taux) && taux > 0 && taux < 1 ? taux : 0.0926 },
  );
  const maintenant = new Date().toISOString();
  const parCle = new Map<string, Record<string, unknown>>();
  for (const o of r.observations) parCle.set(`${o.competitor_code}|${o.sujet_cle}`, { boutique_id: b, ...o, collecte_le: maintenant });
  await ecrireObservations(Array.from(parCle.values()));
  for (const etat of r.etats) {
    verifier(await growthDb().from('competitor_cibles')
      .update({ derniere_collecte_le: maintenant, dernier_statut: etat.statut, dernier_message: etat.message })
      .eq('boutique_id', b).eq('id', etat.id), 'cibles');
  }
  for (const [code, robots] of Object.entries(r.robots)) {
    verifier(await growthDb().from('competitors').update({ robots_verifie_le: maintenant, robots_resume: robots.resume.slice(0, 300) })
      .eq('boutique_id', b).eq('code', code), 'concurrents');
  }
  const ok = r.etats.filter(x => x.statut === 'ok').length;
  const echecs = r.etats.length - ok;
  if (ok) {
    await sourceReussie(b, 'veille_sites', {
      mesure: 'Pages produit suivies, données structurées publiées par le site (schema.org)', pages_lues: ok, echecs, reportees: r.restantes,
    }, 3);
  } else if (r.etats.length) {
    await sourceEnEchec(b, 'veille_sites', `${echecs} pages en échec : ${r.etats.map(x => x.message || x.statut).slice(0, 3).join(' ; ')}`.slice(0, 300), true);
  }
  const compteurs = { pages_lues: ok, pages_en_echec: echecs, pages_reportees: r.restantes, observations_sites: parCle.size };
  // Pages non lues (plafond, budget ou échéance) : jamais un « partiel » qui priverait la journée
  // de positionnement ; elles passent en tête au prochain passage (tri par dernière collecte).
  return { statut: echecs && !ok ? 'erreur' : 'ok', message: r.restantes ? `Sites : ${r.restantes} pages reportées au prochain passage (plafond ou temps de collecte)` : undefined, compteurs };
}

/* ─── 3. Positionnement, propositions, alertes ─────────────────── */

export async function calculerPositions(boutique: string, maintenant: Date, google: Map<string, ReferenceGoogle> = new Map()) {
  const reglages = await lireReglages(boutique);
  const rv = reglagesVeille(reglages);
  const jour = jourParis(maintenant);
  const marque: string[] = Array.isArray(reglages['mie.termes_marque']) ? reglages['mie.termes_marque'] : [];
  const [lus, lignes, config, eco] = await Promise.all([
    chargerProduitsVeille(boutique),
    toutLire<any>((de, a) => growthDb().from('v_concurrence_derniere')
      .select('competitor_code, competitor_nom, role, valide, actif, observe_le, type, sujet_cle, libelle, prix_eur, prix_barre_eur, disponible, seuil_livraison_eur, frais_livraison_eur, url, origine, product_id, quantite_nette, unite_nette')
      .eq('boutique_id', boutique).eq('valide', true).eq('actif', true).gte('observe_le', ajouter(jour, -Math.max(rv.jours, 120)))
      .order('competitor_code').order('type').order('sujet_cle').range(de, a), 'relevés'),
    configBoutique(boutique, 'free_shipping_threshold, ship_promo_active, ship_promo_from, ship_promo_until, ship_promo_threshold'),
    // v2 (121) : contribution C06 calculable, réelle ou estimée, et lignes constatées à part (marge « estimée » sinon).
    toutLire<any>((de, a) => (growthDb().rpc('mie_veille_economie_v2', { p_boutique: boutique, p_jours: 90 }) as any).range(de, a), 'économie'),
  ]);
  const produits = new Map(lus.map(p => [p.id, produitVeille(p, jour)]));

  // Livraison par concurrent (dernier relevé « livraison »), utilisée quand le relevé produit ne la porte pas.
  const livraisons = new Map<string, LivraisonConnue>();
  for (const l of lignes.filter(x => x.type === 'livraison')) livraisons.set(l.competitor_code, { frais: num(l.frais_livraison_eur), seuil: num(l.seuil_livraison_eur) });

  // Produit rapproché : celui du relevé, sinon la correspondance du sujet (« oui » seulement).
  const sansProduit = Array.from(new Set(lignes.filter(x => (x.type === 'produit' || x.type === 'promotion') && !x.product_id && x.sujet_cle).map(x => x.sujet_cle as string)));
  const resolutions = sansProduit.length ? await resoudreSujets(boutique, sansProduit, lus, marque) : new Map();
  const produitDe = (x: any): string | null => {
    if (x.product_id && UUID.test(x.product_id)) return x.product_id;
    const r = x.sujet_cle ? resolutions.get(x.sujet_cle) : undefined;
    return r?.catalog_match === 'oui' && r.product_id ? r.product_id : null;
  };
  const releves: ReleveVeille[] = lignes.filter(x => x.type === 'produit' || x.type === 'promotion').map(x => ({
    competitor_code: x.competitor_code, competitor_nom: x.competitor_nom, role: x.role, valide: x.valide === true, actif: x.actif === true,
    type: x.type, product_id: produitDe(x) ?? '', observe_le: String(x.observe_le).slice(0, 10),
    prix_eur: num(x.prix_eur), prix_barre_eur: num(x.prix_barre_eur), disponible: x.disponible ?? null,
    quantite_nette: num(x.quantite_nette), unite_nette: x.unite_nette ?? null,
    frais_livraison_eur: num(x.frais_livraison_eur), seuil_livraison_eur: num(x.seuil_livraison_eur), origine: x.origine, url: x.url ?? null,
  })).filter(x => x.product_id);

  const economie = new Map<string, EconomieProduit>(eco.filter(x => x.product_id).map(x => [String(x.product_id), {
    unites: Number(x.unites) || 0, lignes_c06: Number(x.lignes_c06) || 0, lignes_realisees: Number(x.lignes_realisees) || 0,
    recette_minor: Number(x.recette_minor) || 0, contribution_minor: Number(x.contribution_minor) || 0,
  }]));
  const port = resolveShipping(config || {}, { at: maintenant });
  const calcules = positionner({
    jour, verifieLe: maintenant.toISOString(), produits: Array.from(produits.values()), releves, livraisons, economie, google,
    port: { cout: port.cost, franco: port.threshold }, reglages: rv,
  });

  // Positions du jour : remplacées en entier (un nouveau passage recalcule tout).
  verifier(await growthDb().from('concurrence_positions').delete().eq('boutique_id', boutique).eq('jour', jour), 'positions');
  const calculeLe = new Date().toISOString();
  const rangs = calcules.map(c => ({ boutique_id: boutique, jour, ...c.position, calcule_le: calculeLe }));
  for (let i = 0; i < rangs.length; i += LOT) verifier(await growthDb().from('concurrence_positions').insert(rangs.slice(i, i + LOT)), 'positions');
  verifier(await growthDb().from('concurrence_positions').delete().eq('boutique_id', boutique).lt('jour', ajouter(jour, -CONSERVATION_POSITIONS_J)), 'positions');

  let propositions = 0;
  for (const c of calcules) for (const o of c.opportunites) { await proposerOpportunite(boutique, o, reglages); propositions++; }

  // Promotions lancées par un concurrent ces deux derniers jours : alerte marketing, jamais un alignement.
  const evs = verifier(await growthDb().from('v_concurrence_evenements_v1')
    .select('competitor_code, competitor_nom, sujet_cle, product_id, libelle, observe_le, evenement, prix_avant, prix_apres, variation_pct, url')
    .eq('boutique_id', boutique).eq('valide', true).eq('actif', true).eq('evenement', 'debut_promotion')
    .gte('observe_le', ajouter(jour, -2)).limit(200), 'événements') as any[] || [];
  const evenements: EvenementVeille[] = evs.map(x => ({ ...x, product_id: produitDe(x), observe_le: String(x.observe_le).slice(0, 10),
    prix_avant: num(x.prix_avant), prix_apres: num(x.prix_apres), variation_pct: num(x.variation_pct) }));
  const alertes = alertesEvenements(jour, maintenant.toISOString(), evenements, produits);
  for (const o of alertes) await proposerOpportunite(boutique, o, reglages);

  return {
    jour, positions: rangs.length, propositions, alertes_promo: alertes.length,
    hausses: calcules.filter(c => c.position.recommandation === 'hausse_possible').length,
    baisses: calcules.filter(c => c.position.recommandation === 'baisse_possible').length,
  };
}

export function creerTacheVeille(d: DependancesVeille = {}): Tache {
  return async (ctx: ContexteTache): Promise<ResultatTache> => {
    const horloge = d.horloge ?? Date.now;
    const jour = jourParis(ctx.maintenant);
    const curseur = (ctx.cursor && typeof ctx.cursor === 'object' ? ctx.cursor : {}) as { jour?: string; faites?: string[] };
    const faites = new Set<Etape>(curseur.jour === jour && Array.isArray(curseur.faites) ? curseur.faites.filter((x): x is Etape => (ETAPES as readonly string[]).includes(x)) : []);
    const reglages = await lireReglages(ctx.boutique);
    const concurrents = await chargerConcurrents(ctx.boutique);
    const google = new Map<string, ReferenceGoogle>();
    const compteurs: Record<string, number> = {};
    const messages: string[] = [];
    let erreurs = 0;
    let lu: Map<string, ProduitVeille> | null = null;

    for (const etape of ETAPES) {
      if (faites.has(etape)) continue;
      if (faites.size && horloge() > ctx.echeance) {
        return { statut: 'partiel', message: `Veille : reprise à l’étape ${etape}`, cursor: { jour, faites: Array.from(faites) }, compteurs };
      }
      let r: ResultatEtape;
      if (etape === 'merchant') {
        lu = lu ?? new Map((await chargerProduitsVeille(ctx.boutique)).map(p => [p.id, produitVeille(p, jour)]));
        r = await etapeMerchant(ctx, d, concurrents, lu, reglages, jour, google);
      } else if (etape === 'sites') {
        try { r = await etapeSites(ctx, d, concurrents, reglages, jour); }
        catch (e: any) {
          await sourceEnEchec(ctx.boutique, 'veille_sites', message(e), true).catch(() => {});
          r = { statut: 'erreur', message: 'Sites : ' + message(e), compteurs: {} };
        }
      } else {
        const p = await calculerPositions(ctx.boutique, ctx.maintenant, google);
        r = { statut: 'ok', compteurs: { positions: p.positions, propositions: p.propositions, alertes_promo: p.alertes_promo, hausses: p.hausses, baisses: p.baisses } };
      }
      Object.assign(compteurs, r.compteurs);
      if (r.message) messages.push(r.message);
      if (r.statut === 'erreur') erreurs++;
      faites.add(etape);
    }
    return erreurs ? { statut: 'partiel', message: messages.join(' ; ').slice(0, 500), compteurs }
      : { statut: 'ok', message: messages.length ? messages.join(' ; ').slice(0, 500) : undefined, compteurs };
  };
}

/* ─── Rapport hebdomadaire ─────────────────────────────────────── */

const TYPES_SUPPLY = ['mie.rupture_concurrents', 'mie.ecart_concurrence', 'mie.nouveaute_suede'];
const TYPES_MARKETING = ['mie.avantage_prix', 'mie.exclusivite', 'mie.promo_concurrente'];

export function lundiPrecedent(jour: string): string {
  const d = new Date(Date.parse(jour + 'T00:00:00Z') - 7 * 86_400_000);
  const dow = d.getUTCDay() || 7;
  return new Date(d.getTime() - (dow - 1) * 86_400_000).toISOString().slice(0, 10);
}

export async function genererRapport(boutique: string, maintenant: Date) {
  const jour = jourParis(maintenant);
  const semaine = lundiPrecedent(jour);
  const au = ajouter(semaine, 6);
  const dernier = verifier(await growthDb().from('concurrence_positions').select('jour')
    .eq('boutique_id', boutique).lte('jour', jour).order('jour', { ascending: false }).limit(1), 'positions') as any[] || [];
  const jourPositions: string | null = dernier[0]?.jour ? String(dernier[0].jour).slice(0, 10) : null;
  const [positions, evenements, candidats, sources, cibles, supply, marketing, assortimentsLus, livraisonsLues, config] = await Promise.all([
    jourPositions ? toutLire<any>((de, a) => growthDb().from('concurrence_positions').select('*')
      .eq('boutique_id', boutique).eq('jour', jourPositions).order('product_id').range(de, a), 'positions') : Promise.resolve([]),
    toutLire<any>((de, a) => growthDb().from('v_concurrence_evenements_v1')
      .select('competitor_code, competitor_nom, sujet_cle, product_id, libelle, observe_le, evenement, prix_avant, prix_apres, variation_pct, url')
      .eq('boutique_id', boutique).eq('valide', true).eq('actif', true).gte('observe_le', semaine).lte('observe_le', jour)
      .order('observe_le', { ascending: false }).order('competitor_code').range(de, a), 'événements'),
    growthDb().from('competitor_candidates').select('domaine, source, vues, premiere_vue, derniere_vue, indicateurs')
      .eq('boutique_id', boutique).eq('statut', 'nouveau').order('derniere_vue', { ascending: false }).limit(50),
    growthDb().from('source_status').select('source, configured, last_success_at, last_error, last_error_at')
      .eq('boutique_id', boutique).in('source', ['veille_sites', 'merchant_concurrence', 'concurrents']),
    growthDb().from('competitor_cibles').select('competitor_code, url, dernier_statut, dernier_message, derniere_collecte_le')
      .eq('boutique_id', boutique).eq('actif', true).limit(500),
    growthDb().from('opportunities').select('id', { count: 'exact', head: true })
      .eq('boutique_id', boutique).eq('engine', 'MIE').in('type', TYPES_SUPPLY).gte('detected_at', semaine + 'T00:00:00Z'),
    growthDb().from('opportunities').select('id', { count: 'exact', head: true })
      .eq('boutique_id', boutique).eq('engine', 'MIE').in('type', TYPES_MARKETING).gte('detected_at', semaine + 'T00:00:00Z'),
    growthDb().from('v_concurrence_assortiment_v1')
      .select('competitor_code, competitor_nom, pays, references_90j, en_commun, absents_ici, nouveautes, en_rupture, en_promotion, derniere_observation')
      .eq('boutique_id', boutique).eq('valide', true).eq('actif', true).order('competitor_code').limit(200),
    growthDb().from('v_concurrence_livraison_v1')
      .select('competitor_code, competitor_nom, pays, livre_en_france, frais_livraison_eur, seuil_livraison_eur, observe_le')
      .eq('boutique_id', boutique).eq('valide', true).eq('actif', true).order('competitor_code').limit(200),
    // Règle de port illisible : écarts non calculés, le rapport part quand même (contre-audit Supply).
    configBoutique(boutique, 'free_shipping_threshold, ship_promo_active, ship_promo_from, ship_promo_until, ship_promo_threshold')
      .then(c => ({ c }), () => null),
  ]);
  /* Sections ajoutées par 119 : une vue illisible ne fait pas tomber le
     rapport, elle est signalée dans « Qualité des données ». */
  const indisponibles: string[] = [];
  const doux = (r: any, nom: string): any[] | undefined => (r?.error ? (indisponibles.push(nom), undefined) : r?.data || []);
  const aLire = doux(assortimentsLus, 'assortiments concurrents');
  const lLire = doux(livraisonsLues, 'frais de livraison');
  if (!config) indisponibles.push('règle de port');
  const port = config ? resolveShipping(config.c || {}, { at: maintenant }) : null;
  const ids = positions.map(p => p.product_id);
  const noms = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const l = verifier(await supabaseAdmin.from('products').select('id, name_fr').in('id', ids.slice(i, i + 200)), 'produits') as any[] || [];
    l.forEach(p => noms.set(p.id, p.name_fr));
  }
  const n = (v: unknown) => num(v);
  const pos: PositionNommee[] = positions.map(p => ({
    ...p, nom: noms.get(p.product_id) || p.product_id,
    notre_prix_eur: Number(p.notre_prix_eur), notre_livre_eur: Number(p.notre_livre_eur), notre_prix_kg_l: n(p.notre_prix_kg_l),
    livre_min_eur: n(p.livre_min_eur), livre_median_eur: n(p.livre_median_eur), livre_max_eur: n(p.livre_max_eur), prix_kg_l_median: n(p.prix_kg_l_median),
    ecart_median_pct: n(p.ecart_median_pct), marge_unitaire_eur: n(p.marge_unitaire_eur), marge_pct: n(p.marge_pct), plancher_eur: n(p.plancher_eur),
    prix_propose_eur: n(p.prix_propose_eur), unites_90j: Number(p.unites_90j) || 0, effet_90j_eur: n(p.effet_90j_eur), seuil_volume_pct: n(p.seuil_volume_pct),
  }));
  const { contenu, texte } = construireRapport({
    semaine, au, jourPositions, positions: pos,
    evenements: evenements.map(x => ({ ...x, observe_le: String(x.observe_le).slice(0, 10), prix_avant: n(x.prix_avant), prix_apres: n(x.prix_apres), variation_pct: n(x.variation_pct) })),
    candidats: (verifier(candidats, 'candidats') as any[] || []).map(c => ({ ...c, premiere_vue: String(c.premiere_vue).slice(0, 10), derniere_vue: String(c.derniere_vue).slice(0, 10) })),
    sources: verifier(sources, 'sources') as any[] || [],
    cibles: verifier(cibles, 'cibles') as any[] || [],
    transmis: { supply: (supply as any).count ?? 0, marketing: (marketing as any).count ?? 0 },
    genereLe: maintenant.toISOString(),
    assortiments: aLire?.map(a => ({
      competitor_code: String(a.competitor_code), competitor_nom: String(a.competitor_nom ?? a.competitor_code), pays: a.pays ?? null,
      references_90j: Number(a.references_90j) || 0, en_commun: Number(a.en_commun) || 0, absents_ici: Number(a.absents_ici) || 0,
      nouveautes: Number(a.nouveautes) || 0, en_rupture: Number(a.en_rupture) || 0, en_promotion: Number(a.en_promotion) || 0,
      derniere_observation: a.derniere_observation ? String(a.derniere_observation).slice(0, 10) : null,
    })),
    livraisons: lLire?.map(l => ({
      competitor_code: String(l.competitor_code), competitor_nom: String(l.competitor_nom ?? l.competitor_code), pays: l.pays ?? null,
      livre_en_france: l.livre_en_france ?? null, frais_livraison_eur: n(l.frais_livraison_eur), seuil_livraison_eur: n(l.seuil_livraison_eur),
      observe_le: l.observe_le ? String(l.observe_le).slice(0, 10) : null,
    })),
    port: port && Number.isFinite(port.cost) && Number.isFinite(port.threshold) ? { cout: port.cost, franco: port.threshold } : null,
    indisponibles,
  });
  verifier(await growthDb().from('rapports_concurrence').upsert({ boutique_id: boutique, semaine, genere_le: new Date().toISOString(), contenu, texte },
    { onConflict: 'boutique_id,semaine' }), 'rapport');
  return { semaine, positions: pos.length, evenements: evenements.length, caracteres: texte.length };
}

const rapport: Tache = async (ctx: ContexteTache): Promise<ResultatTache> => {
  const r = await genererRapport(ctx.boutique, ctx.maintenant);
  return { statut: 'ok', message: `Rapport de la semaine du ${r.semaine}`, compteurs: { positions: r.positions, evenements: r.evenements } };
};

export const TACHES_VEILLE: Record<string, Tache> = {
  'mie.veille': creerTacheVeille(),
  'mie.veille_rapport': rapport,
};
