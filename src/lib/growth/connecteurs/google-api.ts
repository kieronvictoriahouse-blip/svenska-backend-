/* ═══════════════════════════════════════════════════════════════
   CONNECTEURS GOOGLE — POINTS D'ACCÈS, VERSIONS, QUOTAS (G01)

   Lecture seule. Aucun appel de ce dossier n'écrit chez Google :
   Search Console (searchAnalytics.query, sitemaps.list,
   urlInspection.index.inspect), Merchant API (products.list,
   reports.search) et GA4 Data API (runReport) sont tous des lectures,
   même quand la méthode HTTP est POST.

   Toutes les adresses et versions d'API sont ici, et nulle part
   ailleurs. Vérifiées sur la documentation officielle le 2026-12-06,
   sauf les lignes marquées « À VÉRIFIER ».
   ═══════════════════════════════════════════════════════════════ */

const enc = encodeURIComponent;

export const GOOGLE = {
  /** Échange du JWT du compte de service contre un jeton d'accès. */
  jeton: 'https://oauth2.googleapis.com/token',

  /** Fédération d'identité (sans clé) : jeton OIDC Vercel → STS Google → compte de service. */
  federation: {
    sts: 'https://sts.googleapis.com/v1/token',
    audience: (numeroProjet: string, pool: string, fournisseur: string) =>
      `//iam.googleapis.com/projects/${enc(numeroProjet)}/locations/global/workloadIdentityPools/${enc(pool)}/providers/${enc(fournisseur)}`,
    generateAccessToken: (compte: string) =>
      `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${enc(compte)}:generateAccessToken`,
    /** Portée du jeton fédéré intermédiaire, qui ne sert qu'à l'emprunt d'identité. */
    porteeIntermediaire: 'https://www.googleapis.com/auth/cloud-platform',
  },

  /** Portées en lecture seule, les seules que google-auth accepte. */
  portees: {
    gsc: 'https://www.googleapis.com/auth/webmasters.readonly',
    ga4: 'https://www.googleapis.com/auth/analytics.readonly',
    // Merchant API n'offre aucune portée en lecture seule : « content » est
    // la seule qu'elle accepte. Ce code n'appelle que des lectures.
    merchant: 'https://www.googleapis.com/auth/content',
  },

  gsc: {
    /** Search Console API v3. Le site (« https://www.exemple.fr/ » ou
        « sc-domain:exemple.fr ») est encodé en entier dans le chemin. */
    searchAnalytics: (site: string) => `https://www.googleapis.com/webmasters/v3/sites/${enc(site)}/searchAnalytics/query`,
    // À VÉRIFIER : sitemaps.list (même API v3) et la forme de sa réponse
    // ({ sitemap: [{ path, ... }] }) n'ont pas été relues sur la documentation.
    sitemaps: (site: string) => `https://www.googleapis.com/webmasters/v3/sites/${enc(site)}/sitemaps`,
    inspection: 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect',
    /** 1 à 25 000 lignes par appel ; pagination par startRow. */
    lignesParPage: 25_000,
    /** Données disponibles sur 16 mois. */
    historiqueMois: 16,
    /** Quota d'inspection : 2 000 par jour et 600 par minute pour un même site. */
    quotaInspectionsJour: 2_000,
  },

  merchant: {
    /** Merchant API v1 (l'API Content for Shopping est arrêtée). */
    produits: (compte: string) => `https://merchantapi.googleapis.com/products/v1/accounts/${enc(compte)}/products`,
    rapports: (compte: string) => `https://merchantapi.googleapis.com/reports/v1/accounts/${enc(compte)}/reports:search`,
    /** products.list : 1 000 au plus par page. */
    produitsParPage: 1_000,
    /** reports.search : 100 000 au plus par page. */
    lignesRapportParPage: 10_000,
  },

  ga4: {
    /** GA4 Data API v1beta. */
    runReport: (propriete: string) => `https://analyticsdata.googleapis.com/v1beta/properties/${enc(propriete)}:runReport`,
    /** 250 000 lignes au plus par appel. */
    lignesParPage: 100_000,
  },
} as const;

/** Délai maximal d'un appel HTTP. */
export const DELAI_REQUETE_MS = 30_000;

/* ─── Types communs ─────────────────────────────────────────────── */

export type ReponseHttp = { ok: boolean; status: number; text(): Promise<string> };
export type InitHttp = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  cache?: 'no-store';
};
/** Le `fetch` global convient ; les tests injectent une doublure. */
export type FetchLike = (url: string, init?: InitHttp) => Promise<ReponseHttp>;

/** Accès donné à chaque connecteur : rien d'autre (modules purs). */
export type AccesGoogle = {
  fetch: FetchLike;
  token: string;
  /** Pause entre deux essais (remplacée par les tests). */
  attendre?: (ms: number) => Promise<void>;
};

/* ─── Erreurs typées ────────────────────────────────────────────── */

/** Variable d'environnement absente : la source n'est pas branchée. */
export class SourceNonConfiguree extends Error {
  readonly nonConfiguree = true;
  readonly manquants: string[];
  constructor(manquants: string[]) {
    super(`Non configuré : ${manquants.join(', ')} absent${manquants.length > 1 ? 's' : ''}`);
    this.name = 'SourceNonConfiguree';
    this.manquants = manquants;
  }
}

/** Variable présente mais inutilisable (JSON illisible, clé invalide…). */
export class ErreurConfiguration extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ErreurConfiguration';
  }
}

/** Réponse d'erreur d'une API Google (ou réseau : statut 0). */
export class ErreurApiGoogle extends Error {
  readonly service: string;
  readonly statut: number;
  readonly etat: string | null;
  constructor(service: string, statut: number, etat: string | null, message: string) {
    super(`${service} : HTTP ${statut}${etat ? ` ${etat}` : ''} — ${message}`.slice(0, 500));
    this.name = 'ErreurApiGoogle';
    this.service = service;
    this.statut = statut;
    this.etat = etat;
  }
}

/* ─── Appel HTTP avec reprise sur 429 et 5xx ────────────────────── */

const pause = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const REPRISE = new Set([0, 429, 500, 502, 503, 504]);

export async function appelerGoogle<T = any>(
  acces: AccesGoogle,
  service: string,
  url: string,
  options: { methode?: 'GET' | 'POST'; corps?: unknown; essais?: number } = {},
): Promise<T> {
  const essais = Math.max(1, options.essais ?? 3);
  const attendre = acces.attendre ?? pause;
  const methode = options.methode ?? (options.corps === undefined ? 'GET' : 'POST');
  let derniere: ErreurApiGoogle | null = null;

  for (let essai = 1; essai <= essais; essai++) {
    if (essai > 1) await attendre(1000 * 2 ** (essai - 2));
    let rep: ReponseHttp;
    try {
      rep = await acces.fetch(url, {
        method: methode,
        headers: {
          authorization: `Bearer ${acces.token}`,
          accept: 'application/json',
          ...(options.corps === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: options.corps === undefined ? undefined : JSON.stringify(options.corps),
        signal: AbortSignal.timeout(DELAI_REQUETE_MS),
        cache: 'no-store',
      });
    } catch (e: any) {
      derniere = new ErreurApiGoogle(service, 0, null, `réseau : ${String(e?.message || e)}`);
      continue;
    }
    const texte = await rep.text();
    if (rep.ok) {
      if (!texte) return {} as T;
      try { return JSON.parse(texte) as T; }
      catch { throw new ErreurApiGoogle(service, rep.status, null, 'réponse illisible (JSON attendu)'); }
    }
    derniere = erreurDepuisReponse(service, rep.status, texte);
    if (!REPRISE.has(rep.status)) throw derniere;
  }
  throw derniere!;
}

/** Erreur Google standard : { error: { code, message, status } }. */
export function erreurDepuisReponse(service: string, statut: number, texte: string): ErreurApiGoogle {
  let etat: string | null = null;
  let message = texte.slice(0, 300) || 'réponse vide';
  try {
    const j = JSON.parse(texte);
    const err = j?.error;
    if (err && typeof err === 'object') {
      etat = typeof err.status === 'string' ? err.status : null;
      if (typeof err.message === 'string') message = err.message;
    } else if (typeof err === 'string') {
      // Format OAuth : { error, error_description }
      etat = err;
      if (typeof j.error_description === 'string') message = j.error_description;
    }
  } catch { /* texte brut */ }
  return new ErreurApiGoogle(service, statut, etat, message.slice(0, 300));
}

/* ─── Dates (AAAA-MM-JJ, calendrier grégorien, sans fuseau) ─────── */

const JOUR_MS = 86_400_000;
const enJour = (t: number) => new Date(t).toISOString().slice(0, 10);
const versMs = (jour: string) => Date.parse(jour + 'T00:00:00Z');

export function estJour(s: unknown): s is string {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(versMs(s));
}

export function decaler(jour: string, jours: number): string {
  return enJour(versMs(jour) + jours * JOUR_MS);
}

/** Même jour, `mois` mois plus tôt (borné au dernier jour du mois). */
export function moisAvant(jour: string, mois: number): string {
  const [a, m, j] = jour.split('-').map(Number);
  const premier = new Date(Date.UTC(a, m - 1 - mois, 1));
  const fin = new Date(Date.UTC(premier.getUTCFullYear(), premier.getUTCMonth() + 1, 0)).getUTCDate();
  return enJour(Date.UTC(premier.getUTCFullYear(), premier.getUTCMonth(), Math.min(j, fin)));
}

export const plusTot = (a: string, b: string) => (a < b ? a : b);
export const plusTard = (a: string, b: string) => (a > b ? a : b);

/** Découpe [du, au] (inclus) en tranches de `taille` jours, de la plus ancienne à la plus récente. */
export function decouper(du: string, au: string, taille: number): Array<{ du: string; au: string }> {
  const out: Array<{ du: string; au: string }> = [];
  if (!estJour(du) || !estJour(au) || du > au || taille < 1) return out;
  for (let debut = du; debut <= au; debut = decaler(debut, taille)) {
    out.push({ du: debut, au: plusTot(decaler(debut, taille - 1), au) });
  }
  return out;
}

/** Texte borné : une clé primaire n'accepte pas de valeur démesurée. */
export function borne(s: unknown, max = 1000): string {
  const t = s == null ? '' : String(s);
  return t.length > max ? t.slice(0, max) : t;
}
