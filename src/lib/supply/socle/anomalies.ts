import { type Anomalie, cleAnomalie, ecartJours, versMinor } from '../commun';

/* ═══════════════════════════════════════════════════════════════
   S00 · DÉTECTEURS D'ANOMALIES (déterministes, sans IA)

   Chaque détecteur reçoit des données déjà normalisées (montants en
   centimes, références, dates) et rend des anomalies à clé stable.
   Il ne corrige jamais rien : la correction revient au titulaire.
   ═══════════════════════════════════════════════════════════════ */

/** Comptes de TVA déductible (PCG 4456x) mouvementés alors que l'entreprise est en franchise (art. 293 B CGI). */
export function tvaEnFranchise(
  soldes: Array<{ compte: string; soldeMinor: number }>,
  franchise: boolean,
): Anomalie[] {
  if (!franchise) return [];
  return soldes
    .filter(s => /^4456/.test(s.compte) && s.soldeMinor !== 0)
    .map(s => ({
      cle: cleAnomalie('tva_en_franchise', s.compte),
      type: 'tva_en_franchise',
      gravite: 'haute' as const,
      objet: `TVA déductible sur le compte ${s.compte} alors que la franchise n'en permet aucune`,
      montantMinor: Math.abs(s.soldeMinor),
      preuve: { compte: s.compte, solde_minor: s.soldeMinor },
    }));
}

export type PieceFournisseur = { ref: string; fournisseur: string; montantMinor: number; date: string; payee: boolean };
export type LigneBanqueEnCharge = { ref: string; contrepartie: string; montantMinor: number; date: string; comptes: string[] };

const normaliser = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const memeTiers = (a: string, b: string) => {
  const x = normaliser(a), y = normaliser(b);
  if (!x || !y) return false;
  const mots = (s: string) => s.split(' ').filter(m => m.length >= 3);
  return mots(x).some(m => mots(y).includes(m));
};

/**
 * Doublon « facture fournisseur + ligne bancaire passée directement en
 * charge » : la facture reste impayée alors que la banque montre son
 * paiement, imputé ailleurs. Cas Normal Valence du 5/12/2026.
 * Tolérance : 2 % ou 1 €, et 20 jours.
 */
export function doublonsFactureBanque(pieces: PieceFournisseur[], lignes: LigneBanqueEnCharge[]): Anomalie[] {
  const out: Anomalie[] = [];
  const prises = new Set<string>();
  for (const f of pieces.filter(p => !p.payee)) {
    const candidate = lignes
      .filter(l => !prises.has(l.ref) && memeTiers(f.fournisseur, l.contrepartie))
      .filter(l => Math.abs(Math.abs(l.montantMinor) - f.montantMinor) <= Math.max(100, Math.round(f.montantMinor * 0.02)))
      .filter(l => Math.abs(ecartJours(f.date, l.date)) <= 20)
      .sort((a, b) => Math.abs(ecartJours(f.date, a.date)) - Math.abs(ecartJours(f.date, b.date)))[0];
    if (!candidate) continue;
    prises.add(candidate.ref);
    out.push({
      cle: cleAnomalie('doublon_facture_banque', f.ref, candidate.ref),
      type: 'doublon_facture_banque',
      gravite: 'haute',
      objet: `Facture ${f.ref} impayée alors que la banque montre un paiement passé directement en charge`,
      montantMinor: f.montantMinor,
      preuve: { facture: f.ref, facture_minor: f.montantMinor, ligne_banque: candidate.ref,
        banque_minor: Math.abs(candidate.montantMinor), comptes: candidate.comptes },
    });
  }
  return out;
}

/** Lignes restées sur un compte d'attente (471) au-delà de `joursMax`, regroupées par famille. */
export function attenteVieillie(
  lignes: Array<{ ref: string; date: string; montantMinor: number; famille: string }>,
  aujourdhui: string,
  joursMax = 30,
): Anomalie[] {
  const familles = new Map<string, { n: number; total: number; plusAncienne: string }>();
  for (const l of lignes) {
    if (ecartJours(l.date, aujourdhui) <= joursMax) continue;
    const f = familles.get(l.famille) || { n: 0, total: 0, plusAncienne: l.date };
    f.n++; f.total += l.montantMinor;
    if (l.date < f.plusAncienne) f.plusAncienne = l.date;
    familles.set(l.famille, f);
  }
  return Array.from(familles.entries()).map(([famille, f]) => ({
    cle: cleAnomalie('attente_vieillie', famille),
    type: 'attente_vieillie',
    gravite: famille === 'versement_stripe' || Math.abs(f.total) >= 10_000 ? 'haute' as const : 'moyenne' as const,
    objet: `${f.n} ligne(s) « ${famille} » sur le compte d'attente depuis plus de ${joursMax} jours`,
    montantMinor: Math.abs(f.total),
    preuve: { famille, lignes: f.n, total_minor: f.total, plus_ancienne: f.plusAncienne },
  }));
}

/** Écart entre deux sources censées donner le même chiffre. */
export function ecartSources(
  sujet: string,
  a: { source: string; minor: number },
  b: { source: string; minor: number },
  toleranceMinor = 100,
): Anomalie[] {
  const ecart = a.minor - b.minor;
  if (Math.abs(ecart) <= toleranceMinor) return [];
  return [{
    cle: cleAnomalie('ecart_sources', sujet, a.source, b.source),
    type: 'ecart_sources',
    gravite: Math.abs(ecart) >= 5_000 ? 'haute' : 'moyenne',
    objet: `${sujet} : ${a.source} et ${b.source} diffèrent`,
    montantMinor: Math.abs(ecart),
    preuve: { sujet, [a.source]: a.minor, [b.source]: b.minor, ecart_minor: ecart },
  }];
}

/** Solde bancaire du livre différent du relevé, typiquement un solde d'ouverture jamais passé. */
export function soldeBancaire(livreMinor: number, releveMinor: number, auJour: string): Anomalie[] {
  if (livreMinor === releveMinor) return [];
  return [{
    cle: cleAnomalie('solde_banque', auJour.slice(0, 7)),
    type: 'solde_banque',
    gravite: 'haute',
    objet: `Banque : le livre ne correspond pas au relevé au ${auJour}`,
    montantMinor: Math.abs(releveMinor - livreMinor),
    preuve: { livre_minor: livreMinor, releve_minor: releveMinor, au: auJour },
  }];
}

/* ─── Catalogue ──────────────────────────────────────────────── */

export type ProduitControle = {
  id: string; sku: string | null; ean: string | null; actif: boolean;
  coutEur: number | null;
  /** Poids logistique calculé par la base (products.poids_brut_g, lu par poidsBrutGrammes) ; null s'il n'y en a pas. */
  poidsBrutG: number | null;
};

const enGrammes = (n: number, unite: string) => {
  const u = unite.toLowerCase();
  return u === 'kg' || u === 'l' ? n * 1000 : u === 'cl' ? n * 10 : n;
};

/** Repli seulement : le poids d'un produit est products.poids_brut_g, calculé par la base
 *  (migration 20261207200000, une seule méthode, décision du titulaire du 07/12/2026).
 *  Lecture d'un texte de poids gardée pour une ligne qui n'a que ce texte (tournée, poidsPanier).
 *  Poids net en grammes depuis le texte du catalogue (« 155 g », « 1,2 kg », « 33 cl »),
 *  lots compris (« 16x22g », « 16 st × 22 g », « 3 × 6 × 40 g », « 22 g × 16 » : poids du lot entier).
 *  Null si illisible, ou si un nombre de pièces précède le poids sans multiplicateur lisible
 *  (« 16 sachets de 22 g », « 6-pack 40 g ») : mieux vaut « à vérifier » que le poids d'une unité
 *  (contre-audit N5 du 7/12). */
export function poidsNetGrammes(texte: string | null | undefined): number | null {
  if (!texte) return null;
  const t = String(texte).replace(/(\d),(\d)/g, '$1.$2');
  const Q = '(\\d+(?:\\.\\d+)?)\\s*(kg|g|ml|cl|l)\\b';
  const avant = t.match(new RegExp('(?<![\\d.])((?:\\d{1,3}\\s*(?:st|stk|pcs)?\\.?\\s*[x×*]\\s*)+)' + Q, 'i'));  // 16 st × 22 g, 3 × 6 × 40 g
  const apres = t.match(new RegExp(Q + '\\s*[x×*]\\s*(\\d{1,3})(?![\\d.])', 'i'));                             // 22 g × 16
  if (avant) {
    const n = (avant[1].match(/\d{1,3}/g) || []).reduce((p, x) => p * Number(x), 1);
    const g = n * enGrammes(Number(avant[2]), avant[3]);
    return g > 0 ? Math.round(g * 1000) / 1000 : null;
  }
  if (apres) {
    const g = Number(apres[3]) * enGrammes(Number(apres[1]), apres[2]);
    return g > 0 ? Math.round(g * 1000) / 1000 : null;
  }
  const m = t.match(new RegExp(Q, 'i'));
  if (!m) return null;
  // Un nombre de pièces (≥ 2) AVANT le poids, sans multiplicateur lisible : poids d'une unité ou du lot ? Inconnu.
  const avantPoids = t.slice(0, m.index);
  if (/(?:^|[^\d.])(?:[2-9]|\d{2,3})\s*(?:-?\s*pack\b|st\b|stk\b|pcs\b|pièces?\b|sachets?\b|påsar\b|bitar\b|portions?\b|x\b|×)/i.test(avantPoids)) return null;
  const g = enGrammes(Number(m[1]), m[2]);
  return g > 0 ? Math.round(g * 1000) / 1000 : null;
}

export function produitsIncomplets(produits: ProduitControle[]): Anomalie[] {
  const actifs = produits.filter(p => p.actif);
  const groupes: Array<[string, string, ProduitControle[], 'haute' | 'moyenne' | 'basse']> = [
    ['produit_sans_cout', 'Produits actifs sans coût d’achat : leur marge est inconnue', actifs.filter(p => !(p.coutEur && p.coutEur > 0)), 'haute'],
    // Sans poids logistique de la base (fiche illisible, ambiguë ou vide) : colis et tournées au poids de repli, à corriger.
    ['produit_sans_poids', 'Produits actifs sans poids logistique lisible : transport estimé au poids de repli', actifs.filter(p => !(p.poidsBrutG && p.poidsBrutG > 0)), 'moyenne'],
    ['produit_sans_ean', 'Produits actifs sans EAN : scan et prix fournisseurs impossibles', actifs.filter(p => !p.ean), 'basse'],
    ['produit_sans_sku', 'Produits actifs sans référence interne', actifs.filter(p => !p.sku), 'basse'],
  ];
  return groupes.filter(([, , l]) => l.length).map(([type, objet, l, gravite]) => ({
    cle: cleAnomalie(type),
    type,
    gravite,
    objet: `${objet} (${l.length})`,
    montantMinor: null,
    preuve: { nombre: l.length, produits: l.slice(0, 50).map(p => p.sku || p.id) },
  }));
}

/* ─── Stock ──────────────────────────────────────────────────── */

export type MouvementStock = {
  id: string; productId: string; jour: string; delta: number;
  categorie: 'reception' | 'vente' | 'expedition' | 'inventaire' | 'remplacement' | 'controle' | 'annulation' | 'autre';
  reference: string | null;
};

/**
 * Entrées et sorties de stock sans pièce d'achat ni de vente : inventaires,
 * contrôles, ajustements manuels et autres. Une référence de séance
 * d'inventaire documente le comptage, pas l'origine de la marchandise :
 * elle ne suffit pas. Catégories : celles de lib/mouvements.ts
 * (categoriser). Valorisées au coût quand il est connu ; sinon les unités
 * sont comptées à part, jamais valorisées à 0 en silence.
 */
export function mouvementsSansPiece(mvts: MouvementStock[], coutParProduit: Map<string, number | null>): Anomalie[] {
  const sansPiece = mvts.filter(m => ['inventaire', 'controle', 'autre'].includes(m.categorie) && m.delta !== 0);
  const res: Anomalie[] = [];
  for (const sens of ['entree', 'sortie'] as const) {
    const l = sansPiece.filter(m => sens === 'entree' ? m.delta > 0 : m.delta < 0);
    if (!l.length) continue;
    const unites = l.reduce((s, m) => s + Math.abs(m.delta), 0);
    let valeur = 0, sansCout = 0;
    for (const m of l) {
      const c = coutParProduit.get(m.productId);
      if (c && c > 0) valeur += versMinor(Math.abs(m.delta) * c); else sansCout += Math.abs(m.delta);
    }
    res.push({
      cle: cleAnomalie('stock_sans_piece', sens),
      type: 'stock_sans_piece',
      gravite: 'moyenne',
      objet: sens === 'entree'
        ? `${unites} unité(s) entrées en stock sans document d’achat`
        : `${unites} unité(s) sorties du stock sans motif`,
      montantMinor: valeur,
      preuve: { mouvements: l.length, unites, valeur_au_cout_minor: valeur, unites_sans_cout: sansCout,
        produits: Array.from(new Set(l.map(m => m.productId))).slice(0, 50) },
    });
  }
  return res;
}
