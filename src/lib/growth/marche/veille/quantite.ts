/* Quantité d'un article concurrent, lue dans un poids (« 16x22g », « 1,2 kg »,
   « 6 x 33 cl ») ou dans un nom de produit (« Daim 460 g »).

   Nos produits ne passent plus par ici : leur quantité est calculée par la
   base (migration 20261207200000, colonnes quantite_* de products), même
   règle pour la fiche, le flux Merchant, Supply et la veille. Ce lecteur ne
   sert qu'aux textes des concurrents, avec les MÊMES règles que
   public.quantite_lue : tests/growth/quantites-produits-sql.test.mjs compare
   les deux sur une même table de cas.
   - un lot multiple compte en entier, tous ses multiplicateurs compris :
     16 × 22 g = 352 g, 3 × 6 × 40 g = 720 g, 4 st × 50 g = 200 g ;
   - « 240 g (6 × 40 g) » : la première quantité, 240 g ;
   - un nombre de pièces avant le poids sans multiplicateur (« 16 sachets
     de 22 g », « 6-pack 40 g ») ou une addition (« 2 x 150 g + 1 x 100 g ») :
     rien, c'est ambigu ;
   - un poids approximatif (« ≈ 1,1 kg », « environ », « ca 300 g ») : rien ;
   - une conserve : le poids net égoutté (« 125 g (79 g égoutté) » → 79 g),
     base du prix au kilo (arrêté du 16/11/1999, art. 4) ; le poids net se
     lit hors de cette mention, et sans autre poids il n'y a rien ; un lot
     avec un poids égoutté (« 3 x 125 g (79 g égoutté) ») : rien, ambigu ;
   - « + pant » (consigne suédoise) est ignoré.

   Les liquides sont en millilitres : le prix rapporté est alors au litre. */

export type Quantite = { quantite: number; unite: 'g' | 'ml'; unites: number };

const FACTEURS: Record<string, number> = {
  g: 1, gr: 1, gram: 1, grams: 1, gramm: 1, gramme: 1, grammes: 1, kg: 1000,
  ml: 1, cl: 10, dl: 100, l: 1000, litre: 1000, litres: 1000, liter: 1000,
};
const LIQUIDES = new Set(['ml', 'cl', 'dl', 'l', 'litre', 'litres', 'liter']);
const NOMBRE = '(\\d+(?:\\.\\d+)?)';
const UNITE = '(kg|grammes|gramme|gramm|grams|gram|gr|g|ml|cl|dl|litres|litre|liter|l)';
const APRES_UNITE = '(?![a-zà-ÿ])';
const PIECES = '(?:pack|stk|st|pcs|pièces?|pieces?|sachets?|påsar|bitar|portions?)';
// 1 : multiplicateurs avant, 2 : nombre, 3 : unité, 4 : multiplicateurs après.
const QUANTITE = new RegExp(`((?:(?<![\\d.])\\d{1,3}\\s*${PIECES}?\\.?\\s*x\\s*)*)${NOMBRE}\\s*${UNITE}${APRES_UNITE}((?:\\s*x\\s*\\d{1,3}(?![\\d.]))*)`);
const AMBIGU = new RegExp(`(?:^|[^\\d.])(?:[2-9]|\\d{2,3})\\s*-?\\s*(?:${PIECES}|x)${APRES_UNITE}`);
const APPROX = /≈|~|\benviron\b|\bapprox|\bca\.?\s*\d|\bcirka\b|\bungef[aä]r/;
const EGOUTTE_SRC = `${NOMBRE}\\s*(kg|g)\\s*(?:net\\s+)?(?:[ée]goutt|drained|avrunn)`
  + `|(?:[ée]goutt[ée]?s?|drained|avrunnen(?:\\s+vikt)?)\\s*:?\\s*${NOMBRE}\\s*(kg|g)${APRES_UNITE}`;
const EGOUTTE = new RegExp(EGOUTTE_SRC);
const EGOUTTE_TOUS = new RegExp(EGOUTTE_SRC, 'g');

const MAX = 100_000; // 100 kg ou 100 l : au-delà, lecture rejetée
const arrondi = (x: number) => Math.round(x * 10) / 10;

export function lireQuantite(texte: string | null | undefined): Quantite | null {
  if (!texte) return null;
  const t = String(texte).toLowerCase().replace(/[×*]/g, 'x').replace(/[  ]/g, ' ').replace(/(\d),(\d)/g, '$1.$2')
    .replace(/\+\s*pant\b/g, ' '); // consigne suédoise, pas une quantité ajoutée
  // Poids net cherché hors de la mention du poids égoutté (« égoutté : 79 g, 125 g » → 125 g).
  const s = t.replace(EGOUTTE_TOUS, ' ');
  const m = QUANTITE.exec(s);
  if (!m) return null;
  const avant = s.slice(0, m.index);
  const apres = s.slice(m.index + m[0].length);
  if (AMBIGU.test(avant) || /\+\s*$/.test(avant) || /^\s*\+/.test(apres)) return null;
  const unites = `${m[1]} ${m[4]}`.match(/\d+/g)?.reduce((p, x) => p * Number(x), 1) ?? 1;
  const brute = arrondi(Number(m[2]) * unites * FACTEURS[m[3]]);
  if (!(unites >= 1) || !(brute > 0) || brute > MAX) return null;
  if (APPROX.test(t)) return null;
  const unite: 'g' | 'ml' = LIQUIDES.has(m[3]) ? 'ml' : 'g';
  if (unite === 'g') {
    const e = EGOUTTE.exec(t);
    if (e) {
      const egouttee = arrondi(Number(e[1] ?? e[3]) * ((e[2] ?? e[4]) === 'kg' ? 1000 : 1));
      // Lot avec un poids égoutté : par boîte ou pour le lot ? Inconnu, pas de prix au kilo.
      if (egouttee > 0 && egouttee <= brute) return unites > 1 ? null : { quantite: egouttee, unite, unites };
    }
  }
  return { quantite: brute, unite, unites };
}

/** Prix au kilo (ou au litre) ; null sans quantité lisible. */
export function prixAuKiloLitre(prix: number | null, q: Quantite | null): number | null {
  if (prix === null || !Number.isFinite(prix) || !q || q.quantite <= 0) return null;
  return Math.round((prix * 1000 / q.quantite) * 100) / 100;
}
