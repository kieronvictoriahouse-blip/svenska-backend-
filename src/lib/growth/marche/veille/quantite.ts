/* Quantité d'un article concurrent, lue dans un poids (« 16x22g », « 1,2 kg »,
   « 6 x 33 cl ») ou dans un nom de produit (« Daim 460 g »).

   Nos produits ne passent plus par ici : leur quantité est calculée par la
   base (migration 20261207200000, colonnes quantite_* de products), même
   règle pour la fiche, le flux Merchant, Supply et la veille. Ce lecteur ne
   sert qu'aux textes des concurrents, avec les MÊMES règles que
   public.quantite_lue : tests/growth/quantites-produits-sql.test.mjs compare
   les deux sur une même table de cas.
   - un lot multiple compte en entier : 16 × 22 g = 352 g ;
   - « 240 g (6 × 40 g) » : la première quantité, 240 g ;
   - un poids approximatif (« ≈ 1,1 kg », « environ », « ca 300 g ») : rien ;
   - une conserve : le poids net égoutté (« 125 g (79 g égoutté) » → 79 g),
     base du prix au kilo (arrêté du 16/11/1999, art. 4).

   Les liquides sont en millilitres : le prix rapporté est alors au litre. */

export type Quantite = { quantite: number; unite: 'g' | 'ml'; unites: number };

const FACTEURS: Record<string, number> = {
  g: 1, gr: 1, gram: 1, gramm: 1, gramme: 1, grammes: 1, kg: 1000,
  ml: 1, cl: 10, dl: 100, l: 1000, litre: 1000, litres: 1000, liter: 1000,
};
const LIQUIDES = new Set(['ml', 'cl', 'dl', 'l', 'litre', 'litres', 'liter']);
const NOMBRE = '(\\d+(?:\\.\\d+)?)';
const UNITE = '(kg|grammes|gramme|gramm|gram|gr|g|ml|cl|dl|litres|litre|liter|l)';
const APRES_UNITE = '(?![a-zà-ÿ])';
const QUANTITE = new RegExp(`(?:(?<![\\d.])(\\d{1,3})\\s*x\\s*)?${NOMBRE}\\s*${UNITE}${APRES_UNITE}(?:\\s*x\\s*(\\d{1,3})(?![\\d.]))?`);
const APPROX = /≈|~|\benviron\b|\bapprox|\bca\.?\s*\d|\bcirka\b|\bungef[aä]r/;
const EGOUTTE = new RegExp(`${NOMBRE}\\s*(kg|g)\\s*(?:net\\s+)?(?:[ée]goutt|drained|avrunn)`
  + `|(?:[ée]goutt[ée]?s?|drained|avrunnen(?:\\s+vikt)?)\\s*:?\\s*${NOMBRE}\\s*(kg|g)${APRES_UNITE}`);

const MAX = 100_000; // 100 kg ou 100 l : au-delà, lecture rejetée
const arrondi = (x: number) => Math.round(x * 10) / 10;

export function lireQuantite(texte: string | null | undefined): Quantite | null {
  if (!texte) return null;
  const t = String(texte).toLowerCase().replace(/[×*]/g, 'x').replace(/[  ]/g, ' ').replace(/(\d),(\d)/g, '$1.$2');
  const m = QUANTITE.exec(t);
  if (!m) return null;
  const unites = Number(m[1] ?? m[4] ?? 1);
  const brute = arrondi(Number(m[2]) * unites * FACTEURS[m[3]]);
  if (!(unites >= 1) || !(brute > 0) || brute > MAX) return null;
  if (APPROX.test(t)) return null;
  const unite: 'g' | 'ml' = LIQUIDES.has(m[3]) ? 'ml' : 'g';
  if (unite === 'g') {
    const e = EGOUTTE.exec(t);
    if (e) {
      const egouttee = arrondi(Number(e[1] ?? e[3]) * ((e[2] ?? e[4]) === 'kg' ? 1000 : 1));
      if (egouttee > 0 && egouttee <= brute) return { quantite: egouttee, unite, unites };
    }
  }
  return { quantite: brute, unite, unites };
}

/** Prix au kilo (ou au litre) ; null sans quantité lisible. */
export function prixAuKiloLitre(prix: number | null, q: Quantite | null): number | null {
  if (prix === null || !Number.isFinite(prix) || !q || q.quantite <= 0) return null;
  return Math.round((prix * 1000 / q.quantite) * 100) / 100;
}
