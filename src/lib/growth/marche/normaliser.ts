import type { Intention } from './types';

/* ═══════════════════════════════════════════════════════════════
   MIE — NORMALISATION DES SUJETS (déterministe, sans IA)

   Une requête, une suggestion ou un nom de produit devient une clé :
   minuscules, accents et lettres suédoises repliés (å ä → a, ö → o),
   ponctuation retirée, mots vides et termes de navigation enlevés,
   pluriels simples ramenés au singulier. Les marqueurs retirés servent
   d'abord à classer l'intention :
   - achat      : « acheter », « prix », « livraison », « où trouver »… ;
   - culturel   : « recette », « tradition », « fête », « histoire »… ;
   - popularite : tout le reste (le sujet est cherché, sans plus).
   ═══════════════════════════════════════════════════════════════ */

const MOTS_VIDES = new Set([
  // français
  'le', 'la', 'les', 'l', 'de', 'des', 'du', 'd', 'un', 'une', 'et', 'ou', 'en', 'au', 'aux', 'a', 'pour', 'avec',
  'sur', 'par', 'dans', 'sans', 'ce', 'ces', 'cette', 'son', 'sa', 'ses', 'est', 'qu', 'que', 'qui', 'quoi',
  // anglais
  'the', 'of', 'and', 'for', 'with', 'in', 'to', 'an',
  // suédois
  'och', 'med', 'till', 'pa', 'av', 'ett', 'fran', 'att', 'det', 'som',
]);

/** Marqueurs d'intention d'achat, retirés de la clé (expressions avant mots). */
const MARQUEURS_ACHAT = [
  'ou trouver', 'ou acheter', 'pas cher', 'en ligne', 'a vendre', 'acheter', 'achat', 'achats', 'commander',
  'commande', 'prix', 'tarif', 'livraison', 'livre', 'magasin', 'magasins', 'boutique', 'boutiques', 'vente',
  'shop', 'buy', 'price', 'kopa', 'pris', 'promo', 'promotion', 'soldes', 'drive',
];

/** Marqueurs d'intérêt culturel ou de contenu, retirés de la clé. */
const MARQUEURS_CULTURE = [
  'c est quoi', 'qu est ce', 'comment faire', 'comment', 'recette', 'recettes', 'tradition', 'traditions',
  'traditionnel', 'traditionnelle', 'histoire', 'origine', 'signification', 'definition', 'wikipedia',
  'fete', 'fetes', 'celebration', 'recept', 'recipe',
];

/** Lieux génériques : retirés, sans effet sur l'intention. */
const LIEUX = ['france', 'paris', 'lyon', 'marseille', 'europe', 'pres de chez moi', 'near me'];

export function replier(texte: string): string {
  return String(texte ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/ø/g, 'o').replace(/æ/g, 'ae').replace(/ß/g, 'ss').replace(/œ/g, 'oe')
    .toLowerCase()
    .replace(/[’'`´]/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function retirerExpressions(texte: string, expressions: string[]): { reste: string; trouve: boolean } {
  let reste = ` ${texte} `;
  let trouve = false;
  // Les plus longues d'abord : « ou acheter » avant « acheter ».
  for (const e of [...expressions].sort((a, b) => b.length - a.length)) {
    const motif = ` ${e} `;
    while (reste.includes(motif)) { reste = reste.replace(motif, ' '); trouve = true; }
  }
  return { reste: reste.trim().replace(/\s+/g, ' '), trouve };
}

/** Singulier simple : « bonbons » → « bonbon », « gateaux » → « gateau ». */
export function singulier(mot: string): string {
  if (mot.length <= 3 || /\d/.test(mot)) return mot;
  if (mot.endsWith('eaux')) return mot.slice(0, -1);
  if (mot.endsWith('s') && !mot.endsWith('ss') && !mot.endsWith('us') && !mot.endsWith('is')) return mot.slice(0, -1);
  return mot;
}

export type SujetNormalise = { cle: string; intention: Intention; marqueurs: string[] };

/**
 * Clé normalisée et intention d'un texte libre. Clé vide : le texte
 * n'était fait que de mots vides ou de marqueurs (« acheter en ligne »).
 */
export function normaliserSujet(texte: string): SujetNormalise {
  const replie = replier(texte);
  const achat = retirerExpressions(replie, MARQUEURS_ACHAT);
  const culture = retirerExpressions(achat.reste, MARQUEURS_CULTURE);
  const lieux = retirerExpressions(culture.reste, LIEUX);
  const mots = lieux.reste.split(' ')
    .filter(m => m && !MOTS_VIDES.has(m))
    .map(singulier);
  // Mots répétés (« bonbon bonbon ») : une seule fois, ordre conservé.
  const vus = new Set<string>();
  const uniques = mots.filter(m => (vus.has(m) ? false : (vus.add(m), true)));
  // 120 caractères au plus, sans couper un mot.
  let cle = '';
  for (const m of uniques) {
    const suivant = cle ? `${cle} ${m}` : m;
    if (suivant.length > 120) break;
    cle = suivant;
  }
  const marqueurs: string[] = [];
  if (achat.trouve) marqueurs.push('achat');
  if (culture.trouve) marqueurs.push('culturel');
  const intention: Intention = achat.trouve ? 'achat' : culture.trouve ? 'culturel' : 'popularite';
  return { cle, intention, marqueurs };
}

/** Une clé contient-elle un terme de marque (requête de navigation vers la boutique) ? */
export function estRequeteDeMarque(cle: string, termesMarque: string[]): boolean {
  const c = ` ${cle} `;
  const compact = cle.replace(/ /g, '');
  return termesMarque.some(t => {
    const n = normaliserSujet(t).cle;
    return !!n && (c.includes(` ${n} `) || compact.includes(n.replace(/ /g, '')));
  });
}

/** Clé valide pour la base (CHECK de growth.market_signal_points). */
export const cleValide = (cle: string) => /^[a-z0-9]+( [a-z0-9]+)*$/.test(cle) && cle.length <= 120;
