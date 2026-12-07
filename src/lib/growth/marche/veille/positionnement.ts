import type { NouvelleOpportunite } from '../../types';
import { mediane, versX90 } from '../concurrence';
import { normaliserSujet } from '../normaliser';
import { prixAuKiloLitre, type Quantite } from './quantite';

/* ═══════════════════════════════════════════════════════════════
   POSITIONNEMENT CONCURRENTIEL, PAR PRODUIT DU CATALOGUE (quotidien)

   Pour chaque produit qui a au moins un relevé récent d'un concurrent
   validé : notre prix, notre prix livré, notre prix au kilo, ceux du
   marché, notre rang, notre marge (réelle C06 si Supply la fournit,
   sinon estimée sur le coût d'achat) et la marge de manœuvre.

   Base de comparaison :
   - formats différents (± 10 %) : prix au kilo (ou au litre) ;
   - sinon, prix livré si les frais de port de tous les relevés sont
     connus ;
   - sinon, prix de l'article.

   Recommandations (niveau R2 pour un prix : décision du titulaire,
   JAMAIS appliquées ; rien n'écrit dans public.products) :
   - hausse possible : nettement moins cher que le marché, au moins deux
     relevés en stock ; hausse plafonnée (X % ou un cran x,90) et toujours
     sous le médian ;
   - baisse possible : nettement plus cher que le prix HABITUEL du marché
     (une promotion temporaire ne compte pas), et seulement au-dessus du
     plancher de marge ;
   - différenciation : seuls (ou presque) à l'avoir en stock.
   L'objectif est la rentabilité, pas d'être le moins cher : chaque
   proposition chiffre son effet à volume constant et le volume qu'il
   faudrait perdre (ou gagner) pour l'annuler.
   ═══════════════════════════════════════════════════════════════ */

/** quantite : base du prix à l'unité calculée par la base (src/lib/quantites.ts) ;
 *  null pour un lot de produits différents, un poids approximatif ou illisible. */
export type ProduitVeille = { id: string; nom: string; prix: number; prix_base: number; cout: number | null; quantite: Quantite | null; en_stock: boolean };
export type ReleveVeille = {
  competitor_code: string; competitor_nom: string; role: 'concurrent' | 'reference_prix' | 'enseigne_suedoise'; valide: boolean; actif: boolean;
  type: 'produit' | 'promotion';
  product_id: string; observe_le: string; prix_eur: number | null; prix_barre_eur: number | null; disponible: boolean | null;
  quantite_nette: number | null; unite_nette: 'g' | 'ml' | null; frais_livraison_eur: number | null; seuil_livraison_eur: number | null;
  origine: string; url: string | null;
};
export type LivraisonConnue = { frais: number | null; seuil: number | null };
/** growth.mie_veille_economie_v2 (121) : lignes C06 calculables (réelles ou estimées), dont réellement constatées. */
export type EconomieProduit = { unites: number; lignes_c06: number; lignes_realisees: number; recette_minor: number; contribution_minor: number };
export type ReferenceGoogle = { reference: number | null; suggere: number | null; effets: unknown };

export type ReglagesVeille = {
  jours: number; variationPct: number; hausseEcartPct: number; hausseMaxPct: number; sousMedianePct: number;
  ruptureMin: number; c06LignesMin: number; baisseEcartPct: number; margeMinPct: number;
};
export const REGLAGES_VEILLE_DEFAUT: ReglagesVeille = {
  jours: 30, variationPct: 3, hausseEcartPct: 10, hausseMaxPct: 8, sousMedianePct: 3, ruptureMin: 2, c06LignesMin: 5, baisseEcartPct: 15, margeMinPct: 25,
};

export function reglagesVeille(r: Record<string, any>): ReglagesVeille {
  const n = (k: string, d: number, min: number, max: number) => {
    const v = Number(r[k]);
    return Number.isFinite(v) && v >= min && v <= max ? v : d;
  };
  const D = REGLAGES_VEILLE_DEFAUT;
  return {
    jours: n('mie.veille_jours', D.jours, 3, 120), variationPct: n('mie.veille_variation_pct', D.variationPct, 0.5, 50),
    hausseEcartPct: n('mie.veille_hausse_ecart_pct', D.hausseEcartPct, 1, 60), hausseMaxPct: n('mie.veille_hausse_max_pct', D.hausseMaxPct, 1, 30),
    sousMedianePct: n('mie.veille_sous_mediane_pct', D.sousMedianePct, 0, 30), ruptureMin: n('mie.veille_rupture_min', D.ruptureMin, 1, 10),
    c06LignesMin: n('mie.veille_c06_lignes_min', D.c06LignesMin, 1, 1000),
    // Repris de M3 : seuil d'écart et marge minimale pour proposer une baisse.
    baisseEcartPct: n('mie.d8_ecart_pct', D.baisseEcartPct, 1, 100), margeMinPct: n('mie.d8_marge_min_pct', D.margeMinPct, 0, 90),
  };
}

export type Position = {
  product_id: string; notre_prix_eur: number; notre_livre_eur: number; notre_prix_kg_l: number | null; en_stock: boolean;
  concurrents: number; concurrents_en_stock: number; livre_min_eur: number | null; livre_median_eur: number | null; livre_max_eur: number | null;
  prix_kg_l_median: number | null; base_comparaison: 'prix_livre' | 'prix_article' | 'prix_au_kilo' | 'aucune'; rang: number | null;
  position: 'moins_cher' | 'dans_le_marche' | 'plus_cher' | 'seul_en_stock' | 'sans_comparaison'; ecart_median_pct: number | null;
  marge_unitaire_eur: number | null; marge_pct: number | null; marge_source: 'reelle_c06' | 'estimee_c06' | 'estimee_cout_achat' | 'inconnue';
  plancher_eur: number | null; prix_propose_eur: number | null;
  recommandation: 'hausse_possible' | 'baisse_possible' | 'maintenir' | 'differenciation' | 'a_documenter';
  unites_90j: number; effet_90j_eur: number | null; seuil_volume_pct: number | null; details: Record<string, unknown>;
};

export type EntreeVeille = {
  jour: string; verifieLe: string;
  produits: ProduitVeille[]; releves: ReleveVeille[];
  livraisons: Map<string, LivraisonConnue>;
  economie: Map<string, EconomieProduit>;
  google: Map<string, ReferenceGoogle>;
  port: { cout: number; franco: number };
  reglages: ReglagesVeille;
};

const arr = (x: number) => Math.round(x * 100) / 100;
const arr1 = (x: number) => Math.round(x * 10) / 10;
const ajouter = (jour: string, n: number) => new Date(Date.parse(jour + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
const eurFr = (x: number) => x.toLocaleString('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
const pct = (x: number) => `${x > 0 ? '+' : ''}${x.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %`;

function livre(prix: number, frais: number | null, seuil: number | null): number | null {
  if (frais === null) return null;
  return arr(prix + (seuil !== null && prix >= seuil ? 0 : frais));
}

type Calcule = { position: Position; opportunites: NouvelleOpportunite[] };

/**
 * Marge unitaire au prix actuel : contribution C06 de Supply si assez de lignes
 * calculables (« réelle » seulement si toutes sont constatées, sinon « estimée »),
 * sinon prix − coût d'achat. Comparée à prix − coût, la C06 compte en plus transport,
 * frais de paiement, cotisations et forfaits ; mais ses hypothèses provisoires (temps
 * du titulaire non compté, aucun autre coût variable) peuvent la rendre optimiste.
 */
export function margeProduit(p: ProduitVeille, eco: EconomieProduit | undefined, r: ReglagesVeille) {
  if (eco && eco.lignes_c06 >= r.c06LignesMin && eco.recette_minor > 0) {
    const taux = eco.contribution_minor / eco.recette_minor;
    const source = eco.lignes_realisees >= eco.lignes_c06 ? 'reelle_c06' as const : 'estimee_c06' as const;
    return { marge: arr(p.prix * taux), source, taux };
  }
  if (p.cout !== null && p.cout > 0) return { marge: arr(p.prix - p.cout), source: 'estimee_cout_achat' as const, taux: (p.prix - p.cout) / p.prix };
  return { marge: null, source: 'inconnue' as const, taux: null };
}

export function positionner(e: EntreeVeille): Calcule[] {
  const r = e.reglages;
  const depuis = ajouter(e.jour, -r.jours);
  const parProduit = new Map<string, ReleveVeille[]>();
  for (const x of e.releves) {
    // Concurrents validés et actifs seulement ; une enseigne suédoise n'est pas un prix du marché français.
    if (!x.valide || !x.actif || x.role === 'enseigne_suedoise' || !x.product_id || x.observe_le < depuis || x.observe_le > e.jour) continue;
    if (x.prix_eur === null || !(x.prix_eur > 0)) continue;
    const l = parProduit.get(x.product_id) || [];
    l.push(x);
    parProduit.set(x.product_id, l);
  }
  const sorties: Calcule[] = [];
  for (const p of e.produits) {
    const brut = parProduit.get(p.id);
    if (!brut?.length || !(p.prix > 0)) continue;
    // Dernier relevé par concurrent ; le même jour, la promotion prime (c'est le prix payé ce jour-là).
    const dernier = new Map<string, ReleveVeille>();
    const rangType = (x: ReleveVeille) => (x.type === 'promotion' ? 1 : 0);
    for (const x of brut.sort((a, b) => a.observe_le.localeCompare(b.observe_le) || rangType(a) - rangType(b))) dernier.set(x.competitor_code, x);
    const releves = Array.from(dernier.values());
    const enStock = releves.filter(x => x.disponible !== false);
    const ruptures = releves.filter(x => x.disponible === false && x.role === 'concurrent');

    // Une seule méthode (fiche, Merchant, Supply) : plus de lecture du nom du produit.
    const notreQ: Quantite | null = p.quantite;
    const notreLivre = arr(p.prix + (p.prix >= e.port.franco ? 0 : e.port.cout));
    const notreKg = prixAuKiloLitre(p.prix, notreQ);
    const livraisonDe = (x: ReleveVeille): LivraisonConnue => {
      const l = e.livraisons.get(x.competitor_code);
      return { frais: x.frais_livraison_eur ?? l?.frais ?? null, seuil: x.seuil_livraison_eur ?? l?.seuil ?? null };
    };
    const livres = releves.map(x => { const l = livraisonDe(x); return livre(x.prix_eur!, l.frais, l.seuil); });
    const kgDe = (x: ReleveVeille) => (x.quantite_nette && x.unite_nette && notreQ && x.unite_nette === notreQ.unite ? arr(x.prix_eur! * 1000 / x.quantite_nette) : null);
    const formatsDifferents = !!notreQ && releves.some(x => x.quantite_nette && x.unite_nette === notreQ.unite && Math.abs(x.quantite_nette / notreQ.quantite - 1) > 0.1);

    // Mesures comparées (nous / eux), avec le prix habituel (hors promotion) pour la baisse.
    // prixPour : prix de l'article chez nous qui donnerait la mesure m (cible d'une proposition).
    let base: Position['base_comparaison'];
    let nous: number | null;
    let mesure: (x: ReleveVeille, i: number) => number | null;
    let habituel: (x: ReleveVeille, i: number) => number | null;
    let prixPour: (m: number) => number;
    // Prix habituel : le prix barré d'une promotion ; une promotion sans prix barré n'en dit rien.
    const regulier = (x: ReleveVeille): number | null => (x.prix_barre_eur !== null && x.prix_barre_eur > x.prix_eur! ? x.prix_barre_eur
      : x.type === 'promotion' ? null : x.prix_eur!);
    const portNous = p.prix >= e.port.franco ? 0 : e.port.cout;
    if (formatsDifferents) {
      base = notreKg !== null ? 'prix_au_kilo' : 'aucune';
      nous = notreKg;
      mesure = x => kgDe(x);
      habituel = x => { const v = regulier(x); return kgDe(x) === null || v === null ? null : arr(v * 1000 / x.quantite_nette!); };
      prixPour = m => (notreQ ? m * notreQ.quantite / 1000 : p.prix);
    } else if (livres.every(v => v !== null)) {
      base = 'prix_livre';
      nous = notreLivre;
      mesure = (_x, i) => livres[i];
      habituel = (x) => { const v = regulier(x); const l = livraisonDe(x); return v === null ? null : livre(v, l.frais, l.seuil); };
      prixPour = m => m - portNous;
    } else {
      base = 'prix_article';
      nous = p.prix;
      mesure = x => x.prix_eur;
      habituel = x => regulier(x);
      prixPour = m => m;
    }
    const index = new Map(releves.map((x, i) => [x, i]));
    const valeurs = enStock.map(x => mesure(x, index.get(x)!)).filter((v): v is number => v !== null && v > 0);
    const habituels = enStock.map(x => habituel(x, index.get(x)!)).filter((v): v is number => v !== null && v > 0);
    const med = mediane(valeurs);
    const medHabituel = mediane(habituels);
    const livresConnus = enStock.map(x => livres[index.get(x)!]).filter((v): v is number => v !== null);

    const { marge, source, taux } = margeProduit(p, e.economie.get(p.id), r);
    const eco = e.economie.get(p.id);
    const unites = arr1(eco?.unites ?? 0);
    const plancher = p.cout !== null && p.cout > 0 ? arr(p.cout / (1 - r.margeMinPct / 100)) : null;

    let position: Position['position'];
    let ecart: number | null = null;
    let rang: number | null = null;
    if (nous === null || base === 'aucune') position = 'sans_comparaison';
    else if (!valeurs.length) position = p.en_stock && ruptures.length ? 'seul_en_stock' : 'sans_comparaison';
    else {
      ecart = arr1((nous / med! - 1) * 100);
      rang = 1 + valeurs.filter(v => v < nous! - 1e-9).length;
      position = ecart <= -5 ? 'moins_cher' : ecart >= 5 ? 'plus_cher' : 'dans_le_marche';
    }

    let recommandation: Position['recommandation'] = position === 'sans_comparaison' ? 'a_documenter' : 'maintenir';
    let propose: number | null = null;
    let effet: number | null = null;
    let seuilVolume: number | null = null;
    let margeApresBaisse: number | null = null;
    const motifs: string[] = [];
    const differencie = p.en_stock && ruptures.length >= r.ruptureMin && enStock.filter(x => x.role === 'concurrent').length <= 1;

    if (position === 'seul_en_stock' || differencie) {
      recommandation = 'differenciation';
      motifs.push(`${ruptures.length} concurrent${ruptures.length > 1 ? 's' : ''} en rupture`);
    } else if (position === 'moins_cher' && ecart !== null && ecart <= -r.hausseEcartPct && valeurs.length >= 2) {
      // Hausse plafonnée à hausseMaxPct, ou d'un cran de prix (x,90 suivant) quand ce pourcentage n'y
      // suffit pas (4,90 → 5,90) ; toujours au moins sousMedianePct sous le médian (dans la base comparée).
      const plafond = Math.max(p.prix * (1 + r.hausseMaxPct / 100), versX90(p.prix + 1));
      const cible = versX90(Math.min(plafond, prixPour(med! * (1 - r.sousMedianePct / 100))));
      if (cible > p.prix) {
        recommandation = 'hausse_possible';
        propose = cible;
        const delta = arr(cible - p.prix);
        effet = arr(delta * unites);
        if (marge !== null && marge + delta > 0) seuilVolume = arr1((delta / (marge + delta)) * 100);
        motifs.push(`${pct(ecart)} sous le médian (${valeurs.length} relevés en stock)`);
      }
    } else if (position === 'plus_cher' && medHabituel !== null && nous! > medHabituel * (1 + r.baisseEcartPct / 100)) {
      const cible = versX90(prixPour(medHabituel));
      if (plancher !== null && cible >= plancher && cible < p.prix && marge !== null) {
        const delta = arr(p.prix - cible);
        const margeApres = arr(marge - delta);
        if (margeApres > 0) {
          recommandation = 'baisse_possible';
          propose = cible;
          margeApresBaisse = margeApres;
          effet = arr(-delta * unites);
          seuilVolume = arr1((delta / margeApres) * 100);
          motifs.push(`${pct(arr1((nous! / medHabituel - 1) * 100))} au-dessus du prix habituel médian`);
        }
      } else {
        motifs.push(plancher === null ? 'alignement non chiffrable : coût d’achat inconnu' : 'alignement impossible au-dessus du plancher de marge : justifier le prix (origine, fraîcheur, service)');
      }
    }

    const google = e.google.get(p.id);
    const position_: Position = {
      product_id: p.id, notre_prix_eur: arr(p.prix), notre_livre_eur: notreLivre, notre_prix_kg_l: notreKg, en_stock: p.en_stock,
      concurrents: releves.length, concurrents_en_stock: enStock.length,
      livre_min_eur: livresConnus.length ? Math.min(...livresConnus) : null, livre_median_eur: mediane(livresConnus) === null ? null : arr(mediane(livresConnus)!),
      livre_max_eur: livresConnus.length ? Math.max(...livresConnus) : null,
      prix_kg_l_median: (() => { const k = enStock.map(kgDe).filter((v): v is number => v !== null); return k.length ? arr(mediane(k)!) : null; })(),
      base_comparaison: base, rang, position, ecart_median_pct: ecart,
      marge_unitaire_eur: marge, marge_pct: marge === null ? null : arr1((marge / p.prix) * 100), marge_source: source,
      plancher_eur: plancher, prix_propose_eur: propose, recommandation, unites_90j: unites, effet_90j_eur: effet, seuil_volume_pct: seuilVolume,
      details: {
        prix_catalogue: arr(p.prix_base), remise_active: arr(p.prix_base) !== arr(p.prix), quantite: notreQ, port: e.port,
        median: med === null ? null : arr(med), median_habituel: medHabituel === null ? null : arr(medHabituel), motifs,
        marge_apres_eur: propose === null || marge === null ? null : margeApresBaisse ?? arr(marge + (propose - p.prix)),
        taux_contribution: taux === null ? null : Math.round(taux * 1000) / 1000, lignes_c06: eco?.lignes_c06 ?? 0,
        google: google ?? null,
        releves: releves.map((x, i) => ({
          concurrent: x.competitor_code, nom: x.competitor_nom, role: x.role, observe_le: x.observe_le, prix_eur: x.prix_eur, prix_barre_eur: x.prix_barre_eur,
          livre_eur: livres[i], prix_kg_l: kgDe(x), disponible: x.disponible, origine: x.origine, url: x.url,
        })),
      },
    };
    sorties.push({ position: position_, opportunites: opportunitesDe(e, p, position_, ruptures, enStock) });
  }
  return sorties;
}

function opportunitesDe(e: EntreeVeille, p: ProduitVeille, x: Position, ruptures: ReleveVeille[], enStock: ReleveVeille[]): NouvelleOpportunite[] {
  const cle = normaliserSujet(p.nom).cle || p.id;
  const preuves = { base: x.base_comparaison, position: x.position, rang: x.rang, ecart_median_pct: x.ecart_median_pct, releves: (x.details as any).releves };
  const commun = (type: string, cleOpp: string, titre: string, action: string, o: Partial<NouvelleOpportunite> & { signaux?: Record<string, unknown>; jours: number; margeUnitaire?: number | null }): NouvelleOpportunite => ({
    engine: 'MIE', type, subject_type: 'product', subject_ref: p.id, dedupe_key: `mie:${cleOpp}`, title: titre,
    signals: {
      sujet: p.nom, cle: cleOpp, sujet_cle: cle, sources: ['veille_concurrentielle'], detecteurs: ['V1'], intention: 'achat',
      demande: { niveau: 'inconnu' }, concurrence: preuves,
      rentabilite: { marge_unitaire_eur: o.margeUnitaire !== undefined ? o.margeUnitaire : x.marge_unitaire_eur, origine_marge: x.marge_source, unites_90j: x.unites_90j, valeur_90j_eur: Math.max(0, x.effet_90j_eur ?? 0), hypotheses: 'Volume des 90 derniers jours (commandes en ligne payées), supposé constant.' },
      catalogue: { correspondance: 'oui', product_id: p.id, produit: p.nom },
      action_recommandee: action, verifie_le: e.verifieLe, periode: { jusqu_au: e.jour, fenetre_jours: e.reglages.jours },
      ...(o.signaux || {}),
    },
    value_90d_eur: o.value_90d_eur ?? 0, cost_eur: 0, confidence: o.confidence ?? 0.6, data_quality: 0.7, risk: o.risk ?? 'R1',
    expires_at: new Date(Date.parse(ajouter(e.jour, o.jours) + 'T00:00:00Z')).toISOString(),
  });
  const out: NouvelleOpportunite[] = [];
  const conf = enStock.length >= 3 ? 0.8 : enStock.length === 2 ? 0.6 : 0.4;
  if ((x.recommandation === 'hausse_possible' || x.recommandation === 'baisse_possible') && x.prix_propose_eur !== null) {
    const hausse = x.recommandation === 'hausse_possible';
    const delta = arr(x.prix_propose_eur - x.notre_prix_eur);
    const margeApres: number | null = (x.details as any).marge_apres_eur ?? null;
    out.push(commun('mie.ecart_prix', `prix ${cle}`,
      hausse ? `Hausse possible de ${eurFr(delta)} : « ${p.nom} »` : `Prix ${Math.round(x.ecart_median_pct ?? 0)} % au-dessus du marché : « ${p.nom} »`,
      `Proposition de prix, à décider par le titulaire (jamais appliquée seule) : ${eurFr(x.notre_prix_eur)} → ${eurFr(x.prix_propose_eur)}. `
        + (margeApres === null ? '' : `Marge unitaire au prix proposé : ${eurFr(margeApres)}. `)
        + `Effet à volume constant sur 90 jours : ${x.effet_90j_eur === null ? 'non chiffré' : eurFr(x.effet_90j_eur)}. `
        + (x.seuil_volume_pct === null ? '' : hausse
          ? `La hausse reste rentable tant que le volume baisse de moins de ${x.seuil_volume_pct.toLocaleString('fr-FR')} %.`
          : `La baisse n’est rentable que si le volume augmente d’au moins ${x.seuil_volume_pct.toLocaleString('fr-FR')} %.`),
      { risk: 'R2', confidence: conf, value_90d_eur: Math.max(0, x.effet_90j_eur ?? 0), jours: 21, margeUnitaire: margeApres,
        signaux: { prix: {
          actuel: x.notre_prix_eur, propose: x.prix_propose_eur, sens: hausse ? 'hausse' : 'baisse', effet_90j_eur: x.effet_90j_eur,
          seuil_volume_pct: x.seuil_volume_pct, plancher_eur: x.plancher_eur, base: x.base_comparaison,
          marge_apres_eur: (x.details as any).marge_apres_eur ?? null, median: (x.details as any).median, median_habituel: (x.details as any).median_habituel,
        } } }));
  }
  if (ruptures.length >= e.reglages.ruptureMin) {
    const noms = ruptures.map(r => r.competitor_nom).join(', ');
    out.push(commun('mie.rupture_concurrents', `rupture ${cle}`, `${ruptures.length} concurrents en rupture : « ${p.nom} »`,
      p.en_stock
        ? `Sécuriser le stock de « ${p.nom} » : ${noms} en rupture. Vérifier la couverture avant la prochaine tournée.`
        : `Réassort à étudier : « ${p.nom} » est en rupture chez ${noms} et chez nous ; la demande se reporte ailleurs.`,
      { confidence: ruptures.length >= 3 ? 0.8 : 0.6, jours: 10, signaux: { ruptures: ruptures.map(r => ({ concurrent: r.competitor_code, nom: r.competitor_nom, observe_le: r.observe_le })) } }));
  }
  if (x.recommandation === 'differenciation' && p.en_stock) {
    out.push(commun('mie.exclusivite', `exclusivite ${cle}`, `Encore disponible ici, en rupture ailleurs : « ${p.nom} »`,
      `Mettre en avant « ${p.nom} » (encore en stock) tant que les concurrents sont en rupture. Ne pas baisser le prix.`,
      { confidence: 0.6, jours: 10, signaux: { marketing: { argument: 'Disponible et expédié rapidement', canaux: ['google_shopping', 'newsletter', 'accueil'] } } }));
  }
  if (x.position === 'moins_cher' && x.ecart_median_pct !== null && enStock.length >= 2 && (x.base_comparaison === 'prix_livre' || x.base_comparaison === 'prix_au_kilo')) {
    out.push(commun('mie.avantage_prix', `avantage ${cle}`, `${Math.abs(Math.round(x.ecart_median_pct))} % moins cher ${x.base_comparaison === 'prix_livre' ? 'livré' : 'au kilo'} : « ${p.nom} »`,
      `Argument possible : « ${p.nom} » ${Math.abs(Math.round(x.ecart_median_pct))} % sous le prix ${x.base_comparaison === 'prix_livre' ? 'livré' : 'au kilo'} médian observé (${enStock.length} relevés). `
        + 'Publicité comparative : vérifier relevés et formulation avant toute mention publique (art. L122-1 du Code de la consommation).',
      { confidence: conf, jours: 14, signaux: { marketing: { argument: `Prix ${x.base_comparaison === 'prix_livre' ? 'livré' : 'au kilo'} inférieur au marché`, canaux: ['google_shopping', 'fiche_produit'] } } }));
  }
  return out;
}

/* ─── Événements → alertes marketing (promotions concurrentes) ───── */

export type EvenementVeille = {
  competitor_code: string; competitor_nom: string; sujet_cle: string; product_id: string | null; libelle: string;
  observe_le: string; evenement: string; prix_avant: number | null; prix_apres: number | null; variation_pct: number | null; url: string | null;
};

export function alertesEvenements(jour: string, verifieLe: string, evenements: EvenementVeille[], produits: Map<string, ProduitVeille>): NouvelleOpportunite[] {
  const out: NouvelleOpportunite[] = [];
  for (const ev of evenements) {
    if (ev.evenement !== 'debut_promotion' || !ev.product_id) continue;
    const p = produits.get(ev.product_id);
    if (!p) continue;
    const cle = `promo ${ev.competitor_code} ${normaliserSujet(p.nom).cle || p.id}`;
    out.push({
      engine: 'MIE', type: 'mie.promo_concurrente', subject_type: 'product', subject_ref: p.id, dedupe_key: `mie:${cle}`,
      title: `${ev.competitor_nom} en promotion sur « ${p.nom} »`,
      signals: {
        sujet: p.nom, cle, sujet_cle: normaliserSujet(p.nom).cle, sources: ['veille_concurrentielle'], detecteurs: ['V2'], intention: 'achat',
        demande: { niveau: 'inconnu' }, concurrence: { evenement: ev },
        rentabilite: { marge_unitaire_eur: null, origine_marge: 'inconnue', unites_90j: 0, valeur_90j_eur: 0, hypotheses: 'Alerte : aucune valeur estimée.' },
        catalogue: { correspondance: 'oui', product_id: p.id, produit: p.nom },
        marketing: { argument: 'Surveiller, ne pas s’aligner sur une promotion temporaire', canaux: [] },
        action_recommandee: `${ev.competitor_nom} propose « ${ev.libelle} » à ${ev.prix_apres === null ? '?' : eurFr(ev.prix_apres)}${ev.prix_avant ? ` (avant ${eurFr(ev.prix_avant)})` : ''}. Ne pas aligner notre prix ; surveiller nos ventes de « ${p.nom} » et, si besoin, répondre par un argument (disponibilité, fraîcheur, lot) plutôt que par le prix.`,
        verifie_le: verifieLe, periode: { jusqu_au: jour, fenetre_jours: 2 },
      },
      value_90d_eur: 0, cost_eur: 0, confidence: 0.6, data_quality: 0.7, risk: 'R1',
      expires_at: new Date(Date.parse(ajouter(jour, 10) + 'T00:00:00Z')).toISOString(),
    });
  }
  return out;
}
