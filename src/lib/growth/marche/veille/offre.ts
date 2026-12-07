import { lireQuantite, type Quantite } from './quantite';

/* Offre d'une page produit, lue dans les données structurées que le site
   publie lui-même pour les moteurs de recherche (schema.org Product et
   Offer en JSON-LD), sinon dans ses balises meta « product:price ».
   Lecture déterministe : aucune IA, aucun rendu de page, aucun script. */

export type OffreLue = {
  nom: string;
  gtin: string | null;
  prix: number;
  devise: string;
  prixBarre: number | null;
  disponible: boolean | null;
  quantite: Quantite | null;
};

const BLOC_JSONLD = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;

const texte = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const nombre = (v: unknown): number | null => {
  const s = texte(v).replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n > 0 && n < 100_000 ? Math.round(n * 100) / 100 : null;
};
const types = (o: any): string[] => (Array.isArray(o?.['@type']) ? o['@type'] : [o?.['@type']]).map((t: unknown) => texte(t).toLowerCase());
const decoder = (s: string) => s.replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

function produits(racine: unknown, sortie: any[] = [], profondeur = 0): any[] {
  if (profondeur > 6 || racine === null || typeof racine !== 'object') return sortie;
  if (Array.isArray(racine)) { racine.forEach(x => produits(x, sortie, profondeur + 1)); return sortie; }
  const o = racine as any;
  if (types(o).some(t => t === 'product' || t.endsWith('/product') || t === 'productgroup')) sortie.push(o);
  for (const k of ['@graph', 'mainEntity', 'itemListElement', 'hasVariant']) if (o[k]) produits(o[k], sortie, profondeur + 1);
  return sortie;
}

function disponibilite(v: unknown): boolean | null {
  const s = texte(v).toLowerCase();
  if (!s) return null;
  if (/instock|limitedavailability|onlineonly|instoreonly/.test(s)) return true;
  if (/outofstock|soldout|discontinued|backorder|preorder|presale/.test(s)) return false;
  return null;
}

function quantiteDepuisPoids(w: any): Quantite | null {
  if (!w) return null;
  if (typeof w === 'string') return lireQuantite(w);
  const valeur = nombre(w.value);
  const code = texte(w.unitCode || w.unitText).toUpperCase();
  const table: Record<string, [string, number]> = { GRM: ['g', 1], G: ['g', 1], KGM: ['g', 1000], KG: ['g', 1000], MLT: ['ml', 1], ML: ['ml', 1], CLT: ['ml', 10], CL: ['ml', 10], LTR: ['ml', 1000], L: ['ml', 1000] };
  const u = table[code];
  if (valeur === null || !u) return null;
  return { quantite: Math.round(valeur * u[1] * 10) / 10, unite: u[0] as 'g' | 'ml', unites: 1 };
}

function offreDe(p: any): { prix: number; devise: string; prixBarre: number | null; disponible: boolean | null } | null {
  const offres = (Array.isArray(p.offers) ? p.offers : p.offers ? [p.offers] : [])
    .flatMap((o: any) => (types(o).includes('aggregateoffer') && o.offers ? (Array.isArray(o.offers) ? o.offers : [o.offers]).concat([o]) : [o]));
  for (const o of offres) {
    const prix = nombre(o?.price) ?? nombre(o?.lowPrice) ?? nombre(o?.priceSpecification?.price);
    const devise = texte(o?.priceCurrency || o?.priceSpecification?.priceCurrency).toUpperCase();
    if (prix === null || !/^[A-Z]{3}$/.test(devise)) continue;
    const specs = Array.isArray(o?.priceSpecification) ? o.priceSpecification : o?.priceSpecification ? [o.priceSpecification] : [];
    const barre = specs.find((s: any) => /strikethroughprice|listprice/i.test(texte(s?.priceType)));
    const prixBarre = barre ? nombre(barre.price) : null;
    return { prix, devise, prixBarre: prixBarre !== null && prixBarre > prix ? prixBarre : null, disponible: disponibilite(o?.availability) };
  }
  return null;
}

function meta(html: string, propriete: string): string | null {
  const re = new RegExp(`<meta\\b[^>]*(?:property|name)\\s*=\\s*["']${propriete.replace(/[.:]/g, '\\$&')}["'][^>]*>`, 'i');
  const balise = re.exec(html)?.[0];
  const contenu = balise ? /content\s*=\s*["']([^"']*)["']/i.exec(balise)?.[1] : null;
  return contenu ? decoder(contenu).trim() : null;
}

export function lireOffre(html: string): OffreLue | null {
  for (const m of Array.from(html.matchAll(BLOC_JSONLD))) {
    let donnees: unknown;
    try { donnees = JSON.parse(decoder(m[1].trim())); } catch { continue; }
    for (const p of produits(donnees)) {
      const o = offreDe(p);
      if (!o) continue;
      const nom = texte(p.name).slice(0, 300);
      const gtin = [p.gtin13, p.gtin, p.gtin14, p.gtin12, p.gtin8].map(texte).find(g => /^\d{8,14}$/.test(g)) ?? null;
      return { nom, gtin, ...o, quantite: quantiteDepuisPoids(p.weight) ?? lireQuantite(nom) };
    }
  }
  // Repli : balises meta Open Graph produit.
  const prix = nombre(meta(html, 'product:price:amount') ?? meta(html, 'og:price:amount'));
  const devise = (meta(html, 'product:price:currency') ?? meta(html, 'og:price:currency') ?? '').toUpperCase();
  if (prix === null || !/^[A-Z]{3}$/.test(devise)) return null;
  const nom = (meta(html, 'og:title') ?? '').slice(0, 300);
  return { nom, gtin: null, prix, devise, prixBarre: null, disponible: disponibilite(meta(html, 'product:availability') ?? meta(html, 'og:availability')), quantite: lireQuantite(nom) };
}
