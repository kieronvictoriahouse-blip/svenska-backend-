import { texteSansDonneePersonnelle } from '../../marche/confidentialite';
import { estRequeteDeMarque, normaliserSujet } from '../../marche/normaliser';
import type { NouvelleOpportunite } from '../../types';

/* ═══════════════════════════════════════════════════════════════
   SEO & SHOPPING — DÉTECTEURS (fonctions pures : ni base, ni réseau)

   Ce que la MIE détecte déjà n'est pas refait ici : requêtes et fiches
   en deuxième page de Google (mie.seo_position, positions 8 à 20),
   recherches sans produit, contenus culturels. Ce module couvre le
   reste, à partir des données que Growth collecte déjà (Search Console,
   inspection d'URL, Merchant Center, GA4) :

   SEO  seo.indexation   page des sitemaps que Google n'indexe pas
        seo.canonique    Google retient une autre page comme canonique
        seo.snippet_ctr  page déjà bien placée (position ≤ 7,9) mais peu
                         cliquée : titre et description à revoir
   SHP  shp.refus        produits ACTIFS refusés, regroupés par motif
        shp.qualite      problèmes sans refus (image, prix…), par motif
        shp.sans_clic    offre active vue ≥ 100 fois en 28 jours, 0 clic
        shp.absent       produit actif, en stock, absent de Merchant
        shp.masques      produits masqués en boutique encore chez Google

   Valeur à 90 jours = clics gagnés × 90/28 × chiffre d'affaires par
   session du canal (GA4) × taux de contribution tenu par Supply
   (Σ contribution / Σ recette des ventes web à marge calculable sur
   90 jours, growth.mie_veille_economie_v2, migration 121). « realized »
   exige une pièce pour chaque poste et n'est presque jamais atteint
   (constat Supply du 7/12) : le taux est dit « réel » seulement si
   toutes les lignes lues sont constatées, sinon « estimé »
   (signals.valeur.contribution). Même base des
   deux côtés : montant payé hors port (GA4 : value = total − port ;
   Supply : total − remboursements − port). C'est toujours une
   ESTIMATION ; sans GA4 ou sous le seuil de lignes Supply, la valeur
   vaut 0 et signals.valeur.statut = « manquante » : aucun repli sur la
   marge du catalogue (contre-audit Conversion du 07/12/2026). Clics
   (Google) et sessions (GA4) ne s'additionnent jamais : seul le
   rapport CA / session sert.

   Données personnelles : une requête Search Console qui pourrait en
   contenir (règle de la MIE, texteSansDonneePersonnelle) n'est jamais
   gardée comme libellé ; ses clics et impressions restent comptés.
   ═══════════════════════════════════════════════════════════════ */

export type LigneGsc = { page: string; query: string; clicks: number; impressions: number; position: number | null };
export type Inspection = {
  url: string; checked_on: string; verdict: string | null; coverage_state: string | null; indexing_state: string | null;
  robots_txt_state: string | null; page_fetch_state: string | null; google_canonical: string | null; user_canonical: string | null;
};
export type ProblemeMerchant = {
  code: string | null; severity: string | null; attribute: string | null; reportingContext: string | null;
  description?: string | null; resolution?: string | null;
};
export type ProduitMerchant = {
  offer_id: string; title: string | null; price: number | null; availability: string | null;
  status_free_listings: string; status_shopping_ads: string; issues: ProblemeMerchant[];
};
export type PerfOffre = { offer_id: string; program: string; clicks: number; impressions: number };
export type ProduitBoutique = {
  id: string; name_fr: string | null; is_active: boolean | null; stock: number | null; track_stock: boolean | null;
  price: number | null; image_url?: string | null; slug?: string | null;
};
export type LigneGa4 = { channel_group: string; sessions: number; purchase_revenue: number };

export type ReglagesSeo = {
  /** Impressions minimales d'une page (28 jours) pour juger son taux de clic. */
  ctrImpressionsMin: number;
  /** Position moyenne maximale : au-delà, c'est le terrain de la MIE (8 à 20). */
  ctrPositionMax: number;
  /** Clics observés sous cette part des clics attendus : extrait à revoir. */
  ctrRatioAlerte: number;
  /** Gain minimal (clics sur 28 jours) pour proposer. */
  ctrGainMin: number;
  /** Taux de clic attendu par position arrondie (1 à 10), requêtes hors marque. */
  ctrCourbe: number[];
  /** Impressions Shopping minimales (28 jours) d'une offre sans clic. */
  shpImpressionsMin: number;
  /** Sessions GA4 minimales d'un canal pour en tirer un CA par session. */
  ga4SessionsMin: number;
  /** Jours de validité d'une proposition sans nouvelle détection. */
  joursValidite: number;
  /** Plafond de propositions par moteur et par passage. */
  maxOpportunites: number;
  /** Lignes de vente web à marge calculable (90 jours) au-dessous desquelles le taux de contribution est inconnu. */
  contributionLignesMin: number;
};

// Courbe prudente (requêtes hors marque, e-commerce), position 1 à 10.
export const COURBE_CTR_DEFAUT = [0.2, 0.12, 0.08, 0.06, 0.045, 0.035, 0.03, 0.025, 0.02, 0.018];

export const REGLAGES_SEO_DEFAUT: ReglagesSeo = {
  ctrImpressionsMin: 100,
  ctrPositionMax: 7.9,
  ctrRatioAlerte: 0.5,
  ctrGainMin: 3,
  ctrCourbe: COURBE_CTR_DEFAUT,
  shpImpressionsMin: 100,
  ga4SessionsMin: 30,
  joursValidite: 3,
  maxOpportunites: 30,
  contributionLignesMin: 30,
};

const num = (v: unknown, repli: number) => (v !== null && v !== '' && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : repli);
const arrondi = (x: number, n = 2) => Math.round(x * 10 ** n) / 10 ** n;
const JOURS_FENETRE = 28;

export function reglagesSeo(r: Record<string, any>): ReglagesSeo {
  const d = REGLAGES_SEO_DEFAUT;
  const courbe = Array.isArray(r['seo.ctr_courbe']) && r['seo.ctr_courbe'].length >= 3
    && r['seo.ctr_courbe'].every((x: unknown) => Number.isFinite(Number(x)) && Number(x) >= 0 && Number(x) <= 1)
    ? r['seo.ctr_courbe'].map(Number) : d.ctrCourbe;
  return {
    ctrImpressionsMin: num(r['seo.ctr_impressions_min'], d.ctrImpressionsMin),
    ctrPositionMax: Math.min(7.9, num(r['seo.ctr_position_max'], d.ctrPositionMax)),
    ctrRatioAlerte: Math.max(0.05, Math.min(0.95, num(r['seo.ctr_ratio_alerte'], d.ctrRatioAlerte))),
    ctrGainMin: num(r['seo.ctr_gain_min'], d.ctrGainMin),
    ctrCourbe: courbe,
    shpImpressionsMin: num(r['shp.impressions_min'], d.shpImpressionsMin),
    ga4SessionsMin: num(r['seo.ga4_sessions_min'], d.ga4SessionsMin),
    joursValidite: Math.max(1, Math.min(14, num(r['seo.jours_validite'], d.joursValidite))),
    maxOpportunites: Math.max(1, Math.min(100, num(r['seo.max_opportunites'], d.maxOpportunites))),
    contributionLignesMin: Math.max(1, Math.min(1000, num(r['seo.contribution_lignes_min'], d.contributionLignesMin))),
  };
}

/** Taux de clic attendu à une position moyenne (au-delà de 20 : nul). */
export function ctrAttendu(position: number | null, courbe: number[]): number {
  if (position === null || !Number.isFinite(position) || position < 1) return 0;
  if (position > 20) return 0;
  const rang = Math.round(position);
  if (rang <= courbe.length) return courbe[rang - 1];
  // Positions 11 à 20 : la moitié du dernier point de la courbe.
  return courbe[courbe.length - 1] / 2;
}

/* ─── Économie : valeur d'un clic ─────────────────────────────── */

/**
 * Somme, sur 90 jours, des lignes de vente web de Supply (C06) dont la contribution
 * est calculable (réelle ou estimée), et combien sont réellement constatées
 * (growth.mie_veille_economie_v2, migration 121). « realized » exige une pièce pour
 * chaque poste : la plupart des lignes sont estimées (PMP, forfaits, répartition).
 */
export type ContributionSupply = { lignes: number; recette_minor: number; contribution_minor: number; lignes_realisees?: number };

export type Economie = {
  /** CA par session GA4 (montant payé hors port), par canal retenu ; null = inconnu. */
  caParSession: Record<'Organic Search' | 'Organic Shopping', number | null>;
  sessions: Record<string, number>;
  /** Taux de contribution de Supply (avant acquisition), réel ou estimé ; null = inconnu. */
  tauxContribution: number | null;
  /** Lignes Supply calculables, dont réellement constatées, et seuil exigé. */
  lignesContribution: number;
  lignesRealisees: number;
  lignesContributionMin: number;
};

export function economie(ga4: LigneGa4[], contribution: ContributionSupply | null, r: ReglagesSeo): Economie {
  const parCanal = new Map<string, { s: number; ca: number }>();
  for (const l of ga4) {
    const c = parCanal.get(l.channel_group) || { s: 0, ca: 0 };
    c.s += Number(l.sessions) || 0;
    c.ca += Number(l.purchase_revenue) || 0;
    parCanal.set(l.channel_group, c);
  }
  const ratio = (canal: string) => {
    const c = parCanal.get(canal);
    return c && c.s >= r.ga4SessionsMin ? arrondi(c.ca / c.s, 4) : null;
  };
  const lignes = Math.max(0, Number(contribution?.lignes) || 0);
  const recette = Number(contribution?.recette_minor) || 0;
  const sessions: Record<string, number> = {};
  parCanal.forEach((v, cle) => { sessions[cle] = v.s; });
  return {
    caParSession: { 'Organic Search': ratio('Organic Search'), 'Organic Shopping': ratio('Organic Shopping') ?? ratio('Organic Search') },
    sessions,
    tauxContribution: lignes >= r.contributionLignesMin && recette > 0
      ? arrondi((Number(contribution?.contribution_minor) || 0) / recette, 4) : null,
    lignesContribution: lignes,
    lignesRealisees: Math.min(lignes, Math.max(0, Number(contribution?.lignes_realisees) || 0)),
    lignesContributionMin: r.contributionLignesMin,
  };
}

/** « réelle » seulement si chaque ligne lue est constatée ; sinon « estimée ». */
export const natureContribution = (e: Economie): 'réelle' | 'estimée' =>
  e.lignesContribution > 0 && e.lignesRealisees >= e.lignesContribution ? 'réelle' : 'estimée';

/** Valeur à 90 jours de clics gagnés sur 28 jours, et sa justification. */
export function valeurClics(clics28: number, canal: 'Organic Search' | 'Organic Shopping', e: Economie) {
  const ca = e.caParSession[canal];
  if (!(clics28 > 0) || ca === null || e.tauxContribution === null) {
    return {
      eur: 0,
      signal: {
        statut: 'manquante' as const, clics_gagnes_28j: arrondi(Math.max(0, clics28), 1),
        manque: [
          ca === null ? `CA par session GA4 (${canal})` : null,
          e.tauxContribution === null
            ? `contribution Supply : ${e.lignesContribution} ligne${e.lignesContribution > 1 ? 's' : ''} de vente web à marge calculable sur 90 jours, ${e.lignesContributionMin} exigées`
            : null,
        ].filter(Boolean),
      },
    };
  }
  // Contribution négative ou nulle : un clic de plus ne rapporte rien (jamais de valeur négative proposée).
  const eur = arrondi(Math.max(0, clics28 * (90 / JOURS_FENETRE) * ca * e.tauxContribution));
  return {
    eur,
    signal: {
      statut: 'estimée' as const,
      methode: 'clics gagnés × 90/28 × CA par session GA4 du canal × taux de contribution Supply (C06, ventes web à marge calculable, 90 jours)',
      clics_gagnes_28j: arrondi(clics28, 1), ca_par_session_eur: ca, canal_ga4: canal,
      taux_contribution: e.tauxContribution, contribution: natureContribution(e),
      lignes_supply: e.lignesContribution, lignes_supply_realisees: e.lignesRealisees,
      base: 'montant payé hors port des deux côtés (GA4 : value = total − port ; Supply : total − remboursements − port)',
      limite: 'GA4 ne compte que les visites consenties : le rapport CA / session est supposé identique pour les autres.',
    },
  };
}

/* ─── Pages et produits ───────────────────────────────────────── */

/** URL sans fragment ni barre finale, pour regrouper les lignes d'une même page. */
export function urlPage(u: string): string {
  return String(u || '').split('#')[0].replace(/\/+$/, '') || String(u || '');
}

/** Produit d'une page /produit/…-xxxxxxxx (8 premiers caractères de l'id), paramètres (?utm…) ignorés. */
export function produitDePage(url: string, index: Map<string, ProduitBoutique>): ProduitBoutique | null {
  const m = urlPage(url).split('?')[0].replace(/\/+$/, '').match(/\/produit\/[a-z0-9-]*?-?([0-9a-f]{8})(?:\.html)?$/i);
  return m ? index.get(m[1].toLowerCase()) ?? null : null;
}

const estActif = (p: ProduitBoutique | null | undefined) => !!p && p.is_active === true;

/** Index des produits par id complet et par ses 8 premiers caractères (offres Merchant, pages).
    Deux produits au même préfixe : le produit actif l'emporte (une fiche masquée ne doit
    pas faire écarter une fiche active) ; collisionsPrefixe les compte. */
export function indexerProduits(produits: ProduitBoutique[]): Map<string, ProduitBoutique> {
  const index = new Map<string, ProduitBoutique>();
  for (const p of produits) {
    const id = String(p.id).toLowerCase();
    index.set(id, p);
    const deja = index.get(id.slice(0, 8));
    if (!deja || (!estActif(deja) && estActif(p))) index.set(id.slice(0, 8), p);
  }
  return index;
}

/** Nombre de préfixes de 8 caractères partagés par plusieurs produits. */
export function collisionsPrefixe(produits: ProduitBoutique[]): number {
  const n = new Map<string, number>();
  for (const p of produits) { const k = String(p.id).toLowerCase().slice(0, 8); n.set(k, (n.get(k) || 0) + 1); }
  return Array.from(n.values()).filter(x => x > 1).length;
}
const enStock = (p: ProduitBoutique) => p.track_stock === false || (Number(p.stock) || 0) > 0;
const chemin = (url: string) => { try { return new URL(url).pathname || url; } catch { return url; } };

export type AgregatPage = {
  page: string; impressions: number; clics: number; position: number | null; clicsAttendus: number;
  requetes: Array<{ requete: string; impressions: number; clics: number; position: number | null }>;
  /** Requêtes comptées mais dont le libellé n'est pas gardé (donnée personnelle possible). */
  requetesMasquees: number;
};

/** Pages sur la fenêtre, requêtes de marque exclues (leur taux de clic fausse tout).
    Une requête qui pourrait contenir une donnée personnelle reste comptée dans sa
    page, mais son libellé n'est jamais gardé (règle de la MIE). */
export function agregerPages(lignes: LigneGsc[], termesMarque: string[], courbe: number[]): AgregatPage[] {
  const pages = new Map<string, AgregatPage & { _pos: number; _impPos: number; _req: Map<string, { i: number; c: number; p: number; ip: number }>; _masquees: Set<string> }>();
  const marque = new Map<string, boolean>();
  const libre = new Map<string, boolean>();
  for (const l of lignes) {
    const q = String(l.query || '');
    if (!marque.has(q)) marque.set(q, termesMarque.length > 0 && estRequeteDeMarque(normaliserSujet(q).cle, termesMarque));
    if (marque.get(q)) continue;
    if (!libre.has(q)) libre.set(q, texteSansDonneePersonnelle(q));
    const page = urlPage(l.page);
    const a = pages.get(page) || { page, impressions: 0, clics: 0, position: null, clicsAttendus: 0, requetes: [], requetesMasquees: 0, _pos: 0, _impPos: 0, _req: new Map(), _masquees: new Set() };
    const imp = Number(l.impressions) || 0;
    const pos = l.position === null || l.position === undefined ? null : Number(l.position);
    a.impressions += imp;
    a.clics += Number(l.clicks) || 0;
    if (pos !== null && Number.isFinite(pos)) { a._pos += pos * imp; a._impPos += imp; }
    a.clicsAttendus += imp * ctrAttendu(pos, courbe);
    if (libre.get(q)) {
      const r = a._req.get(q) || { i: 0, c: 0, p: 0, ip: 0 };
      r.i += imp; r.c += Number(l.clicks) || 0;
      if (pos !== null && Number.isFinite(pos)) { r.p += pos * imp; r.ip += imp; }
      a._req.set(q, r);
    } else {
      // Seul le compte des requêtes écartées est gardé, jamais leur texte.
      a._masquees.add(q);
    }
    pages.set(page, a);
  }
  return Array.from(pages.values()).map(a => ({
    page: a.page, impressions: a.impressions, clics: a.clics,
    position: a._impPos > 0 ? arrondi(a._pos / a._impPos, 1) : null,
    clicsAttendus: arrondi(a.clicsAttendus, 1),
    requetes: Array.from(a._req.entries())
      .map(([requete, r]) => ({ requete, impressions: r.i, clics: r.c, position: r.ip > 0 ? arrondi(r.p / r.ip, 1) : null }))
      .sort((x, y) => y.impressions - x.impressions).slice(0, 5),
    requetesMasquees: a._masquees.size,
  }));
}

/* ─── SEO ─────────────────────────────────────────────────────── */

export type EntreeSeo = {
  gsc: LigneGsc[];
  inspections: Inspection[];
  produits: ProduitBoutique[];
  economie: Economie;
  termesMarque: string[];
  reglages: ReglagesSeo;
  /** Jour de la détection (AAAA-MM-JJ, Paris). */
  jour: string;
  periode: { du: string; au: string };
  /** Propositions MIE « page à améliorer » ouvertes, par produit (v_opportunites_seo_v1). */
  mieOuvertes?: Map<string, string>;
};

export type ProblemeIndex = 'noindex' | 'robots' | 'sitemap' | 'chargement' | 'exploree_non_indexee' | 'detectee_non_indexee' | 'inconnue' | 'doublon' | 'autre';

/** Minuscules sans accents ni apostrophes typographiques : les libellés arrivent en français (fr-FR) ou en anglais. */
const replier = (s: string) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[’‘]/g, '\'').toLowerCase();

export function problemeIndex(i: Inspection): ProblemeIndex | null {
  if ((i.verdict || '').toUpperCase() === 'PASS') return null;
  const etat = (i.indexing_state || '').toUpperCase();
  const couverture = replier(i.coverage_state || '');
  const robots = (i.robots_txt_state || '').toUpperCase();
  const chargement = (i.page_fetch_state || '').toUpperCase();
  // Page alternative dont Google accepte la canonique : exclusion voulue, rien à corriger.
  if (/autre page avec (une )?balise canonique correcte|alternate page with proper canonical/.test(couverture)) return null;
  if (etat.startsWith('BLOCKED_BY_META') || etat.startsWith('BLOCKED_BY_HTTP_HEADER') || couverture.includes('noindex')) return 'noindex';
  if (robots === 'DISALLOWED' || couverture.includes('robots.txt')) return 'robots';
  // URL du sitemap qui n'est pas une page finale : 404, soft 404, redirection.
  if (chargement === 'NOT_FOUND' || chargement === 'SOFT_404' || /\b404\b|introuvable|not found|redirect|redirection/.test(couverture)) return 'sitemap';
  if (chargement && chargement !== 'SUCCESSFUL' && chargement !== 'PAGE_FETCH_STATE_UNSPECIFIED') return 'chargement';
  if (/explor|crawled/.test(couverture)) return 'exploree_non_indexee';
  if (/detect|discovered/.test(couverture)) return 'detectee_non_indexee';
  if (/inconnu|reconna|unknown/.test(couverture)) return 'inconnue';
  if (/canoni|double|duplicate/.test(couverture)) return 'doublon';
  return 'autre';
}

const ACTION_INDEX: Record<ProblemeIndex, string> = {
  noindex: 'La page porte « noindex » mais figure dans le sitemap : retirer l\'une ou l\'autre.',
  robots: 'Bloquée par robots.txt : vérifier la règle, ou retirer la page du sitemap.',
  sitemap: 'L\'URL du sitemap n\'est pas une page finale (404, soft 404 ou redirection) : la retirer du sitemap, ou y mettre l\'adresse finale.',
  chargement: 'Google n\'a pas pu charger la page : vérifier qu\'elle répond 200 sans redirection.',
  exploree_non_indexee: 'Explorée mais non indexée : enrichir le contenu (texte propre, pas de doublon) et ajouter des liens internes.',
  detectee_non_indexee: 'Découverte mais pas encore explorée : ajouter des liens internes depuis des pages fortes.',
  inconnue: 'Google ne connaît pas cette URL : ajouter des liens internes, vérifier le sitemap.',
  doublon: 'Vue comme doublon : vérifier la balise canonique et le contenu.',
  autre: 'Non indexée : lire le détail dans Search Console (inspection d\'URL).',
};

const expiration = (jour: string, jours: number) => new Date(Date.parse(jour + 'T00:00:00Z') + jours * 86_400_000).toISOString();

export function detecterSeo(e: EntreeSeo): NouvelleOpportunite[] {
  const r = e.reglages;
  const index = indexerProduits(e.produits);
  const pages = agregerPages(e.gsc, e.termesMarque, r.ctrCourbe);
  const parPage = new Map(pages.map(p => [p.page, p]));
  const sorties: NouvelleOpportunite[] = [];
  const expire = expiration(e.jour, r.joursValidite);

  // Clics médians d'une fiche produit indexée qui en reçoit : valeur d'une page rendue à l'index.
  const clicsFiches = pages.filter(p => produitDePage(p.page, index) && p.clics > 0).map(p => p.clics).sort((a, b) => a - b);
  const medianeFiche = clicsFiches.length ? clicsFiches[Math.floor(clicsFiches.length / 2)] : 0;

  // Dernière inspection de chaque URL.
  const dernieres = new Map<string, Inspection>();
  for (const i of e.inspections) {
    const u = urlPage(i.url);
    const d = dernieres.get(u);
    if (!d || i.checked_on > d.checked_on) dernieres.set(u, i);
  }

  for (const [url, i] of Array.from(dernieres.entries())) {
    const produit = produitDePage(url, index);
    // Fiche d'un produit masqué : sa sortie de l'index est voulue (masquer_ruptures).
    if (produit && !estActif(produit)) continue;
    const probleme = problemeIndex(i);
    const gc = i.google_canonical ? urlPage(i.google_canonical) : null;
    const uc = i.user_canonical ? urlPage(i.user_canonical) : null;
    const canoniqueDivergente = !!(gc && uc && gc !== uc);
    // Doublon dont Google a choisi une autre canonique : un seul problème, seo.canonique le porte.
    if (probleme && !(probleme === 'doublon' && canoniqueDivergente)) {
      const passe = parPage.get(url);
      // Une URL à retirer du sitemap n'a pas de clics à regagner.
      const v = probleme === 'sitemap'
        ? { eur: 0, signal: { statut: 'manquante', manque: ['nettoyage du sitemap : aucun clic à regagner'] } }
        : valeurClics(produit ? Math.max(medianeFiche, passe?.clics ?? 0) : passe?.clics ?? 0, 'Organic Search', e.economie);
      sorties.push({
        engine: 'SEO', type: 'seo.indexation', subject_type: 'page', subject_ref: url,
        dedupe_key: `seo.indexation:${url}`,
        title: probleme === 'sitemap' ? `URL du sitemap à nettoyer : ${chemin(url)}` : `Page non indexée par Google : ${chemin(url)}`,
        signals: {
          probleme, action: ACTION_INDEX[probleme], verdict: i.verdict, couverture: i.coverage_state, indexation: i.indexing_state,
          inspectee_le: i.checked_on, produit_id: produit?.id ?? null, produit: produit?.name_fr ?? null,
          source: 'Search Console, inspection d\'URL (verdict de Google)', valeur: v.signal,
          plafond_valeur: produit ? 'clics médians d\'une fiche produit indexée, ou clics passés de la page si plus élevés' : 'clics passés de la page',
        },
        // Le verdict est celui de Google ; la valeur, elle, est un ordre de grandeur (contre-audit N4).
        value_90d_eur: v.eur, confidence: 0.5, data_quality: 0.9, risk: 'R0', expires_at: expire,
      });
    }
    if (canoniqueDivergente) {
      sorties.push({
        engine: 'SEO', type: 'seo.canonique', subject_type: 'page', subject_ref: url,
        dedupe_key: `seo.canonique:${url}`,
        title: `Google retient une autre page canonique pour ${chemin(url)}`,
        signals: {
          canonique_declaree: uc, canonique_google: gc, inspectee_le: i.checked_on, produit_id: produit?.id ?? null,
          action: 'Vérifier que les deux pages ne sont pas des doublons ; sinon, différencier le contenu ou rediriger.',
          source: 'Search Console, inspection d\'URL', valeur: { statut: 'manquante', manque: ['effet non mesurable avant correction'] },
        },
        value_90d_eur: 0, confidence: 0.7, data_quality: 0.9, risk: 'R0', expires_at: expire,
      });
    }
  }

  // Extrait peu cliqué : page bien placée, clics très sous l'attendu.
  for (const p of pages) {
    if (p.impressions < r.ctrImpressionsMin || p.position === null || p.position > r.ctrPositionMax) continue;
    const gain = p.clicsAttendus - p.clics;
    if (p.clics >= r.ctrRatioAlerte * p.clicsAttendus || gain < r.ctrGainMin) continue;
    const produit = produitDePage(p.page, index);
    if (produit && !estActif(produit)) continue;
    const v = valeurClics(gain, 'Organic Search', e.economie);
    const ctr = p.impressions ? p.clics / p.impressions : 0;
    const attendu = p.impressions ? p.clicsAttendus / p.impressions : 0;
    sorties.push({
      engine: 'SEO', type: 'seo.snippet_ctr', subject_type: 'page', subject_ref: p.page,
      dedupe_key: `seo.snippet_ctr:${p.page}`,
      title: `Titre et description à revoir : ${chemin(p.page)} (position ${String(p.position).replace('.', ',')}, ${String(arrondi(ctr * 100, 1)).replace('.', ',')} % de clics contre ≈ ${String(arrondi(attendu * 100, 1)).replace('.', ',')} %)`,
      signals: {
        periode: e.periode, impressions: p.impressions, clics: p.clics, position: p.position,
        ctr: arrondi(ctr, 4), ctr_attendu: arrondi(attendu, 4), clics_attendus: p.clicsAttendus, requetes: p.requetes,
        requetes_masquees: p.requetesMasquees,
        produit_id: produit?.id ?? null, hors_marque: true,
        // La MIE peut proposer d'améliorer la même fiche (positions 8 à 20) : lien, sans suppression.
        mie_ouverte: produit ? e.mieOuvertes?.get(String(produit.id).toLowerCase()) ?? null : null,
        action: 'Réécrire la balise title et la meta description autour des requêtes ci-dessus (prix, livraison en France, marque).',
        source: 'Search Console (clics et impressions comptés par Google)', courbe: 'courbe prudente hors marque, réglage seo.ctr_courbe',
        valeur: v.signal,
      },
      value_90d_eur: v.eur, confidence: 0.5, data_quality: Math.min(1, arrondi(p.impressions / 1000, 2)), risk: 'R1', expires_at: expire,
    });
  }

  return sorties.sort((a, b) => b.value_90d_eur - a.value_90d_eur || a.dedupe_key.localeCompare(b.dedupe_key)).slice(0, r.maxOpportunites);
}

/* ─── Shopping ────────────────────────────────────────────────── */

export type EntreeShp = {
  merchant: ProduitMerchant[];
  perf: PerfOffre[];
  produits: ProduitBoutique[];
  economie: Economie;
  reglages: ReglagesSeo;
  jour: string;
  periode: { du: string; au: string };
};

const CONTEXTES_SHOPPING = new Set(['FREE_LISTINGS', 'SHOPPING_ADS']);

export function detecterShp(e: EntreeShp): NouvelleOpportunite[] {
  const r = e.reglages;
  const index = indexerProduits(e.produits);
  const expire = expiration(e.jour, r.joursValidite);
  const sorties: NouvelleOpportunite[] = [];
  const produitDe = (offre: string) => index.get(String(offre).toLowerCase()) ?? null;

  // Performances par offre, fiches gratuites seulement (aucune campagne payante).
  const perf = new Map<string, { i: number; c: number }>();
  for (const l of e.perf) {
    if (l.program !== 'free') continue;
    const p = perf.get(l.offer_id) || { i: 0, c: 0 };
    p.i += Number(l.impressions) || 0; p.c += Number(l.clicks) || 0;
    perf.set(l.offer_id, p);
  }
  let totI = 0; let totC = 0;
  perf.forEach(p => { totI += p.i; totC += p.c; });
  const ctrSite = totI > 0 ? totC / totI : 0;
  const clicsMedians = Array.from(perf.values()).map(p => p.c).filter(c => c > 0).sort((a, b) => a - b);
  const medianeOffre = clicsMedians.length ? clicsMedians[Math.floor(clicsMedians.length / 2)] : 0;

  // Problèmes par motif, produits actifs seulement ; produits masqués comptés à part.
  const refus = new Map<string, { code: string; attribut: string | null; description: string | null; resolution: string | null; offres: Set<string> }>();
  const qualite = new Map<string, { code: string; attribut: string | null; description: string | null; resolution: string | null; offres: Set<string> }>();
  const masques: Array<{ offre: string; produit: string | null; disponibilite: string | null; prix: number | null; statut: string }> = [];
  for (const m of e.merchant) {
    const p = produitDe(m.offer_id);
    const refuse = m.status_free_listings === 'disapproved' || m.status_shopping_ads === 'disapproved';
    if (p && !estActif(p)) {
      masques.push({ offre: m.offer_id, produit: p.name_fr, disponibilite: m.availability, prix: m.price, statut: refuse ? 'refusé' : m.status_free_listings });
      continue;
    }
    for (const i of m.issues || []) {
      if (!i?.code || !CONTEXTES_SHOPPING.has(String(i.reportingContext || ''))) continue;
      const bloque = String(i.severity || '').toUpperCase() === 'DISAPPROVED';
      const cible = bloque ? refus : qualite;
      const cle = `${i.code}:${i.attribute || '-'}`;
      const g = cible.get(cle) || { code: i.code, attribut: i.attribute || null, description: i.description ?? null, resolution: i.resolution ?? null, offres: new Set<string>() };
      g.offres.add(m.offer_id);
      cible.set(cle, g);
    }
    // Offre active vue sans clic.
    const pf = perf.get(m.offer_id);
    if (p && pf && pf.i >= r.shpImpressionsMin && pf.c === 0 && !refuse) {
      const gain = pf.i * ctrSite;
      const v = valeurClics(gain, 'Organic Shopping', e.economie);
      sorties.push({
        engine: 'SHP', type: 'shp.sans_clic', subject_type: 'product', subject_ref: p.id,
        dedupe_key: `shp.sans_clic:${m.offer_id}`,
        title: `Vu ${pf.i} fois sur Google Shopping sans aucun clic : ${p.name_fr || m.title || m.offer_id}`,
        signals: {
          periode: e.periode, impressions: pf.i, clics: 0, ctr_site: arrondi(ctrSite, 4), titre_google: m.title, prix_google: m.price,
          action: 'Comparer titre, image et prix aux offres voisines dans Google Shopping ; tester un titre plus précis (marque, poids).',
          source: 'Merchant Center, fiches gratuites (clics comptés par Google)', valeur: v.signal,
        },
        value_90d_eur: v.eur, confidence: 0.4, data_quality: Math.min(1, arrondi(pf.i / 500, 2)), risk: 'R1', expires_at: expire,
      });
    }
  }

  for (const [cle, g] of Array.from(refus.entries())) {
    const n = g.offres.size;
    const v = valeurClics(n * medianeOffre, 'Organic Shopping', e.economie);
    sorties.push({
      engine: 'SHP', type: 'shp.refus', subject_type: 'site', subject_ref: g.code,
      dedupe_key: `shp.refus:${cle}`,
      title: `${n} produit${n > 1 ? 's' : ''} actif${n > 1 ? 's' : ''} refusé${n > 1 ? 's' : ''} par Google Shopping : ${g.code}${g.attribut ? ` (${g.attribut})` : ''}`,
      signals: {
        code: g.code, attribut: g.attribut, description: g.description, resolution: g.resolution,
        offres: Array.from(g.offres).sort().slice(0, 50), produits: n, source: 'Merchant Center, état des produits du jour',
        valeur: v.signal, plafond_valeur: 'produits refusés × clics médians d\'une offre gratuite qui en reçoit',
      },
      // Le refus est certain ; la valeur est un ordre de grandeur optimiste (contre-audit N4).
      value_90d_eur: v.eur, confidence: 0.5, data_quality: 0.9, risk: 'R0', expires_at: expire,
    });
  }
  for (const [cle, g] of Array.from(qualite.entries())) {
    const n = g.offres.size;
    sorties.push({
      engine: 'SHP', type: 'shp.qualite', subject_type: 'site', subject_ref: g.code,
      dedupe_key: `shp.qualite:${cle}`,
      title: `Qualité des fiches Shopping : ${g.code}${g.attribut ? ` (${g.attribut})` : ''} sur ${n} produit${n > 1 ? 's' : ''}`,
      signals: {
        code: g.code, attribut: g.attribut, description: g.description, resolution: g.resolution,
        offres: Array.from(g.offres).sort().slice(0, 50), produits: n, refus: false,
        source: 'Merchant Center, état des produits du jour',
        valeur: { statut: 'manquante', manque: ['effet non mesurable : le produit reste diffusé'] },
      },
      value_90d_eur: 0, confidence: 0.5, data_quality: 0.9, risk: 'R0', expires_at: expire,
    });
  }

  if (masques.length) {
    const sansPrix = masques.filter(m => m.prix === null).length;
    const enStockAnnonce = masques.filter(m => String(m.disponibilite || '').toUpperCase().replace(/ /g, '_') === 'IN_STOCK').length;
    sorties.push({
      engine: 'SHP', type: 'shp.masques', subject_type: 'site', subject_ref: null,
      dedupe_key: 'shp.masques',
      title: `${masques.length} produit${masques.length > 1 ? 's' : ''} masqué${masques.length > 1 ? 's' : ''} en boutique encore présent${masques.length > 1 ? 's' : ''} chez Google${enStockAnnonce ? ` (dont ${enStockAnnonce} « en stock »)` : ''}`,
      signals: {
        produits: masques.length, sans_prix: sansPrix, annonces_en_stock: enStockAnnonce,
        offres: masques.slice(0, 50),
        constat: 'Le flux google-shopping.xml n\'envoie que les produits actifs : ces offres viennent d\'une autre source de Merchant (exploration du site ou ancien flux).',
        action: 'Vérifier les sources de données dans Merchant Center et les données structurées des fiches masquées ; aucun effet sur les ventes en attendant.',
        source: 'Merchant Center, état des produits du jour', valeur: { statut: 'manquante', manque: ['aucune vente possible sur un produit masqué'] },
      },
      value_90d_eur: 0, confidence: 0.6, data_quality: 0.9, risk: 'R0', expires_at: expire,
    });
  }

  // Produits actifs, en stock, avec prix et image, absents de Merchant.
  if (e.merchant.length) {
    const presents = new Set(e.merchant.map(m => String(m.offer_id).toLowerCase()));
    for (const p of e.produits) {
      if (!estActif(p) || !enStock(p) || !(Number(p.price) > 0) || !p.image_url) continue;
      const id = String(p.id).toLowerCase();
      if (presents.has(id) || presents.has(id.slice(0, 8))) continue;
      const v = valeurClics(medianeOffre, 'Organic Shopping', e.economie);
      sorties.push({
        engine: 'SHP', type: 'shp.absent', subject_type: 'product', subject_ref: p.id,
        dedupe_key: `shp.absent:${p.id}`,
        title: `Absent de Google Shopping : ${p.name_fr || p.id}`,
        signals: {
          action: 'Vérifier qu\'il figure dans google-shopping.xml (régénéré au déploiement du site) et dans Merchant Center.',
          source: 'Merchant Center (état du jour) et catalogue', valeur: v.signal,
        },
        value_90d_eur: v.eur, confidence: 0.6, data_quality: 0.8, risk: 'R0', expires_at: expire,
      });
    }
  }

  return sorties.sort((a, b) => b.value_90d_eur - a.value_90d_eur || a.dedupe_key.localeCompare(b.dedupe_key)).slice(0, r.maxOpportunites);
}
