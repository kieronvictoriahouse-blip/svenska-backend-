import { donneesPersonnelles } from '@/lib/ia/confidentialite';
import type { DemandeIA, MotifNonGenere, SchemaJson } from '@/lib/ia/types';

/* ═══════════════════════════════════════════════════════════════
   IMPORT D'UNE FICHE PRODUIT PAR LA PASSERELLE IA COMMUNE

   La page Import (admin/import) analysait une page produit par un appel
   direct à l'API Anthropic, hors de tout plafond. Elle passe désormais
   par demander() : moteur SEO (enveloppe Growth, 7 $ dans les 10 $),
   tâche « seo.import_fiche », réservation et arrêts en base, coût réel
   journalisé dans growth.ai_usage. Accord du titulaire du 7/12 (§ 5).

   Ce qui part chez le fournisseur : le nom d'hôte du site, les champs
   produit des données structurées (JSON-LD) et le texte de la page,
   ligne par ligne. Une ligne qui contient une donnée personnelle
   (e-mail, téléphone, IBAN, carte, numéro d'identité ; en pratique les
   coordonnées du pied de page) est retirée avant l'envoi. Les avis et
   leurs auteurs sont retirés aussi : dans le JSON-LD (avis, auteurs,
   vendeurs et coordonnées jamais lus) et dans le HTML (éléments marqués
   itemprop review / author / comment, ou dont la classe ou l'id parle
   d'avis : review, recension, omdöme, betyg, avis, testimonial,
   comment, kommentar). Contre-audit Conversion du 8/12, N2.

   Aucun prix de vente n'est inventé : l'ancienne consigne (« marge x2.5
   sur prix import estimé ») contredisait la règle de prix du titulaire.
   Le prix de la page source est rendu pour information ; le prix de vente
   se saisit sur la fiche avant l'ajout au catalogue.
   ═══════════════════════════════════════════════════════════════ */

export const MOTEUR_IMPORT = 'SEO';
export const TACHE_IMPORT = 'seo.import_fiche';
/** Texte de page envoyé au plus (caractères), comme avant l'intégration. */
export const TEXTE_MAX = 24_000;
/** Champs JSON-LD envoyés au plus (caractères). */
export const LD_MAX = 6_000;

export const CATEGORIES_IMPORT = ['Épices', 'Biscuits', 'Confitures', 'Boissons', 'Céréales', 'Snacks', 'Condiments', 'Autre'] as const;
export const LABELS_IMPORT = ['Vegan', 'Bio', 'Sans gluten', 'Sans lactose', 'Halal', 'Kosher'] as const;
export const DEVISES_IMPORT = ['EUR', 'SEK', 'NOK', 'DKK', 'GBP', 'USD', 'autre', 'aucune'] as const;

const texte = (maxLength: number, description?: string): SchemaJson =>
  description ? { type: 'string', maxLength, description } : { type: 'string', maxLength };
const troisLangues = (cle: string, maxLength: number, sv: string, fr: string, en: string): Record<string, SchemaJson> => ({
  [`${cle}_sv`]: texte(maxLength, sv),
  [`${cle}_fr`]: texte(maxLength, fr),
  [`${cle}_en`]: texte(maxLength, en),
});

const NUTRITION: SchemaJson = {
  type: 'object', additionalProperties: false,
  description: 'Valeurs pour 100 g ou 100 ml telles qu’écrites sur la page, unité comprise ; chaîne vide si absente.',
  required: ['energie', 'graisses', 'dont_satures', 'glucides', 'dont_sucres', 'fibres', 'proteines', 'sel', 'portion'],
  properties: {
    energie: texte(40, 'kJ / kcal'), graisses: texte(20), dont_satures: texte(20), glucides: texte(20),
    dont_sucres: texte(20), fibres: texte(20), proteines: texte(20), sel: texte(20),
    portion: texte(40, 'Base des valeurs, par exemple « 100 g »'),
  },
};

/** Sortie attendue : les champs que la page Import lisait déjà, chaque texte borné. */
export const SCHEMA_IMPORT: SchemaJson = {
  type: 'object', additionalProperties: false,
  required: [
    'name_sv', 'name_fr', 'name_en', 'subtitle_sv', 'subtitle_fr', 'subtitle_en', 'desc_sv', 'desc_fr', 'desc_en',
    'ingredients_sv', 'ingredients_fr', 'ingredients_en', 'allergens_sv', 'allergens_fr', 'allergens_en',
    'storage_sv', 'storage_fr', 'storage_en', 'usage_sv', 'usage_fr', 'usage_en', 'nutrition', 'weight', 'brand',
    'category', 'labels', 'origin_sv', 'origin_fr', 'origin_en', 'emoji', 'prix_page', 'devise_page',
  ],
  properties: {
    ...troisLangues('name', 120, 'Nom d’origine (suédois ; anglais si la page est britannique)', 'Nom en français, naturel', 'Name in English'),
    ...troisLangues('subtitle', 90, 'Accroche, 8 mots au plus', 'Accroche, 8 mots au plus, style épicerie fine', 'Tagline, 8 words max'),
    ...troisLangues('desc', 900, 'Description, 2 à 4 phrases', 'Description, 2 à 4 phrases', 'Description, 2 to 4 sentences'),
    ...troisLangues('ingredients', 1500, 'Liste complète, texte d’origine si la page est suédoise', 'Liste complète traduite', 'Complete list'),
    ...troisLangues('allergens', 300, 'Innehåller: …', 'Contient : …', 'Contains: …'),
    ...troisLangues('storage', 300, 'Förvaring', 'Conservation', 'Storage'),
    ...troisLangues('usage', 500, 'Användning', 'Utilisation (recette, occasion, accord)', 'Serving suggestions'),
    nutrition: NUTRITION,
    weight: texte(40, 'Poids ou volume net tel qu’écrit, par exemple « 250 g » ou « 12 x 30 g »'),
    brand: texte(80),
    category: { type: 'string', enum: [...CATEGORIES_IMPORT] },
    labels: { type: 'array', maxItems: 6, items: { type: 'string', enum: [...LABELS_IMPORT] }, description: 'Seulement une certification écrite sur la page' },
    ...troisLangues('origin', 60, 'Ursprungsland', 'Pays d’origine', 'Country of origin'),
    emoji: texte(16, 'Un seul emoji'),
    prix_page: { type: 'number', minimum: 0, maximum: 100_000, description: 'Prix affiché sur la page, tel quel ; 0 si aucun' },
    devise_page: { type: 'string', enum: [...DEVISES_IMPORT] },
  },
};

export const SYSTEME_IMPORT = [
  'Tu prépares la fiche d’un produit pour Swedish Cravings, épicerie nordique en ligne qui vend en France.',
  'Tu reçois l’extrait d’une page produit publique : le site, ses données structurées et son texte. Tu rends uniquement l’objet JSON demandé.',
  'Règles :',
  '- N’invente rien. Un champ introuvable sur la page reste une chaîne vide. Ingrédients, allergènes, valeurs nutritionnelles, poids et origine viennent de la page seulement.',
  '- Ingrédients : la liste complète. Pour _sv, le texte d’origine si la page est suédoise ; pour _fr et _en, sa traduction fidèle.',
  '- Mentions réglementaires traduites exactement, jamais raccourcies : « fullhärdat » ou « helt härdat » = « totalement hydrogéné(e) » / « fully hydrogenated » ; « delvis härdat » = « partiellement hydrogéné(e) » / « partially hydrogenated ». Pourcentages, numéros E et renvois (¹) restent tels quels.',
  '- Allergènes : ceux que la page signale (souvent en gras ou en majuscules dans la liste d’ingrédients), dans chaque langue.',
  '- Descriptions : 2 à 4 phrases, ton éditorial chaleureux, sur le goût, l’usage et l’origine. Jamais « Ce produit… ». Aucune allégation de santé, aucun prix, aucune promotion.',
  '- Nutrition : les valeurs pour 100 g ou 100 ml, unité comprise, telles qu’écrites.',
  '- labels : seulement une certification écrite sur la page.',
  '- category : la plus proche dans la liste.',
  '- prix_page et devise_page : le prix affiché sur la page et sa devise, tels quels ; sinon 0 et « aucune ». Ne calcule aucun prix de vente.',
].join('\n');

/* ─── Texte de la page ───────────────────────────────────────── */

const ENTITES: Record<string, string> = {
  nbsp: '\u00A0', amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'',
  aring: 'å', Aring: 'Å', auml: 'ä', Auml: 'Ä', ouml: 'ö', Ouml: 'Ö', uuml: 'ü', Uuml: 'Ü', oslash: 'ø', Oslash: 'Ø', aelig: 'æ', AElig: 'Æ',
  eacute: 'é', Eacute: 'É', egrave: 'è', Egrave: 'È', ecirc: 'ê', agrave: 'à', acirc: 'â', icirc: 'î', iuml: 'ï', ocirc: 'ô', ucirc: 'û', ugrave: 'ù',
  ccedil: 'ç', Ccedil: 'Ç', oelig: 'œ', szlig: 'ß', euro: '€', pound: '£', deg: '°', times: '×', middot: '·', frac12: '½',
  ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', hellip: '…', bull: '•', shy: '',
  // Écritures d'adresse détournées (N1) : décodées pour que le contrôle les voie.
  commat: '@', period: '.', lowbar: '_', hyphen: '-', dash: '-',
};

/** Entités HTML courantes et numériques. Une seule passe : « &amp;lt; » donne « &lt; ». */
export function decoderEntites(s: string): string {
  return String(s || '').replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z][a-z0-9]{1,7});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
    }
    return Object.prototype.hasOwnProperty.call(ENTITES, e) ? ENTITES[e] : m;
  });
}

/* Caractères invisibles retirés : glissés entre deux chiffres, ils cacheraient un numéro au contrôle. */
const INVISIBLES = /[\u00AD\u200B-\u200D\u2060\uFEFF]/g;

/**
 * Garde les lignes sans donnée personnelle. Chaque ligne est normalisée
 * (espaces ramenés à un), contrôlée telle qu'elle partira, puis gardée ou
 * retirée entière. Les détecteurs ne franchissent jamais un retour à la
 * ligne : le texte réuni est aussi propre que chacune de ses lignes.
 * Lignes vides et doublons retirés ; `max` caractères au plus. Une ligne
 * qui ne tient plus est sautée, les suivantes peuvent encore entrer ; une
 * ligne plus longue que `max` à elle seule (page en un bloc) est coupée à
 * un espace, puis contrôlée telle que coupée.
 */
export function lignesSures(brut: string, max = TEXTE_MAX): { texte: string; retirees: number } {
  const gardees: string[] = [];
  const vues = new Set<string>();
  let retirees = 0;
  let longueur = 0;
  for (const source of String(brut || '').split(/\r\n|\r|\n/)) {
    let l = source.replace(INVISIBLES, '').replace(/\s+/g, ' ').replace(/^[\s|]+|[\s|]+$/g, '');
    if (l.length < 2 || vues.has(l)) continue;
    vues.add(l);
    if (l.length + 1 > max) l = l.slice(0, Math.max(0, max - 1)).replace(/\s+\S*$/, '');
    if (l.length < 2) continue;
    if (donneesPersonnelles(l).length) { retirees++; continue; }
    if (longueur + l.length + 1 > max) continue;
    gardees.push(l);
    longueur += l.length + 1;
  }
  return { texte: gardees.join('\n'), retirees };
}

/* Éléments d'avis client : microdonnées (itemprop), ou classe / id / attribut
   data-* qui en parle (data-hook="review"). « preview » n'est pas un avis : un
   bloc « product-preview » porte souvent la description (dans « preview »,
   « review » suit un « p ») ; « shopreview » en est un, nommé à part. « rating »
   compte en début de mot (star-rating), pas dans « decorating ». */
const ATTR_AVIS = /(?:\bitemprop\s*=\s*["']?[^"'>]*\b(?:review|reviews|reviewBody|author|comment)\b|\b(?:class|id|data-[\w-]+)\s*=\s*(?:"[^"]*|'[^']*|[^\s>]*)(?:(?<!p)review|shopreview|(?<![a-z])rating|recension|omd[öo]me|betyg|avis|testimonial|kommentar|comment))/i;
/* camelCase (starRating, averageRating) : sensible à la casse, sinon le « r »
   de « star » empêche la borne de « rating » ; « decoratingTips » ne compte pas. */
const ATTR_AVIS_CAMEL = /\b(?:[Cc]lass|[Ii]d|[Dd]ata-[\w-]+)\s*=\s*(?:"[^"]*|'[^']*|[^\s>]*)[a-z]Rating/;
const estAttrAvis = (attrs: string) => ATTR_AVIS.test(attrs) || ATTR_AVIS_CAMEL.test(attrs);
const BALISES_VIDES = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/* Conteneurs jamais retirés en bloc (une classe « has-reviews » sur body ne vide pas la page). */
const CONTENEURS = new Set(['html', 'body', 'main', 'form']);

/**
 * Retire du HTML chaque élément d'avis, avec tout son contenu (imbrication
 * suivie). Un élément jamais fermé emporte la fin de la page : sens sûr.
 * Seul le conteneur de la fiche est gardé (on cherche les avis dedans) :
 * plus de 40 % de la page ET porteur du PREMIER <h1> de la page, le titre
 * de la fiche. Un gros bloc d'avis sans ce titre part en entier, même s'il a
 * son propre <h1>Omdömen</h1> (contre-audits Conversion du 8/12).
 * `grosBlocRetire` signale qu'un bloc de plus de 40 % est parti : la fiche
 * était peut-être dedans, l'admin en est averti.
 */
export function retirerAvisDetail(html: string): { html: string; grosBlocRetire: boolean } {
  const source = String(html || '');
  const premierH1 = source.search(/<h1\b/i);
  const ouverture = /<([a-zA-Z][a-zA-Z0-9-]*)\b([^>]*)>/g;
  let sortie = '';
  let reprise = 0;
  let grosBlocRetire = false;
  let m: RegExpExecArray | null;
  while ((m = ouverture.exec(source)) !== null) {
    const nom = m[1].toLowerCase();
    if (!estAttrAvis(m[2]) || BALISES_VIDES.has(nom) || CONTENEURS.has(nom) || /\/\s*$/.test(m[2])) continue;
    const meme = new RegExp(`<(/?)${nom}\\b[^>]*>`, 'gi');
    meme.lastIndex = ouverture.lastIndex;
    let profondeur = 1;
    let fin = -1;
    let n: RegExpExecArray | null;
    while ((n = meme.exec(source)) !== null) {
      if (n[1]) { if (--profondeur === 0) { fin = meme.lastIndex; break; } }
      else if (!/\/\s*>$/.test(n[0])) profondeur++;
    }
    const gros = (fin < 0 ? source.length : fin) - m.index > source.length * 0.4;
    if (fin < 0) fin = source.length; // jamais fermé : la fin part
    else if (gros && premierH1 >= m.index && premierH1 < fin) continue; // conteneur de la fiche : on cherche dedans
    if (gros) grosBlocRetire = true;
    sortie += source.slice(reprise, m.index) + '\n';
    reprise = fin;
    ouverture.lastIndex = fin;
  }
  return { html: sortie + source.slice(reprise), grosBlocRetire };
}

export function retirerAvis(html: string): string {
  return retirerAvisDetail(html).html;
}

/** Affiché sous l'analyse quand un bloc de plus de 40 % marqué « avis » est parti en entier. */
export const AVERTISSEMENT_GROS_BLOC =
  'Un grand bloc marqué « avis » a été retiré de la page. Si la fiche est vide ou incomplète, la page range peut-être la fiche dans ce bloc : complétez-la à la main.';

/** Texte lisible d'une page HTML : sans script, style, avis, navigation ni pied de page ; un bloc par ligne. */
export function texteDePage(html: string, max = TEXTE_MAX): { texte: string; retirees: number; grosBlocAvisRetire: boolean } {
  const sansCode = String(html || '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '\n')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '\n')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, '\n')
    .replace(/<template\b[^>]*>[\s\S]*?<\/template>/gi, '\n')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ');
  const avis = retirerAvisDetail(sansCode);
  const brut = avis.html
    .replace(/<(footer|nav)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:td|th)\s*>/gi, ' | ')
    .replace(/<(?:td|th)\b[^>]*>/gi, ' ')
    .replace(/<\/?(?:p|div|li|ul|ol|dl|dt|dd|tr|table|thead|tbody|tfoot|caption|h[1-6]|section|article|header|main|aside|figure|figcaption|blockquote|details|summary|label|option|form|fieldset|legend|address|pre|hr)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, ' ');
  return { ...lignesSures(decoderEntites(brut), max), grosBlocAvisRetire: avis.grosBlocRetire };
}

/* ─── Données structurées (JSON-LD) ──────────────────────────── */

/** Blocs JSON-LD lisibles de la page (les autres sont ignorés). */
export function blocsJsonLd(html: string): unknown[] {
  const out: unknown[] = [];
  const re = /<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  const source = String(html || '');
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    try { out.push(JSON.parse(m[1].trim())); } catch { /* bloc illisible : ignoré */ }
  }
  return out;
}

const TYPES_PRODUIT = /^(?:Product|ProductGroup|ProductModel|IndividualProduct|SomeProducts)$/;
const estProduit = (o: Record<string, unknown>) =>
  (Array.isArray(o['@type']) ? o['@type'] : [o['@type']]).some(t => typeof t === 'string' && TYPES_PRODUIT.test(t));
/* Jamais parcourus : avis et notes (auteurs), coordonnées et vendeurs. */
const CLES_IGNOREES = /^(?:review|reviews|aggregateRating|author|creator|contactPoint|address|telephone|email|seller|offeredBy|manufacturer|publisher|potentialAction)$/i;

/** Objets produit du JSON-LD (dans @graph, listes et sous-objets), 5 au plus. */
export function produitsJsonLd(blocs: unknown[]): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const parcourir = (v: unknown, profondeur: number) => {
    if (out.length >= 5 || profondeur > 6 || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) { v.slice(0, 50).forEach(x => parcourir(x, profondeur + 1)); return; }
    const o = v as Record<string, unknown>;
    if (estProduit(o)) { out.push(o); return; }
    for (const [k, x] of Object.entries(o)) if (!CLES_IGNOREES.test(k)) parcourir(x, profondeur + 1);
  };
  blocs.forEach(b => parcourir(b, 0));
  return out;
}

const sansBalises = (s: string) => decoderEntites(s.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]*>/g, ' '));

/** Valeur lisible d'un champ JSON-LD (texte, nombre, objet nommé, quantité, liste courte). */
function valeurLd(v: unknown, profondeur = 0): string {
  if (v === null || v === undefined || profondeur > 3) return '';
  if (typeof v === 'string') return sansBalises(v).trim();
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.slice(0, 10).map(x => valeurLd(x, profondeur + 1)).filter(Boolean).join(' ; ');
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (o.value !== undefined && (o.unitText || o.unitCode)) return `${valeurLd(o.value, profondeur + 1)} ${valeurLd(o.unitText ?? o.unitCode, profondeur + 1)}`.trim();
    if (o.name !== undefined && o.value !== undefined) return `${valeurLd(o.name, profondeur + 1)} : ${valeurLd(o.value, profondeur + 1)}`;
    if (o.name !== undefined) return valeurLd(o.name, profondeur + 1);
    if (o.value !== undefined) return valeurLd(o.value, profondeur + 1);
  }
  return '';
}

const CHAMPS_LD: Array<[string, string]> = [
  ['name', 'nom'], ['alternateName', 'autre nom'], ['description', 'description'], ['brand', 'marque'], ['category', 'catégorie'],
  ['gtin13', 'GTIN'], ['gtin', 'GTIN'], ['gtin8', 'GTIN'], ['gtin12', 'GTIN'], ['gtin14', 'GTIN'], ['sku', 'référence'],
  ['weight', 'poids'], ['size', 'format'], ['countryOfOrigin', 'origine'], ['material', 'matière'],
  ['additionalProperty', 'caractéristique'],
];
const CHAMPS_NUTRITION: Array<[string, string]> = [
  ['servingSize', 'portion'], ['calories', 'énergie'], ['fatContent', 'matières grasses'], ['saturatedFatContent', 'dont saturées'],
  ['carbohydrateContent', 'glucides'], ['sugarContent', 'dont sucres'], ['fiberContent', 'fibres'], ['proteinContent', 'protéines'],
  ['saltContent', 'sel'], ['sodiumContent', 'sodium'],
];

/** Offre lisible : prix et devise, sans vendeur. */
function offresLd(v: unknown): Array<{ prix: number; devise: string }> {
  const liste = (Array.isArray(v) ? v : [v]).slice(0, 10);
  const out: Array<{ prix: number; devise: string }> = [];
  for (const x of liste) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const brut = o.price ?? o.lowPrice ?? (o.priceSpecification as any)?.price;
    const prix = typeof brut === 'number' ? brut : Number(String(brut ?? '').replace(/\s/g, '').replace(',', '.'));
    const devise = String(o.priceCurrency ?? (o.priceSpecification as any)?.priceCurrency ?? '').trim().toUpperCase();
    if (Number.isFinite(prix) && prix > 0 && /^[A-Z]{3}$/.test(devise)) out.push({ prix, devise });
  }
  return out;
}

/** Premier prix lisible des données structurées, ou null. */
export function prixJsonLd(produits: Array<Record<string, unknown>>): { montant: number; devise: string } | null {
  for (const p of produits) {
    const o = offresLd(p.offers)[0];
    if (o) return { montant: o.prix, devise: o.devise };
  }
  return null;
}

/** Lignes « champ : valeur » des produits du JSON-LD, filtrées comme le texte de la page. */
export function lignesJsonLd(produits: Array<Record<string, unknown>>, max = LD_MAX): { texte: string; retirees: number } {
  const lignes: string[] = [];
  for (const p of produits) {
    for (const [cle, libelle] of CHAMPS_LD) {
      const v = valeurLd(p[cle]);
      if (v) for (const morceau of v.split('\n')) lignes.push(`${libelle} : ${morceau}`);
    }
    const n = p.nutrition;
    if (n && typeof n === 'object' && !Array.isArray(n)) {
      for (const [cle, libelle] of CHAMPS_NUTRITION) {
        const v = valeurLd((n as Record<string, unknown>)[cle]);
        if (v) lignes.push(`nutrition, ${libelle} : ${v}`);
      }
    }
    for (const o of offresLd(p.offers)) lignes.push(`prix affiché : ${o.prix} ${o.devise}`);
  }
  return lignesSures(lignes.join('\n'), max);
}

/* ─── Demande et réponse ─────────────────────────────────────── */

/** Demande envoyée à la passerelle (Sonnet au plus : ia.gamme_max ou ia.gammes_taches peuvent l'abaisser). */
export function demandeImport(p: { boutique: string; hote: string; donnees: string; texte: string }): DemandeIA {
  const hote = /^[a-z0-9.-]{1,253}$/i.test(p.hote) ? p.hote.toLowerCase() : 'inconnu';
  return {
    boutique: p.boutique,
    engine: MOTEUR_IMPORT,
    tache: TACHE_IMPORT,
    gamme: 'sonnet',
    systeme: SYSTEME_IMPORT,
    consigne: [
      `Site : ${hote}`,
      '',
      'DONNÉES STRUCTURÉES DE LA PAGE :',
      p.donnees.trim() || '(aucune)',
      '',
      'TEXTE DE LA PAGE :',
      p.texte.trim() || '(vide)',
    ].join('\n'),
    schema: SCHEMA_IMPORT,
  };
}

export type PrixSource = { montant: number; devise: string; origine: 'donnees_structurees' | 'texte' };

/**
 * Fiche rendue à la page Import : les champs de la sortie validée, sans
 * prix de vente (0, à saisir), nouveauté cochée, best-seller décoché.
 * Le prix de la page source est rendu à part, pour information.
 */
export function ficheDepuisSortie(sortie: Record<string, unknown>, prixLd: { montant: number; devise: string } | null): Record<string, unknown> {
  const { prix_page, devise_page, ...champs } = sortie;
  let prix_source: PrixSource | null = null;
  if (prixLd) prix_source = { ...prixLd, origine: 'donnees_structurees' };
  else if (typeof prix_page === 'number' && prix_page > 0 && typeof devise_page === 'string' && devise_page !== 'aucune') {
    prix_source = { montant: prix_page, devise: devise_page, origine: 'texte' };
  }
  return { ...champs, price: 0, prix_source, is_new: true, is_bestseller: false };
}

/** Message lisible d'un refus de la passerelle (aucune fiche n'est créée). */
export function messageRefus(motif: MotifNonGenere): { message: string; statut: number } {
  switch (motif) {
    case 'plafond_atteint':
    case 'budget_insuffisant':
    case 'plafond_nul':
      return { statut: 503, message: 'Budget IA du mois atteint : analyse non lancée. Saisis la fiche à la main ou attends le mois prochain.' };
    case 'passerelle_inactive':
    case 'arret':
    case 'moteur_inactif':
    case 'moteur_inconnu':
    case 'niveau_insuffisant':
      return { statut: 503, message: 'IA coupée pour l’import (réglage Croissance) : analyse non lancée.' };
    case 'cadence_depassee':
      return { statut: 429, message: 'Trop d’analyses cette heure-ci : réessaie dans un moment.' };
    case 'cle_absente':
      return { statut: 503, message: 'Clé IA absente du serveur : analyse non lancée.' };
    case 'donnee_personnelle':
      return { statut: 422, message: 'La page contient des coordonnées personnelles qui n’ont pas pu être retirées : analyse non lancée.' };
    case 'demande_trop_longue':
    case 'sortie_trop_longue':
      return { statut: 422, message: 'Page trop longue pour l’analyse.' };
    case 'refus_modele':
    case 'sortie_invalide':
    case 'sortie_tronquee':
    case 'erreur_fournisseur':
      return { statut: 502, message: 'L’IA n’a pas rendu de fiche exploitable : aucune fiche créée, réessaie ou saisis-la à la main.' };
    default:
      return { statut: 500, message: 'Analyse impossible pour le moment.' };
  }
}
