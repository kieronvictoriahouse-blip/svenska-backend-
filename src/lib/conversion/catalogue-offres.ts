import { MODES_DEVIS, type ArticleDevis, type ModeDevis } from './devis';
import { recetteHebergeeAutorisee } from './environnement-recette';

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const NOM = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const PLAFOND_MONTANT = 2_000_000_000;
const BORNES = [
  'taxePb', 'transportMinor', 'emballageMinor', 'preparationMinor', 'fraisPaiementFixeMinor',
  'fraisPaiementPb', 'cotisationsPb', 'autresVariablesMinor', 'acquisitionMinor',
] as const;

export type BornesCoutsOffre = Record<typeof BORNES[number], number>;

export type ColisOffres = {
  poidsMaxGrammes: number;
  tareGrammes: number;
  encombrementMax: number;
  produits: Record<string, { poidsGrammes: number; encombrement: number }>;
};

type ArticleOffre = ArticleDevis & { variant: string | null };
type RegleContextuelle = {
  id: string;
  declencheur: string;
  motif: 'recette' | 'association';
  pertinence: number;
  ajouter: ArticleOffre[];
};
export type CatalogueOffres = {
  boutique: string;
  devise: string;
  version: string;
  source: string;
  expireLe: string;
  plancherMinor: number;
  coutUnitaireParProduit: Record<string, number>;
  coutsParMode: Partial<Record<ModeDevis, BornesCoutsOffre>>;
  colisParMode: Partial<Record<'mondial_relay' | 'domicile_frais', ColisOffres>>;
  regles: RegleContextuelle[];
};

const objet = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const entier = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;

function articleOffre(raw: unknown): ArticleOffre | null {
  if (!objet(raw) || typeof raw.id !== 'string' || !UUID.test(raw.id) || !entier(raw.quantity, 1, 5)) return null;
  const variant = raw.variant ?? null;
  if (variant !== null && (typeof variant !== 'string' || !variant.trim() || variant.length > 255)) return null;
  return { id: raw.id, quantity: raw.quantity, variant };
}

function regleContextuelle(raw: unknown): RegleContextuelle | null {
  if (!objet(raw) || typeof raw.id !== 'string' || !NOM.test(raw.id) ||
      typeof raw.declencheur !== 'string' || !UUID.test(raw.declencheur) ||
      (raw.motif !== 'recette' && raw.motif !== 'association') || !entier(raw.pertinence, 1, 10_000) ||
      !Array.isArray(raw.ajouter) || raw.ajouter.length < 1 || raw.ajouter.length > 2) return null;
  const ajouter: ArticleOffre[] = [];
  for (const rawArticle of raw.ajouter) {
    const article = articleOffre(rawArticle);
    if (!article || article.id === raw.declencheur || ajouter.some(a => a.id === article.id)) return null;
    ajouter.push(article);
  }
  return { id: raw.id, declencheur: raw.declencheur, motif: raw.motif, pertinence: raw.pertinence, ajouter };
}

function bornesMode(raw: unknown): BornesCoutsOffre | null {
  if (!objet(raw)) return null;
  const valide = BORNES.every(cle => entier(raw[cle], 0, cle.endsWith('Pb') ? 10_000 : PLAFOND_MONTANT));
  return valide ? Object.fromEntries(BORNES.map(cle => [cle, raw[cle]])) as BornesCoutsOffre : null;
}

function profilColis(raw: unknown): ColisOffres | null {
  if (!objet(raw) || !entier(raw.poidsMaxGrammes, 300, 30_000) ||
      !entier(raw.tareGrammes, 1, raw.poidsMaxGrammes - 1) || !entier(raw.encombrementMax, 1, 10_000) ||
      !objet(raw.produits)) return null;
  const produits: ColisOffres['produits'] = Object.create(null);
  for (const [id, valeur] of Object.entries(raw.produits)) {
    if (!UUID.test(id) || !objet(valeur) || !entier(valeur.poidsGrammes, 1, raw.poidsMaxGrammes) ||
        !entier(valeur.encombrement, 1, raw.encombrementMax)) return null;
    produits[id] = { poidsGrammes: valeur.poidsGrammes, encombrement: valeur.encombrement };
  }
  return { poidsMaxGrammes: raw.poidsMaxGrammes, tareGrammes: raw.tareGrammes, encombrementMax: raw.encombrementMax, produits };
}


export function lireCatalogueOffres(raw: unknown, at: Date): CatalogueOffres | null {
  if (!objet(raw) || typeof raw.boutique !== 'string' || !/^[a-z]{2,8}$/.test(raw.boutique) ||
      typeof raw.devise !== 'string' || !/^[A-Z]{3}$/.test(raw.devise) ||
      typeof raw.version !== 'string' || !NOM.test(raw.version) ||
      typeof raw.source !== 'string' || !raw.source.trim() || raw.source.length > 256 ||
      typeof raw.expireLe !== 'string' || !(Date.parse(raw.expireLe) > at.valueOf()) ||
      !entier(raw.plancherMinor, 1, PLAFOND_MONTANT) || !Array.isArray(raw.regles) ||
      raw.regles.length < 1 || raw.regles.length > 12 || !objet(raw.coutsParMode) ||
      !objet(raw.coutUnitaireParProduit)) return null;
  const coutUnitaireParProduit: Record<string, number> = Object.create(null);
  for (const [id, cout] of Object.entries(raw.coutUnitaireParProduit)) {
    if (!UUID.test(id) || !entier(cout, 1, PLAFOND_MONTANT)) return null;
    coutUnitaireParProduit[id] = cout;
  }
  const coutsParMode: CatalogueOffres['coutsParMode'] = {};
  for (const mode of MODES_DEVIS) {
    if (!Object.hasOwn(raw.coutsParMode, mode)) continue;
    const regle = bornesMode(raw.coutsParMode[mode]);
    if (!regle) return null;
    coutsParMode[mode] = regle;
  }
  if (!Object.keys(coutsParMode).length) return null;
  const colisParMode: CatalogueOffres['colisParMode'] = {};
  if (raw.colisParMode != null) {
    if (!objet(raw.colisParMode)) return null;
    for (const mode of ['mondial_relay', 'domicile_frais'] as const) {
      if (!Object.hasOwn(raw.colisParMode, mode)) continue;
      const profil = profilColis(raw.colisParMode[mode]);
      if (!profil) return null;
      colisParMode[mode] = profil;
    }
  }
  const regles: RegleContextuelle[] = [];
  for (const rawRegle of raw.regles) {
    const regle = regleContextuelle(rawRegle);
    if (!regle || regles.some(r => r.id === regle.id)) return null;
    regles.push(regle);
  }
  return {
    boutique: raw.boutique, devise: raw.devise, version: raw.version, source: raw.source,
    expireLe: raw.expireLe, plancherMinor: raw.plancherMinor, coutUnitaireParProduit, coutsParMode, colisParMode, regles,
  };
}

function supabaseSurBoucle(env: NodeJS.ProcessEnv): boolean {
  try {
    const cible = new URL(env.NEXT_PUBLIC_SUPABASE_URL || '');
    return cible.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(cible.hostname);
  } catch {
    return false;
  }
}

export function recetteOffresAutorisee(env: NodeJS.ProcessEnv): boolean {
  return env.CONVERSION_OFFRES_RECETTE === '1' && env.VERCEL_ENV !== 'production' &&
    (supabaseSurBoucle(env) || recetteHebergeeAutorisee(env));
}

export function origineTransportOffresRecette(env: NodeJS.ProcessEnv): string | null {
  if (!recetteOffresAutorisee(env) || !supabaseSurBoucle(env) || env.CONVERSION_TRANSPORT_RECETTE !== '1') return null;
  try {
    const cible = new URL(env.LOGSPHER_API_URL || '');
    return cible.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(cible.hostname) &&
      cible.port && !cible.username && !cible.password && cible.pathname === '/' && !cible.search && !cible.hash
      ? cible.origin : null;
  } catch {
    return null;
  }
}

export function recetteTransportOffresAutorisee(env: NodeJS.ProcessEnv): boolean {
  return origineTransportOffresRecette(env) !== null;
}
