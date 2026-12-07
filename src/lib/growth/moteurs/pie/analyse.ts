import { developper, type Lots } from '@/lib/lots';
import { categoriser } from '@/lib/mouvements';
import { effectiveUnitPrice, resolveDiscount, type DiscountFields } from '@/lib/product-price';
import { affinites as calculerAffinites, type Affinite } from './affinites';
import { ajouterJours, arrondi, ecartJours, type Motif, type ReglagesPie } from './commun';
import { facteurMoyen, prevoirHebdo, quantile, type Loi, type PrevisionHebdo } from './prevision';
import { analyserPeremption, couverture, plafondPeremption, quantiteACommander, rotation, type LotDluo, type Peremption, type Quantite } from './quantites';
import { debutProduit, episodes as trouverEpisodes, reconcilier, rejouer, serieHebdo, tauxGlobal, ventesPerdues, type Mouvements, type VentePerdue } from './ruptures';
import { age, scorer, type EntreeScore, type Score } from './score';
import { grouper, optimiser, type Candidat, type Exclu, type LigneReassort } from './optimisation';

/* ═══════════════════════════════════════════════════════════════
   PIE — ANALYSE COMPLÈTE, SANS ACCÈS AUX DONNÉES

   Reçoit les données déjà lues (donnees.ts) et produit, pour chaque
   produit suivi en stock : épisodes de rupture et ventes perdues,
   prévision, couverture, rotation, péremption, marge, quantité
   recommandée ; puis la liste de tournée sous budget, les scores et les
   associations. Pur : vérifiable hors ligne sur un instantané.

   Périmètre : produits suivis en stock, hors box (une box n'a pas de
   stock propre, ses ventes sont développées en sachets comme dans
   velocity.ts), actifs ou masqués par le déclencheur de rupture
   (étiquette « masque-rupture »). Un produit retiré à la main (inactif
   sans cette étiquette) n'est ni en rupture ni à racheter.
   ═══════════════════════════════════════════════════════════════ */

export const ETIQUETTE_MASQUE = 'masque-rupture';
/** Catégories du journal de stock qui ne sont ni des ventes ni des réceptions. */
const AJUSTEMENTS = new Set(['inventaire', 'controle', 'remplacement']);

export type ProduitPie = DiscountFields & {
  id: string;
  nom: string;
  nom_sv?: string | null;
  /** Prix de vente TTC du catalogue. */
  prix: number;
  /** Coût de revient unitaire (products.cost_price, port réparti compris). */
  cout: number | null;
  stock: number;
  reserve: number;
  track_stock: boolean;
  is_active: boolean;
  tags: string[];
  categorie_id?: string | null;
  frais?: boolean;
  pickup_only?: boolean;
  preorder?: boolean;
  pack: number;
  bundle: boolean;
  created_at?: string | null;
};
export type CategoriePie = DiscountFields & { id: string; slug: string; nom: string };
export type CommandePie = { id: string; jour: string; lignes: Array<{ product_id?: string | null; qty?: number | string | null }>; client?: string | null };
export type ReceptionPie = { jour: string; lignes: Array<{ product_id?: string | null; qty?: number | string | null }> };
export type AjustementPie = { jour: string; product_id: string; delta: number; reason: string | null };
export type SourcePie = { fournisseur_id: string; cout: number | null; pack: number | null; habituel: boolean; fois: number };
export type FournisseurPie = { id: string; nom: string; delai: number | null };
export type ExternesPie = NonNullable<EntreeScore['externes']>;

export type DonneesPie = {
  aujourdhui: string;
  produits: ProduitPie[];
  categories: CategoriePie[];
  commandes: CommandePie[];
  receptions: ReceptionPie[];
  ajustements: AjustementPie[];
  compositions: Lots;
  enRoute: Record<string, number>;
  sources: Record<string, SourcePie[]>;
  fournisseurs: FournisseurPie[];
  /** product_velocity.weekly, repli quand l'historique rejoué est trop court. */
  velocites: Record<string, number>;
  alertes: Record<string, number>;
  lotsDluo: Record<string, LotDluo[]>;
  /** Données Google (G01) par produit, absentes en G02. */
  externes?: Record<string, ExternesPie>;
  /** Contribution unitaire par produit (contrat C06, Conversion Engine), absente en G02. */
  contributions?: Record<string, number>;
};

export type PrevisionProduit = PrevisionHebdo & {
  taux_jour: number;
  horizon_jours: number;
  facteur_saison: number;
  moyenne_horizon: number;
  p90_horizon: number;
  loi: Loi;
};

export type AnalyseProduit = {
  id: string;
  nom: string;
  nom_sv: string | null;
  rayon: string;
  masque: boolean;
  disponible: number;
  en_route: number;
  position: number;
  prix_ht: number;
  marge_unit: number | null;
  source_marge: 'cout' | 'C06' | null;
  cout_manquant: boolean;
  fiabilite_historique: number;
  ajustement_episode: 'aucun' | 'ecarte' | 'ouvert';
  prevision: PrevisionProduit;
  couverture: number | null;
  rotation_90j: number | null;
  stock_moyen_90j: number;
  unites_90j: number;
  unites_90j_corrigees: number;
  derniere_vente: string | null;
  jours_depuis_vente: number | null;
  fournisseur_id: string | null;
  fournisseur: string;
  delai_jours: number;
  cout_achat: number | null;
  pack: number;
  pertes: VentePerdue[];
  rupture_en_cours: { debut: string; jours: number } | null;
  /** Manque à gagner par semaine de la rupture en cours (marge null = coût inconnu). */
  perte_semaine: { ca_eur: number; marge_eur: number | null };
  peremption: Peremption;
  quantite: Quantite;
  pourquoi: Motif[];
  risques: Motif[];
  acheteurs: number;
  racheteurs: number;
  cree_le: string | null;
};

export type ResultatPie = {
  aujourdhui: string;
  produits: AnalyseProduit[];
  reassort: {
    budget: number | null;
    fournisseur_id: string | null;
    lignes: LigneReassort[];
    groupes: ReturnType<typeof grouper>;
    exclus: Array<Exclu & { nom: string }>;
    total_eur: number;
    marge_attendue_eur: number;
  };
  scores: Score[];
  affinites: Affinite[];
};

const SANS_FOURNISSEUR = '—';

function choisirSource(sources: SourcePie[], filtre: string | null): SourcePie | null {
  if (filtre) return sources.find(s => s.fournisseur_id === filtre) || null;
  if (!sources.length) return null;
  return sources.slice().sort((a, b) =>
    Number(b.habituel) - Number(a.habituel)
    || ((a.cout && a.cout > 0 ? a.cout : Infinity) - (b.cout && b.cout > 0 ? b.cout : Infinity))
    || b.fois - a.fois
    || a.fournisseur_id.localeCompare(b.fournisseur_id))[0];
}

/**
 * Entrées (réceptions, ajustements d'inventaire positifs), sorties
 * (ajustements négatifs) et ventes (box développées) par produit et par
 * jour. Base unique du rejeu de stock : PIE et Supply (S01/S02) lisent
 * la même construction.
 */
export function mouvementsParProduit(d: Pick<DonneesPie, 'receptions' | 'ajustements' | 'commandes' | 'compositions'>): Record<string, Mouvements> {
  const mvt: Record<string, Mouvements> = {};
  const m = (id: string) => mvt[id] || (mvt[id] = { entrees: {}, sorties: {}, ventes: {} });
  const ajoute = (bac: Record<string, number>, j: string, q: number) => { bac[j] = (bac[j] || 0) + q; };
  for (const rec of d.receptions) {
    for (const l of rec.lignes || []) {
      const q = Number(l.qty) || 0;
      if (l.product_id && q > 0) ajoute(m(String(l.product_id)).entrees, rec.jour, q);
    }
  }
  for (const a of d.ajustements) {
    if (!a.product_id || !a.delta || !AJUSTEMENTS.has(categoriser(a.reason))) continue;
    if (a.delta > 0) ajoute(m(a.product_id).entrees, a.jour, a.delta);
    else ajoute(m(a.product_id).sorties, a.jour, -a.delta);
  }
  for (const o of d.commandes) {
    for (const l of developper(o.lignes || [], d.compositions)) {
      if (l.qty > 0) ajoute(m(l.product_id).ventes, o.jour, l.qty);
    }
  }
  return mvt;
}

export function analyser(d: DonneesPie, r: ReglagesPie, opts: { budget?: number | null; fournisseur?: string | null } = {}): ResultatPie {
  const auj = d.aujourdhui;
  const budget = opts.budget !== undefined ? opts.budget : r.budgetTournee;
  const filtreFournisseur = opts.fournisseur || null;
  const categories: Record<string, CategoriePie> = {};
  for (const c of d.categories) categories[c.id] = c;
  const fournisseurs: Record<string, FournisseurPie> = {};
  for (const f of d.fournisseurs) fournisseurs[f.id] = f;

  // ── Mouvements par produit ───────────────────────────────────
  const mvt = mouvementsParProduit(d);
  // Acheteurs par produit (réachat), sur les produits développés.
  const achatsParClient: Record<string, Record<string, number>> = {};
  for (const o of d.commandes) {
    for (const l of developper(o.lignes || [], d.compositions)) {
      if (o.client && l.qty > 0) {
        const c = achatsParClient[l.product_id] || (achatsParClient[l.product_id] = {});
        c[o.client] = (c[o.client] || 0) + 1;
      }
    }
  }

  const depuis90 = ajouterJours(auj, -89);
  const analyses: AnalyseProduit[] = [];

  for (const p of d.produits) {
    const masque = (p.tags || []).indexOf(ETIQUETTE_MASQUE) >= 0;
    if (!p.track_stock || p.bundle || (!p.is_active && !masque)) continue;

    const cat = p.categorie_id ? categories[p.categorie_id] : undefined;
    const etiquettes = (p.tags || []).concat(cat ? [cat.slug] : []);
    const mv = mvt[p.id] || { entrees: {}, sorties: {}, ventes: {} };
    const debut = debutProduit(mv);
    const rejeu = debut ? rejouer(mv, debut < auj ? debut : auj, auj) : { jours: [], fiabilite: 1 };

    const disponible = Math.round((Number(p.stock) || 0) - (Number(p.reserve) || 0));
    const enRoute = Math.max(0, Math.round(Number(d.enRoute[p.id]) || 0));
    const position = disponible + enRoute;

    // Prix HT (franchise en base : TVA 0 par défaut) et marge unitaire.
    const prixTtc = effectiveUnitPrice(p.prix, resolveDiscount(p, cat || null, auj), auj);
    const prixHt = arrondi(prixTtc / (1 + r.tvaVente), 4);
    const contribution = d.contributions?.[p.id];
    const coutConnu = p.cout !== null && Number(p.cout) > 0;
    const margeUnit = contribution !== undefined && contribution !== null ? Number(contribution)
      : coutConnu ? arrondi(prixHt - Number(p.cout), 4) : null;
    const sourceMarge: AnalyseProduit['source_marge'] = contribution !== undefined && contribution !== null ? 'C06' : coutConnu ? 'cout' : null;

    // Ventes et dernière vente.
    const joursVente = Object.keys(mv.ventes).filter(j => mv.ventes[j] > 0).sort();
    const derniereVente = joursVente.length ? joursVente[joursVente.length - 1] : null;
    const derniereEntree = Object.keys(mv.entrees).sort().pop() || null;
    let unites90 = 0;
    for (const j of joursVente) if (j >= depuis90) unites90 += mv.ventes[j];

    /* Rejeu peu fiable : du stock est entré par un chemin invisible, ses
       jours « sans stock » ne veulent rien dire et ne garder que les jours
       de vente diviserait les ventes par ces seuls jours. On retombe sur
       le calendrier (chaque jour compte), comme velocity.ts quand aucun
       jour n'est disponible : prudent mais réel. */
    const fiable = rejeu.fiabilite >= 0.8;
    let jours = fiable ? rejeu.jours : rejeu.jours.map(j => ({ ...j, dispo: true }));

    // Épisodes de rupture, réconciliés avec le stock réel.
    const bruts = fiable ? trouverEpisodes(jours) : [];
    const rec = p.preorder ? { episodes: [], ajuste: 'aucun' as const }
      : reconcilier(bruts, disponible, auj, derniereVente, derniereEntree);
    const ouvert = rec.episodes.length && rec.episodes[rec.episodes.length - 1].en_cours ? rec.episodes[rec.episodes.length - 1] : null;
    // L'épisode en cours retenu (stock réel) fait foi : ses jours ne comptent pas comme une demande nulle.
    if (ouvert) jours = jours.map(j => (j.jour >= ouvert.debut && !j.ventes ? { ...j, dispo: false } : j));
    const veloJour = (Number(d.velocites[p.id]) || 0) / 7;
    const pertes = ventesPerdues({
      episodes: rec.episodes, jours, aujourdhui: auj, fenetre: r.fenetrePertesJours,
      joursMin: r.joursDispoMin, substitution: r.substitution, prixHt, margeUnit, repliTauxJour: veloJour,
    });
    const pertes90 = ventesPerdues({
      episodes: rec.episodes, jours, aujourdhui: auj, fenetre: 90,
      joursMin: r.joursDispoMin, substitution: 0, prixHt, margeUnit, repliTauxJour: veloJour,
    });
    const unites90Corrigees = unites90 + pertes90.reduce((s, x) => s + x.unites, 0);
    const perteEnCours = pertes.find(x => x.en_cours);

    // Prévision sur la demande corrigée des ruptures.
    const serie = serieHebdo(jours, auj, r.semainesHistorique, debut);
    const g = tauxGlobal(jours);
    const repliHebdo = g.joursDispo >= r.joursDispoMin ? g.taux * 7 : (Number(d.velocites[p.id]) || 0);
    const ph = prevoirHebdo(serie.serie, r.alpha, repliHebdo);

    // Fournisseur, délai, conditionnement, coût d'achat.
    const src = choisirSource(d.sources[p.id] || [], filtreFournisseur);
    const f = src ? fournisseurs[src.fournisseur_id] : undefined;
    const delai = Number(f?.delai) > 0 ? Number(f?.delai) : r.delaiDefautJours;
    const pack = Math.max(1, Math.floor(Number(src?.pack) || Number(p.pack) || 1));
    const coutAchat = src && Number(src.cout) > 0 ? Number(src.cout) : coutConnu ? Number(p.cout) : null;

    const horizon = Math.round(delai + r.periodeRevueJours);
    const facteur = facteurMoyen(auj, horizon, r.saisons, etiquettes);
    const tauxJour = (ph.hebdo / 7) * facteur;
    const moyenneHorizon = tauxJour * horizon;
    const p90 = quantile(moyenneHorizon, ph.vmr, 0.9);

    // Rotation et stock moyen sur 90 jours (stock rejoué).
    const j90 = rejeu.jours.filter(j => j.jour >= depuis90);
    const stockMoyen = j90.length ? j90.reduce((s, j) => s + j.stock, 0) / j90.length : 0;

    // Péremption et quantité.
    const lots = d.lotsDluo[p.id] || [];
    const peremption = analyserPeremption(lots, Math.max(0, Number(p.stock) || 0), tauxJour, auj, r.margePeremptionJours);
    const plafond = plafondPeremption({ dureeVieJours: peremption.dureeVieJours, delaiJours: delai, marge: r.margePeremptionJours, tauxJour, position });
    const quantite = quantiteACommander({
      moyenne: moyenneHorizon, vmr: ph.vmr, service: r.niveauService, position, pack,
      besoinMin: r.besoinMinUnites, plafond,
    });

    const couv = couverture(disponible, enRoute, tauxJour);
    const pourquoi: Motif[] = [];
    if (ouvert && !p.preorder) pourquoi.push({ code: 'rupture_en_cours', jours: Math.max(1, ecartJours(ouvert.debut, auj) + 1) });
    if (couv !== null && couv < horizon) pourquoi.push({ code: 'couverture_courte', jours: couv, horizon });
    pourquoi.push({ code: 'prevision', moyenne: arrondi(moyenneHorizon, 1), horizon, p90: p90.valeur, methode: ph.methode });
    for (const x of quantite.motifs) pourquoi.push(x);

    const risques: Motif[] = [];
    if (ph.confiance < 0.4) risques.push({ code: 'confiance_faible', confiance: arrondi(ph.confiance, 2) });
    if (rejeu.fiabilite < 0.8) risques.push({ code: 'historique_incomplet', fiabilite: arrondi(rejeu.fiabilite, 2) });
    if (peremption.unitesARisque > 0) risques.push({ code: 'peremption', unites: peremption.unitesARisque, dluo: peremption.premiereDluo });
    if (p.frais && !lots.length) risques.push({ code: 'dluo_inconnue' });
    if (margeUnit === null) risques.push({ code: 'cout_manquant' });
    if (p.preorder) risques.push({ code: 'precommande' });
    if (!src) risques.push({ code: 'sans_fournisseur' });

    const clients = achatsParClient[p.id] || {};
    const acheteurs = Object.keys(clients).length;
    const racheteurs = Object.keys(clients).filter(c => clients[c] > 1).length;

    analyses.push({
      id: p.id, nom: p.nom, nom_sv: p.nom_sv && p.nom_sv !== p.nom ? p.nom_sv : null,
      rayon: cat?.nom || '—', masque,
      disponible, en_route: enRoute, position,
      prix_ht: arrondi(prixHt, 2), marge_unit: margeUnit === null ? null : arrondi(margeUnit, 2),
      source_marge: sourceMarge, cout_manquant: margeUnit === null,
      fiabilite_historique: arrondi(rejeu.fiabilite, 3), ajustement_episode: rec.ajuste,
      prevision: {
        ...ph, taux_jour: arrondi(tauxJour, 5), horizon_jours: horizon, facteur_saison: arrondi(facteur, 3),
        moyenne_horizon: arrondi(moyenneHorizon, 3), p90_horizon: p90.valeur, loi: p90.loi,
      },
      couverture: couv,
      // Stock moyen inconnu quand le rejeu ne voit pas toutes les entrées.
      rotation_90j: fiable ? rotation(unites90, stockMoyen) : null,
      stock_moyen_90j: arrondi(stockMoyen, 2),
      unites_90j: unites90,
      unites_90j_corrigees: arrondi(unites90Corrigees, 2),
      derniere_vente: derniereVente,
      jours_depuis_vente: derniereVente ? ecartJours(derniereVente, auj) : null,
      fournisseur_id: src?.fournisseur_id || null,
      fournisseur: f?.nom || SANS_FOURNISSEUR,
      delai_jours: delai,
      cout_achat: coutAchat === null ? null : arrondi(coutAchat, 4),
      pack,
      pertes,
      rupture_en_cours: ouvert ? { debut: ouvert.debut, jours: Math.max(1, ecartJours(ouvert.debut, auj) + 1) } : null,
      perte_semaine: perteEnCours
        ? {
            ca_eur: arrondi(perteEnCours.taux_jour * 7 * (1 - r.substitution) * prixHt, 2),
            marge_eur: margeUnit === null ? null : arrondi(perteEnCours.taux_jour * 7 * (1 - r.substitution) * margeUnit, 2),
          }
        : { ca_eur: 0, marge_eur: margeUnit === null ? null : 0 },
      peremption,
      quantite,
      pourquoi,
      risques,
      acheteurs, racheteurs,
      cree_le: p.created_at ? String(p.created_at).slice(0, 10) : null,
    });
  }

  // ── Liste de tournée ─────────────────────────────────────────
  const parId: Record<string, AnalyseProduit> = {};
  for (const a of analyses) parId[a.id] = a;
  const candidats: Candidat[] = analyses
    .filter(a => a.quantite.finale > 0 && (!filtreFournisseur || a.fournisseur_id === filtreFournisseur))
    .map(a => ({
      id: a.id, pack: a.pack, coutAchat: a.cout_achat, margeUnit: a.marge_unit,
      moyenne: a.prevision.moyenne_horizon, vmr: a.prevision.vmr, position: a.position, qteMax: a.quantite.finale,
    }));
  const opt = optimiser(candidats, budget);
  const lignes: LigneReassort[] = opt.choix.map(c => {
    const a = parId[c.id];
    const t = a.prevision.taux_jour;
    return {
      product_id: a.id, nom: a.nom, nom_sv: a.nom_sv,
      fournisseur_id: a.fournisseur_id, fournisseur: a.fournisseur, rayon: a.rayon,
      quantite: c.quantite, pack: a.pack,
      cout_unitaire: a.cout_achat === null ? null : arrondi(a.cout_achat, 2), cout_total: c.cout,
      marge_attendue: c.margeAttendue,
      couverture_avant: a.couverture,
      couverture_apres: couverture(a.disponible, a.en_route + c.quantite, t),
      pourquoi: a.pourquoi.concat(c.quantite < a.quantite.finale ? [{ code: 'reduit_budget', recommande: a.quantite.finale }] : []),
      risques: a.risques,
      confiance: arrondi(a.prevision.confiance, 3),
    };
  });

  // ── Scores ───────────────────────────────────────────────────
  const produitParId: Record<string, ProduitPie> = {};
  for (const p of d.produits) produitParId[p.id] = p;
  const scores = scorer(analyses.map(a => {
    const p = produitParId[a.id];
    const cat = p.categorie_id ? categories[p.categorie_id] : undefined;
    return {
      id: a.id, ventes90: a.unites_90j_corrigees, alertes: Number(d.alertes[a.id]) || 0,
      ageJours: age(p.created_at, auj), margeUnit: a.marge_unit,
      contribution: d.contributions?.[a.id] ?? null,
      enStock: a.disponible > 0, couverture: a.couverture,
      acheteurs: a.acheteurs, racheteurs: a.racheteurs,
      categorie: cat?.slug || null, etiquettes: (p.tags || []).concat(cat ? [cat.slug] : []),
      frais: !!p.frais, retraitSeul: !!p.pickup_only, precommande: !!p.preorder,
      externes: d.externes?.[a.id] || null,
    };
  }), { poids: r.poids, couvertureOkJours: r.couvertureOkJours, poidsImpression: r.poidsImpression, saisons: r.saisons, aujourdhui: auj });

  // ── Associations (commandes de la fenêtre, produits tels que vendus) ─
  const depuisAff = ajouterJours(auj, -r.affinitesFenetreJours + 1);
  const paniers = d.commandes.filter(o => o.jour >= depuisAff)
    .map(o => (o.lignes || []).filter(l => l.product_id && Number(l.qty) > 0).map(l => String(l.product_id)));

  return {
    aujourdhui: auj,
    produits: analyses,
    reassort: {
      budget,
      fournisseur_id: filtreFournisseur,
      lignes,
      groupes: grouper(lignes),
      exclus: opt.exclus.map(x => ({ ...x, nom: parId[x.id]?.nom || x.id })),
      total_eur: opt.depense,
      marge_attendue_eur: arrondi(lignes.reduce((s, l) => s + (l.marge_attendue || 0), 0), 2),
    },
    scores,
    affinites: calculerAffinites(paniers, r.affinitesMinCommandes),
  };
}

export type Recommandation = 'réassort' | 'pousser' | 'surveiller' | 'retirer' | 'créer_pack';

/** Recommandation lisible d'un produit (créer_pack viendra avec les assortiments). */
export function recommandation(a: AnalyseProduit, s: Score | undefined, aujourdhui: string, creeLe?: string | null): Recommandation {
  if (a.quantite.finale > 0) return 'réassort';
  const ancien = (age(creeLe, aujourdhui) ?? 0) > 90;
  if (a.disponible > 0 && ancien && (a.jours_depuis_vente === null || a.jours_depuis_vente > 180)) return 'retirer';
  if (a.disponible > 0 && s && s.score >= 0.6 && (a.couverture === null || a.couverture > 60)) return 'pousser';
  return 'surveiller';
}

/** Ventes perdues de la fenêtre, par produit, les plus coûteuses d'abord. */
export function classementPertes(produits: AnalyseProduit[]) {
  return produits
    .map(a => ({
      product_id: a.id, nom: a.nom, rayon: a.rayon, masque: a.masque,
      unites: arrondi(a.pertes.reduce((s, x) => s + x.unites, 0), 2),
      ca_eur: arrondi(a.pertes.reduce((s, x) => s + x.ca_eur, 0), 2),
      marge_eur: a.cout_manquant ? null : arrondi(a.pertes.reduce((s, x) => s + (x.marge_eur || 0), 0), 2),
      jours: a.pertes.reduce((s, x) => s + x.jours, 0),
      en_cours: !!a.rupture_en_cours,
      perte_semaine: a.perte_semaine,
      episodes: a.pertes,
    }))
    .filter(x => x.unites > 0)
    // Chiffre d'affaires perdu d'abord : il existe même quand le coût manque.
    .sort((x, y) => y.ca_eur - x.ca_eur || (y.marge_eur ?? 0) - (x.marge_eur ?? 0) || x.nom.localeCompare(y.nom));
}
