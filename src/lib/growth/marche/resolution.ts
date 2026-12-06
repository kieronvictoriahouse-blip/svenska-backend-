import { normaliserSujet, replier } from './normaliser';
import type { CorrespondanceCatalogue, ProduitCatalogue, Resolution } from './types';

/* ═══════════════════════════════════════════════════════════════
   MIE — RAPPROCHEMENT D'UN SUJET AVEC LE CATALOGUE (sans IA)

   1. Nom identique (fr, sv ou en)                       → 1,0
   2. Tous les mots du sujet dans le nom ou le fabricant  → 0,9
   3. Orthographe voisine (bigrammes, mots collés)        → 0,85
   4. Au moins la moitié des mots, dont un mot distinctif → 0,6 (partiel)
   Un sujet fait seulement de mots génériques (« bonbons suédois »,
   « chocolat ») est une catégorie, pas un produit absent.
   État d'un produit trouvé : masqué (inactif), épuisé (stock suivi à 0)
   ou disponible. Les cas ambigus restent « partiel » : à confirmer à la
   main dans le back-office, jamais devinés.
   ═══════════════════════════════════════════════════════════════ */

/** Mots de catégorie ou d'origine : ils ne désignent pas un produit précis. */
const GENERIQUES = new Set([
  'bonbon', 'chocolat', 'choklad', 'godis', 'candy', 'biscuit', 'kex', 'gateau', 'reglisse', 'lakrits', 'sucrerie',
  'confiserie', 'snack', 'chip', 'the', 'te', 'cafe', 'kaffe', 'fromage', 'ost', 'poisson', 'hareng', 'sill', 'pain',
  'brod', 'confiture', 'sylt', 'sauce', 'boisson', 'dryck', 'cadeau', 'coffret', 'box', 'epicerie', 'produit', 'aliment',
  'alimentaire', 'specialite', 'gourmandise', 'douceur', 'sucre', 'sale', 'acidule', 'lait', 'noir', 'blanc',
  'suedois', 'suedoise', 'suede', 'sweden', 'swedish', 'svensk', 'svenska', 'scandinave', 'scandinavie', 'nordique',
  'finlandais', 'norvegien', 'danois', 'typique', 'meilleur', 'bio', 'g', 'kg', 'ml', 'cl', 'l',
]);

/** Fêtes et rituels : sujets culturels, pas des produits. */
const FETES = new Set(['midsommar', 'lucia', 'jul', 'noel', 'paques', 'pask', 'kraftskiva', 'valborg', 'fika', 'semla', 'semmeldag', 'fettisdag']);

/** Étiquettes techniques du back-office, sans valeur de rapprochement. */
const ETIQUETTE_TECHNIQUE = /^(format:|masque-rupture$|box$|noel$|nouveaute|promo)/;

type Index = {
  produit: ProduitCatalogue;
  noms: string[];
  mots: Set<string>;
  compacts: string[];
  fabricant: string;
  etiquettes: Set<string>;
};

const motsDe = (texte: string | null | undefined) => normaliserSujet(texte || '').cle.split(' ').filter(Boolean);

export function indexerCatalogue(produits: ProduitCatalogue[]): Index[] {
  return produits.map(p => {
    const noms = [p.name_fr, p.name_sv, p.name_en].map(n => normaliserSujet(n || '').cle).filter(Boolean);
    const fabricant = normaliserSujet(p.manufacturer || '').cle;
    const mots = new Set<string>([...noms.flatMap(n => n.split(' ')), ...fabricant.split(' ').filter(Boolean)]);
    const etiquettes = new Set<string>((p.tags || [])
      .filter(t => typeof t === 'string' && !ETIQUETTE_TECHNIQUE.test(t))
      .flatMap(t => motsDe(t)));
    return { produit: p, noms, mots, compacts: noms.map(n => n.replace(/ /g, '')), fabricant, etiquettes };
  });
}

function bigrammes(s: string): Map<string, number> {
  const m = new Map<string, number>();
  for (let i = 0; i < s.length - 1; i++) {
    const b = s.slice(i, i + 2);
    m.set(b, (m.get(b) || 0) + 1);
  }
  return m;
}

/** Coefficient de Dice sur les bigrammes (0–1). */
export function similarite(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const A = bigrammes(a), B = bigrammes(b);
  let commun = 0;
  for (const [k, n] of Array.from(A.entries())) commun += Math.min(n, B.get(k) || 0);
  return (2 * commun) / (a.length - 1 + (b.length - 1));
}

export function etatProduit(p: ProduitCatalogue): 'oui' | 'masque' | 'epuise' {
  if (p.is_active === false) return 'masque';
  if (p.track_stock && (Number(p.stock) || 0) <= 0) return 'epuise';
  return 'oui';
}

/** Meilleur état parmi plusieurs produits : un seul disponible suffit. */
function meilleurEtat(produits: ProduitCatalogue[]): CorrespondanceCatalogue {
  const etats = produits.map(etatProduit);
  if (etats.includes('oui')) return 'oui';
  if (etats.includes('epuise')) return 'epuise';
  return 'masque';
}

export function resoudre(cle: string, index: Index[]): Resolution {
  const base = { cle, product_id: null, produit_nom: null, score: 0, resolu_par: 'regle' as const };
  const mots = cle.split(' ').filter(Boolean);
  if (!mots.length) return { ...base, type: 'theme', catalog_match: 'exclu' };

  const distinctifs = mots.filter(m => !GENERIQUES.has(m) && !FETES.has(m));
  if (mots.some(m => FETES.has(m)) && distinctifs.length === 0) {
    return { ...base, type: 'fete', catalog_match: 'oui', score: 1 };
  }
  if (distinctifs.length === 0) {
    // Catégorie : présente si un produit actif porte un de ses mots (hors origine).
    const utiles = mots.filter(m => !['suedois', 'suedoise', 'suede', 'sweden', 'swedish', 'svensk', 'svenska', 'scandinave', 'scandinavie', 'nordique'].includes(m));
    const couverts = utiles.length === 0 ? index : index.filter(x => utiles.some(m => x.mots.has(m) || x.etiquettes.has(m)));
    return {
      ...base, type: 'categorie', score: couverts.length ? 1 : 0,
      catalog_match: couverts.length ? meilleurEtat(couverts.map(x => x.produit)) : 'non',
    };
  }

  const compact = cle.replace(/ /g, '');
  type Candidat = { x: Index; score: number };
  const candidats: Candidat[] = [];
  for (const x of index) {
    let score = 0;
    if (x.noms.includes(cle)) score = 1;
    else if (mots.every(m => x.mots.has(m))) score = 0.9;
    else if (x.compacts.some(c => similarite(c, compact) >= 0.8 || (compact.length >= 6 && c.includes(compact)))) score = 0.85;
    else {
      const communs = mots.filter(m => x.mots.has(m) || x.etiquettes.has(m));
      if (communs.length * 2 >= mots.length && communs.some(m => distinctifs.includes(m))) score = 0.6;
    }
    if (score > 0) candidats.push({ x, score });
  }
  if (!candidats.length) return { ...base, type: 'produit', catalog_match: 'non' };

  const meilleur = Math.max(...candidats.map(c => c.score));
  const retenus = candidats.filter(c => c.score === meilleur).map(c => c.x);
  // Marque : le sujet est exactement un fabricant du catalogue.
  const marque = retenus.some(x => x.fabricant && x.fabricant === cle);
  // Un produit disponible d'abord, pour que la fiche citée soit visitable.
  const tries = [...retenus].sort((a, b) => Number(etatProduit(b.produit) === 'oui') - Number(etatProduit(a.produit) === 'oui'));
  const premier = tries[0].produit;
  return {
    cle,
    type: marque ? 'marque' : 'produit',
    catalog_match: meilleur >= 0.85 ? meilleurEtat(retenus.map(x => x.produit)) : 'partiel',
    product_id: marque && retenus.length > 1 ? null : premier.id,
    produit_nom: marque && retenus.length > 1 ? `${retenus.length} produits` : premier.name_fr,
    score: meilleur,
    resolu_par: 'regle',
  };
}

/** Texte replié d'un nom (pour l'affichage des correspondances). */
export const nomReplie = (n: string) => replier(n);
