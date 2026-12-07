/* Quantité nette d'un article, lue dans un poids (« 16x22g », « 1,2 kg »,
   « 6 x 33 cl ») ou dans un nom de produit (« Daim 460 g »).

   Un lot multiple compte en entier : 16 × 22 g = 352 g. Les lecteurs de
   poids de la logistique (logspher.poidsEnGrammes) et de Supply
   (poidsNetGrammes) ne gardent que 22 g : signalé, non corrigé ici.

   Les liquides sont en millilitres : le prix rapporté est alors au litre. */

export type Quantite = { quantite: number; unite: 'g' | 'ml'; unites: number };

const UNITES: Record<string, { unite: 'g' | 'ml'; facteur: number }> = {
  g: { unite: 'g', facteur: 1 }, gr: { unite: 'g', facteur: 1 }, gram: { unite: 'g', facteur: 1 }, gramm: { unite: 'g', facteur: 1 },
  gramme: { unite: 'g', facteur: 1 }, grammes: { unite: 'g', facteur: 1 }, kg: { unite: 'g', facteur: 1000 },
  ml: { unite: 'ml', facteur: 1 }, cl: { unite: 'ml', facteur: 10 }, dl: { unite: 'ml', facteur: 100 },
  l: { unite: 'ml', facteur: 1000 }, litre: { unite: 'ml', facteur: 1000 }, litres: { unite: 'ml', facteur: 1000 }, liter: { unite: 'ml', facteur: 1000 },
};
const UNITE = '(kg|grammes|gramme|gramm|gram|gr|g|ml|cl|dl|litres|litre|liter|l)';
const NOMBRE = '(\\d+(?:\\.\\d+)?)';
const LOT_AVANT = new RegExp(`(?<![\\d.])(\\d{1,3})\\s*x\\s*${NOMBRE}\\s*${UNITE}(?![a-z])`);
const LOT_APRES = new RegExp(`${NOMBRE}\\s*${UNITE}\\s*x\\s*(\\d{1,3})(?![\\d.])`);
const SIMPLE = new RegExp(`${NOMBRE}\\s*${UNITE}(?![a-z])`);

const MAX = 100_000; // 100 kg ou 100 l : au-delà, lecture rejetée

function construire(nombre: string, unite: string, unites: number): Quantite | null {
  const u = UNITES[unite];
  const n = Number(nombre);
  if (!u || !Number.isFinite(n) || n <= 0 || !Number.isInteger(unites) || unites < 1) return null;
  const q = Math.round(n * u.facteur * unites * 10) / 10;
  return q > 0 && q <= MAX ? { quantite: q, unite: u.unite, unites } : null;
}

export function lireQuantite(texte: string | null | undefined): Quantite | null {
  if (!texte) return null;
  const t = String(texte).toLowerCase().replace(/[×*]/g, 'x').replace(/(\d),(\d)/g, '$1.$2').replace(/ /g, ' ');
  // « 16 x 22 g » : un nombre entier juste avant le x (« box 200 g » n'est pas un lot).
  const avant = LOT_AVANT.exec(t);
  if (avant) {
    const q = construire(avant[2], avant[3], Number(avant[1]));
    if (q) return q;
  }
  const apres = LOT_APRES.exec(t);
  if (apres) {
    const q = construire(apres[1], apres[2], Number(apres[3]));
    if (q) return q;
  }
  const s = SIMPLE.exec(t);
  return s ? construire(s[1], s[2], 1) : null;
}

/** Prix au kilo (ou au litre) ; null sans quantité lisible. */
export function prixAuKiloLitre(prix: number | null, q: Quantite | null): number | null {
  if (prix === null || !Number.isFinite(prix) || !q || q.quantite <= 0) return null;
  return Math.round((prix * 1000 / q.quantite) * 100) / 100;
}
