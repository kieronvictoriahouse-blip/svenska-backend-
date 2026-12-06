import { scorePriorite } from '../score';
import { etatProduit } from './resolution';
import type { NouvelleOpportunite } from '../types';
import type { CodeSource, Fenetre, Intention, ProduitCatalogue, Resolution } from './types';

/* ═══════════════════════════════════════════════════════════════
   MIE — DÉTECTEURS (fonctions pures, testées sans réseau ni base)

   Entrée : une ligne par série (source, sujet, mesure), fenêtres déjà
   calculées en base (growth.mie_fenetres), et le rapprochement de chaque
   sujet avec le catalogue. Sortie : au plus une opportunité par sujet,
   qui garde la trace de tous les détecteurs déclenchés.

   D1   Recherché sans produit     Search Console, ou deux sources indépendantes
   D2   Forte progression          sur l'échelle de sa source uniquement
   D5   Demande exprimée           suggestions clients, alertes de retour en stock
   SEO  Fiche existante mal placée position moyenne 8 à 20
   CNT  Intérêt culturel           requêtes « recette », « tradition »… → contenu
   Réassort : D1, D2 ou D5 sur un produit masqué ou épuisé.

   Deux sources ne s'additionnent jamais : la demande retient le plus
   haut centile (calculé dans chaque source), la valeur estimée retient
   la plus haute estimation, et la confiance compte les sources.
   ═══════════════════════════════════════════════════════════════ */

export type ReglagesMie = {
  d1ImpressionsMin: number;
  d2RatioRecent: number;
  d2RatioAnnuel: number;
  d2Planchers: Partial<Record<CodeSource, number>>;
  seoImpressionsMin: number;
  ctrCible: number;
  tauxConversion: number;
  maxOpportunites: number;
};

export const REGLAGES_MIE_DEFAUT: ReglagesMie = {
  d1ImpressionsMin: 30,
  d2RatioRecent: 2,
  d2RatioAnnuel: 1.5,
  d2Planchers: { gsc: 50, suggestions_clients: 2, alertes_stock: 2, paniers_agregats: 5, trends_manuel: 10, trends_api: 10 },
  seoImpressionsMin: 100,
  ctrCible: 0.05,
  tauxConversion: 0.02,
  maxOpportunites: 30,
};

const num = (v: unknown, repli: number) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : repli);

export function reglagesMie(r: Record<string, any>): ReglagesMie {
  const d = REGLAGES_MIE_DEFAUT;
  const planchers = r['mie.d2_planchers'] && typeof r['mie.d2_planchers'] === 'object' ? r['mie.d2_planchers'] : {};
  return {
    d1ImpressionsMin: num(r['mie.d1_impressions_min'], d.d1ImpressionsMin),
    d2RatioRecent: num(r['mie.d2_ratio_recent'], d.d2RatioRecent),
    d2RatioAnnuel: num(r['mie.d2_ratio_annuel'], d.d2RatioAnnuel),
    d2Planchers: { ...d.d2Planchers, ...planchers },
    seoImpressionsMin: num(r['mie.seo_impressions_min'], d.seoImpressionsMin),
    ctrCible: num(r['mie.ctr_cible'], d.ctrCible),
    tauxConversion: num(r['mie.taux_conversion'], d.tauxConversion),
    maxOpportunites: Math.max(1, Math.min(200, num(r['mie.max_opportunites'], d.maxOpportunites))),
  };
}

/** Mesure principale de chaque source, et si son échelle est relative (moyennes, pas de sommes). */
export const MESURE_PRINCIPALE: Partial<Record<CodeSource, { mesure: string; relative: boolean; fiabilite: number }>> = {
  gsc: { mesure: 'impressions', relative: false, fiabilite: 1 },
  suggestions_clients: { mesure: 'demandes', relative: false, fiabilite: 0.9 },
  alertes_stock: { mesure: 'demandes', relative: false, fiabilite: 0.9 },
  paniers_agregats: { mesure: 'ajouts_panier', relative: false, fiabilite: 0.8 },
  trends_manuel: { mesure: 'interet_relatif', relative: true, fiabilite: 0.7 },
  trends_api: { mesure: 'interet_relatif', relative: true, fiabilite: 0.75 },
  wikipedia_vues: { mesure: 'pages_vues', relative: false, fiabilite: 0.5 },
};

export type TypeOpportunite =
  | 'mie.reassort' | 'mie.demande_exprimee' | 'mie.recherche_sans_produit' | 'mie.progression' | 'mie.seo_position' | 'mie.contenu';

const RANG_TYPE: Record<TypeOpportunite, number> = {
  'mie.reassort': 6, 'mie.demande_exprimee': 5, 'mie.recherche_sans_produit': 4,
  'mie.progression': 3, 'mie.seo_position': 2, 'mie.contenu': 1,
};

export type Evolution = {
  source: CodeSource;
  recent: number | null;
  annuel: number | null;
  emergente: boolean;
};

type Agregat = {
  cle: string;
  libelle: string;
  series: Fenetre[];
  intentions: Set<Intention>;
  detecteurs: Set<string>;
  types: Set<TypeOpportunite>;
  evolutions: Evolution[];
};

const arrondi = (x: number, n = 2) => Math.round(x * 10 ** n) / 10 ** n;

/** Centile (0–1) de chaque valeur dans sa propre source. */
function centiles(series: Fenetre[]): Map<Fenetre, number> {
  const parSource = new Map<string, Fenetre[]>();
  for (const f of series) {
    const p = MESURE_PRINCIPALE[f.source];
    if (!p || f.mesure !== p.mesure) continue;
    const l = parSource.get(f.source) || [];
    l.push(f);
    parSource.set(f.source, l);
  }
  const out = new Map<Fenetre, number>();
  for (const [source, l] of Array.from(parSource.entries())) {
    const rel = MESURE_PRINCIPALE[source as CodeSource]!.relative;
    const v = (f: Fenetre) => (rel ? Number(f.m13) || 0 : f.s13);
    const tries = [...l].sort((a, b) => v(a) - v(b));
    tries.forEach((f, i) => {
      // Ex æquo : même centile (le plus haut rang de la valeur).
      let j = i;
      while (j + 1 < tries.length && v(tries[j + 1]) === v(f)) j++;
      out.set(f, tries.length === 1 ? 1 : j / (tries.length - 1));
    });
  }
  return out;
}

/** D2 sur une série, si sa source a assez d'historique pour comparer. */
export function progression(f: Fenetre, r: ReglagesMie, historique: { recent: boolean; annuel: boolean }): Evolution | null {
  const p = MESURE_PRINCIPALE[f.source];
  if (!p || f.mesure !== p.mesure) return null;
  const plancher = r.d2Planchers[f.source] ?? 0;
  const dernier = p.relative ? Number(f.m_d4) || 0 : f.d4;
  const avant = p.relative ? Number(f.m_p4) || 0 : f.p4;
  const anPasse = p.relative ? Number(f.m_a4) || 0 : f.a4;
  if (dernier < plancher || dernier <= 0) return null;
  const recent = historique.recent && avant > 0 ? dernier / avant : null;
  const annuel = historique.annuel && f.n_a4 > 0 && anPasse > 0 ? dernier / anPasse : null;
  const emergente = historique.recent && avant === 0;
  if (emergente || (recent !== null && recent >= r.d2RatioRecent) || (annuel !== null && annuel >= r.d2RatioAnnuel)) {
    return { source: f.source, recent: recent === null ? null : arrondi(recent), annuel: annuel === null ? null : arrondi(annuel), emergente };
  }
  return null;
}

/** Première date couverte par chaque source : sans 56 jours d'historique, pas de comparaison récente. */
export function historiqueParSource(series: Fenetre[], ref: string): Map<string, { recent: boolean; annuel: boolean }> {
  const premiere = new Map<string, string>();
  for (const f of series) {
    if (!f.premiere) continue;
    const p = premiere.get(f.source);
    if (!p || f.premiere < p) premiere.set(f.source, f.premiere);
  }
  const jours = (d: string) => (Date.parse(ref + 'T00:00:00Z') - Date.parse(d + 'T00:00:00Z')) / 86_400_000;
  const out = new Map<string, { recent: boolean; annuel: boolean }>();
  for (const [s, d] of Array.from(premiere.entries())) out.set(s, { recent: jours(d) >= 55, annuel: jours(d) >= 391 });
  return out;
}

const principale = (a: Agregat, source: CodeSource) => {
  const p = MESURE_PRINCIPALE[source];
  return p ? a.series.find(f => f.source === source && f.mesure === p.mesure) : undefined;
};

function margeUnitaire(p: ProduitCatalogue | undefined, margeMediane: number | null): { marge: number | null; origine: string } {
  if (p) {
    const prix = Number(p.price) || 0;
    const cout = Number(p.cost_price) || 0;
    if (prix > 0 && cout > 0 && prix > cout) return { marge: arrondi(prix - cout), origine: 'prix et coût de la fiche' };
  }
  return margeMediane === null ? { marge: null, origine: 'inconnue' } : { marge: margeMediane, origine: 'marge médiane du catalogue (produit absent ou sans coût)' };
}

/** Marge unitaire médiane des produits actifs qui ont un coût. */
export function margeMediane(produits: ProduitCatalogue[]): number | null {
  const m = produits
    .filter(p => p.is_active !== false && Number(p.cost_price) > 0 && Number(p.price) > Number(p.cost_price))
    .map(p => Number(p.price) - Number(p.cost_price))
    .sort((a, b) => a - b);
  if (!m.length) return null;
  const k = Math.floor(m.length / 2);
  return arrondi(m.length % 2 ? m[k] : (m[k - 1] + m[k]) / 2);
}

function action(type: TypeOpportunite, libelle: string, a: Agregat, res: Resolution | undefined): string {
  const sugg = principale(a, 'suggestions_clients')?.s13 || 0;
  const alertes = principale(a, 'alertes_stock')?.s13 || 0;
  const pos = a.series.find(f => f.source === 'gsc' && f.mesure === 'position')?.m13;
  switch (type) {
    case 'mie.reassort': {
      const n = alertes + sugg;
      return `Réapprovisionner « ${res?.produit_nom || libelle} » à la prochaine tournée${n ? ` (${n} demande${n > 1 ? 's' : ''} sur 91 jours)` : ''}, après contrôle de la marge et de la durée de conservation.`;
    }
    case 'mie.demande_exprimee':
      return `Étudier le référencement de « ${libelle} » : demandé par ${sugg} client${sugg > 1 ? 's' : ''} sur 91 jours. Vérifier fournisseur, prix d'achat et durée de conservation.`;
    case 'mie.recherche_sans_produit':
      return res?.catalog_match === 'partiel'
        ? `Vérifier si « ${libelle} » correspond à « ${res.produit_nom} » : sinon, étudier son référencement ; sinon, orienter la recherche vers une alternative.`
        : `Étudier le référencement de « ${libelle} », recherché mais absent du catalogue ; à défaut, une page qui oriente vers une alternative.`;
    case 'mie.progression':
      return `Mettre en avant « ${libelle} » (fiche, accueil, newsletter) et vérifier que le stock suivra la hausse.`;
    case 'mie.seo_position':
      return `Améliorer la page de « ${libelle} » (titre, description, contenu) : position moyenne ${pos ? arrondi(Number(pos), 1) : '8 à 20'} dans Google.`;
    case 'mie.contenu':
      return `Préparer un brief d'article ou de page sur « ${libelle} » (intérêt culturel), avec liens vers les produits liés.`;
  }
}

export type EntreeDetection = {
  fenetres: Fenetre[];
  resolutions: Map<string, Resolution>;
  produits: ProduitCatalogue[];
  reglages: ReglagesMie;
  /** Dernier jour couvert (AAAA-MM-JJ). */
  ref: string;
  /** Instant de la détection (ISO), affiché comme « dernière vérification ». */
  verifieLe: string;
};

export type OpportuniteMie = NouvelleOpportunite & { type: TypeOpportunite };

export function detecter(e: EntreeDetection): OpportuniteMie[] {
  const { fenetres, resolutions, reglages: r } = e;
  const parId = new Map(e.produits.map(p => [p.id, p]));
  const mediane = margeMediane(e.produits);
  const centile = centiles(fenetres);
  const historique = historiqueParSource(fenetres, e.ref);

  const agregats = new Map<string, Agregat>();
  for (const f of fenetres) {
    const a = agregats.get(f.sujet_cle) || {
      cle: f.sujet_cle, libelle: f.sujet_brut, series: [], intentions: new Set<Intention>(),
      detecteurs: new Set<string>(), types: new Set<TypeOpportunite>(), evolutions: [],
    };
    a.series.push(f);
    if (f.intention) a.intentions.add(f.intention);
    // Libellé : celui de Search Console ou d'une suggestion, plutôt qu'un nom de fiche.
    if (f.source === 'gsc' || f.source === 'suggestions_clients') a.libelle = f.sujet_brut;
    agregats.set(f.sujet_cle, a);
  }

  const sorties: OpportuniteMie[] = [];
  for (const a of Array.from(agregats.values())) {
    const res = resolutions.get(a.cle);
    const match = res?.catalog_match ?? 'inconnu';
    if (match === 'exclu' || match === 'inconnu') continue;
    const absent = match === 'non' || match === 'partiel';
    const indisponible = match === 'masque' || match === 'epuise';

    const gsc = principale(a, 'gsc');
    const sugg = principale(a, 'suggestions_clients');
    const alertes = principale(a, 'alertes_stock');
    const position = a.series.find(f => f.source === 'gsc' && f.mesure === 'position');
    const sourcesActives = new Set(a.series
      .filter(f => MESURE_PRINCIPALE[f.source]?.mesure === f.mesure && (MESURE_PRINCIPALE[f.source]!.relative ? (Number(f.m13) || 0) >= 5 : f.s13 > 0))
      .map(f => f.source));

    // D2 : progression, source par source.
    for (const f of a.series) {
      const ev = progression(f, r, historique.get(f.source) || { recent: false, annuel: false });
      if (ev) { a.evolutions.push(ev); a.detecteurs.add('D2'); }
    }
    // D1 : recherché sans produit (ou produit indisponible).
    const d1 = (gsc?.s13 || 0) >= r.d1ImpressionsMin || sourcesActives.size >= 2;
    if (d1 && (absent || indisponible) && res?.type !== 'fete') a.detecteurs.add('D1');
    // D5 : demande exprimée.
    if ((sugg?.s13 || 0) > 0 && (absent || indisponible)) a.detecteurs.add('D5');
    if ((alertes?.s13 || 0) > 0 && indisponible) a.detecteurs.add('D5');

    if (indisponible && (a.detecteurs.has('D1') || a.detecteurs.has('D5') || a.detecteurs.has('D2'))) a.types.add('mie.reassort');
    if (absent && a.detecteurs.has('D5')) a.types.add('mie.demande_exprimee');
    if (absent && a.detecteurs.has('D1')) a.types.add('mie.recherche_sans_produit');
    if (absent && a.detecteurs.has('D2') && !a.types.size) a.types.add('mie.recherche_sans_produit');
    if (match === 'oui' && a.detecteurs.has('D2')) a.types.add('mie.progression');
    // SEO : la fiche existe mais Google la place en deuxième page.
    const pos = Number(position?.m13);
    if (match === 'oui' && res?.product_id && (gsc?.s13 || 0) >= r.seoImpressionsMin && pos >= 8 && pos <= 20) {
      a.detecteurs.add('SEO'); a.types.add('mie.seo_position');
    }
    // Contenu : intérêt culturel (recette, fête, tradition).
    if ((a.intentions.has('culturel') || res?.type === 'fete') && (gsc?.s13 || 0) >= r.d1ImpressionsMin) {
      a.detecteurs.add('CNT'); a.types.add('mie.contenu');
    }
    if (!a.types.size) continue;

    const type = Array.from(a.types).sort((x, y) => RANG_TYPE[y] - RANG_TYPE[x])[0];
    const produit = res?.product_id ? parId.get(res.product_id) : undefined;

    // Demande : plus haut centile pondéré par la fiabilité de la source, jamais une somme.
    let demande = 0;
    const parSource: Record<string, unknown> = {};
    for (const f of a.series) {
      const p = MESURE_PRINCIPALE[f.source];
      if (!p || f.mesure !== p.mesure) continue;
      demande = Math.max(demande, (centile.get(f) ?? 0) * p.fiabilite);
      parSource[f.source] = p.relative
        ? { mesure: f.mesure, moyenne_91j: f.m13 === null ? null : arrondi(Number(f.m13), 1), echelle: 'relative 0–100' }
        : { mesure: f.mesure, total_91j: arrondi(f.s13, 0), total_28j: arrondi(f.d4, 0) };
    }
    if (gsc) {
      const clics = a.series.find(f => f.source === 'gsc' && f.mesure === 'clics');
      parSource.gsc = { ...(parSource.gsc as object), clics_91j: clics ? arrondi(clics.s13, 0) : 0, position_moyenne: Number.isFinite(pos) ? arrondi(pos, 1) : null };
    }
    const niveau = demande >= 0.8 ? 'fort' : demande >= 0.5 ? 'moyen' : 'faible';

    // Valeur à 90 jours : estimation la plus haute parmi les sources, hypothèses écrites.
    const { marge, origine } = margeUnitaire(produit, mediane);
    const unites = Math.max(
      (gsc?.s13 || 0) * r.ctrCible * r.tauxConversion,
      sugg?.s13 || 0,
      (alertes?.s13 || 0) * 0.5,
      (principale(a, 'paniers_agregats')?.s13 || 0) * 0.25,
    );
    const valeur = marge === null ? 0 : arrondi(unites * marge);
    const n = sourcesActives.size;
    const confidence = n >= 3 ? 0.8 : n === 2 ? 0.6 : 0.4;
    const intention: Intention = a.intentions.has('achat') || sugg || alertes ? 'achat'
      : a.intentions.has('culturel') || res?.type === 'fete' ? 'culturel' : 'popularite';
    const evolution = [...a.evolutions].sort((x, y) => (y.recent ?? y.annuel ?? 99) - (x.recent ?? x.annuel ?? 99))[0] ?? null;
    const libelle = a.libelle;

    const o: OpportuniteMie = {
      engine: 'MIE',
      type,
      subject_type: produit ? 'product' : 'query',
      subject_ref: produit ? produit.id : a.cle,
      dedupe_key: `mie:${a.cle}`,
      title: TITRES[type](libelle, res),
      signals: {
        sujet: libelle,
        cle: a.cle,
        sources: Array.from(sourcesActives).sort(),
        detecteurs: Array.from(a.detecteurs).sort(),
        intention,
        demande: { niveau, centile: arrondi(demande), par_source: parSource },
        evolution,
        concurrence: null,
        saisonnalite: null,
        confiance: n >= 3 ? 'forte' : n === 2 ? 'moyenne' : 'faible',
        rentabilite: {
          marge_unitaire_eur: marge, origine_marge: origine, unites_90j: arrondi(unites, 1), valeur_90j_eur: valeur,
          hypotheses: `visites = impressions × ${r.ctrCible} ; achats = visites × ${r.tauxConversion} ; 1 unité par suggestion ; 0,5 par alerte de stock ; 0,25 par ajout au panier`,
        },
        catalogue: { correspondance: match, type: res?.type ?? null, product_id: res?.product_id ?? null, produit: res?.produit_nom ?? null, score: res?.score ?? null },
        action_recommandee: action(type, libelle, a, res),
        verifie_le: e.verifieLe,
        periode: { jusqu_au: e.ref, fenetre_jours: 91 },
      },
      value_90d_eur: valeur,
      cost_eur: 0,
      confidence,
      data_quality: gsc ? 0.7 : 0.6,
      risk: 'R1',
      expires_at: new Date(Date.parse(e.ref + 'T00:00:00Z') + 35 * 86_400_000).toISOString(),
    };
    sorties.push(o);
  }

  // Les plus prioritaires d'abord, dans la limite du réglage.
  return sorties
    .map(o => ({ o, s: scorePriorite(o) + RANG_TYPE[o.type] * 1e-6 + Number((o.signals as any).demande.centile) * 1e-7 }))
    .sort((x, y) => y.s - x.s)
    .slice(0, r.maxOpportunites)
    .map(x => x.o);
}

const TITRES: Record<TypeOpportunite, (libelle: string, res?: Resolution) => string> = {
  'mie.reassort': (l, res) => `Demande sur « ${res?.produit_nom || l} », ${res?.catalog_match === 'masque' ? 'masqué' : 'épuisé'} : réassort`,
  'mie.demande_exprimee': l => `Demandé par des clients, absent du catalogue : « ${l} »`,
  'mie.recherche_sans_produit': (l, res) => res?.catalog_match === 'partiel'
    ? `Recherché, correspondance incertaine : « ${l} »`
    : `Recherché, absent du catalogue : « ${l} »`,
  'mie.progression': l => `En forte progression : « ${l} »`,
  'mie.seo_position': l => `Page en deuxième page de Google : « ${l} »`,
  'mie.contenu': l => `Sujet culturel recherché : « ${l} »`,
};

/** Rapprochement des produits indisponibles, pour les tests et l'écran. */
export const estIndisponible = (p: ProduitCatalogue) => etatProduit(p) !== 'oui';
