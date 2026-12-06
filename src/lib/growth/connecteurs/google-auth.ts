import { createSign } from 'node:crypto';
import { ErreurApiGoogle, ErreurConfiguration, GOOGLE, SourceNonConfiguree, erreurDepuisReponse, type FetchLike, type ReponseHttp } from './google-api';

/* ═══════════════════════════════════════════════════════════════
   JETON D'ACCÈS DU COMPTE DE SERVICE GOOGLE (G01)

   Deux modes, choisis par l'environnement :

   1. Fédération d'identité, SANS CLÉ (préféré). Variables :
      GCP_PROJECT_NUMBER, GCP_WORKLOAD_IDENTITY_POOL_ID,
      GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID, GCP_SERVICE_ACCOUNT_EMAIL.
      Le jeton OIDC que Vercel remet à chaque exécution (en-tête
      x-vercel-oidc-token, durée 2 h) est échangé au STS de Google, puis
      sert à emprunter l'identité du compte de service le temps d'une
      heure. Aucun secret n'est stocké nulle part.

   2. Clé de compte de service (repli) : variable GOOGLE_SA_JSON, le
      fichier JSON de la clé, brut ou en base64. Le JWT est signé en
      RS256 avec node:crypto, puis échangé contre un jeton d'accès.

   Dans les deux cas, le jeton est gardé en mémoire jusqu'à peu avant
   son expiration.

   Portées en lecture seule uniquement. Ce code ne demande jamais une
   portée d'écriture et n'écrit jamais chez Google : la seule portée
   Merchant existante (« content ») ne sert qu'à des lectures.

   La clé privée ne sort jamais de ce module : elle n'apparaît dans
   aucun message d'erreur ni aucun journal.
   ═══════════════════════════════════════════════════════════════ */

export type CompteService = { client_email: string; private_key: string; private_key_id?: string };

const PORTEES_PERMISES: readonly string[] = Object.values(GOOGLE.portees);
/** Le jeton est renouvelé 5 minutes avant son expiration. */
const MARGE_EXPIRATION_S = 300;
/** Durée de vie demandée pour le JWT (maximum Google : 1 h). */
const DUREE_JWT_S = 3600;

type Env = Record<string, string | undefined>;

/** Lit GOOGLE_SA_JSON (JSON brut ou base64). Absente : SourceNonConfiguree. */
export function lireCompteService(env: Env = process.env): CompteService {
  const brut = (env.GOOGLE_SA_JSON || '').trim();
  if (!brut) throw new SourceNonConfiguree(['GCP_SERVICE_ACCOUNT_EMAIL (fédération) ou GOOGLE_SA_JSON']);
  const texte = brut.startsWith('{') ? brut : Buffer.from(brut, 'base64').toString('utf8');
  let json: any;
  try { json = JSON.parse(texte); }
  catch { throw new ErreurConfiguration('GOOGLE_SA_JSON illisible : ni JSON, ni JSON encodé en base64'); }
  if (!json || typeof json !== 'object') throw new ErreurConfiguration('GOOGLE_SA_JSON illisible');
  if (json.type && json.type !== 'service_account') throw new ErreurConfiguration('GOOGLE_SA_JSON doit être une clé de compte de service');
  if (typeof json.client_email !== 'string' || typeof json.private_key !== 'string' || !json.client_email || !json.private_key) {
    throw new ErreurConfiguration('GOOGLE_SA_JSON incomplet : client_email ou private_key absent');
  }
  return {
    client_email: json.client_email,
    // Une clé recopiée dans une variable garde parfois des « \n » littéraux.
    private_key: json.private_key.replace(/\\n/g, '\n'),
    private_key_id: typeof json.private_key_id === 'string' ? json.private_key_id : undefined,
  };
}

const b64url = (s: string | Buffer) => Buffer.from(s).toString('base64url');

/** JWT signé RS256, à échanger au point d'accès OAuth de Google. */
export function construireJwt(compte: CompteService, portees: string[], maintenantS: number): string {
  const entete = { alg: 'RS256', typ: 'JWT', ...(compte.private_key_id ? { kid: compte.private_key_id } : {}) };
  const charge = {
    iss: compte.client_email,
    scope: portees.join(' '),
    aud: GOOGLE.jeton,
    iat: maintenantS,
    exp: maintenantS + DUREE_JWT_S,
  };
  const aSigner = `${b64url(JSON.stringify(entete))}.${b64url(JSON.stringify(charge))}`;
  let signature: Buffer;
  try {
    signature = createSign('RSA-SHA256').update(aSigner).sign(compte.private_key);
  } catch {
    throw new ErreurConfiguration('GOOGLE_SA_JSON : clé privée illisible');
  }
  return `${aSigner}.${b64url(signature)}`;
}

/* Cache en mémoire, par compte et par jeu de portées. Il vit le temps de
   l'instance serverless : un passage du cron n'échange qu'un JWT par API. */
const cache = new Map<string, { jeton: string; expireS: number }>();

export function viderCacheJetons() {
  cache.clear();
}

/* ─── Fédération d'identité (sans clé) ──────────────────────────── */

export type Federation = { numeroProjet: string; pool: string; fournisseur: string; compte: string };

const VARIABLES_FEDERATION = [
  'GCP_PROJECT_NUMBER', 'GCP_WORKLOAD_IDENTITY_POOL_ID',
  'GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID', 'GCP_SERVICE_ACCOUNT_EMAIL',
] as const;

/** Configuration de fédération complète, ou null si aucune variable n'est posée. */
export function lireFederation(env: Env = process.env): Federation | null {
  const v = (n: string) => (env[n] || '').trim();
  const posees = VARIABLES_FEDERATION.filter(n => v(n));
  if (!posees.length) return null;
  if (posees.length < VARIABLES_FEDERATION.length) {
    throw new ErreurConfiguration('Fédération Google incomplète : ' + VARIABLES_FEDERATION.filter(n => !v(n)).join(', '));
  }
  if (!/^\d+$/.test(v('GCP_PROJECT_NUMBER'))) throw new ErreurConfiguration('GCP_PROJECT_NUMBER attend le numéro du projet (chiffres)');
  if (!/^[^@\s]+@[^@\s]+\.iam\.gserviceaccount\.com$/.test(v('GCP_SERVICE_ACCOUNT_EMAIL'))) {
    throw new ErreurConfiguration('GCP_SERVICE_ACCOUNT_EMAIL attend l’adresse d’un compte de service');
  }
  return {
    numeroProjet: v('GCP_PROJECT_NUMBER'),
    pool: v('GCP_WORKLOAD_IDENTITY_POOL_ID'),
    fournisseur: v('GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID'),
    compte: v('GCP_SERVICE_ACCOUNT_EMAIL'),
  };
}

/** Une identité Google est-elle configurée (fédération ou clé) ? */
export function identiteGoogleConfiguree(env: Env = process.env): boolean {
  return VARIABLES_FEDERATION.some(n => (env[n] || '').trim()) || !!(env.GOOGLE_SA_JSON || '').trim();
}

/**
 * Jeton OIDC de l'exécution Vercel en cours. Même ordre de lecture que
 * @vercel/oidc, sans dépendance : en-tête de la requête (contexte de
 * requête Vercel), puis variable VERCEL_OIDC_TOKEN (développement local).
 * Jamais mis en cache : il change à chaque exécution.
 */
export function jetonOidcVercel(env: Env = process.env): string | null {
  try {
    const contexte = (globalThis as any)[Symbol.for('@vercel/request-context')]?.get?.();
    const entetes = contexte?.headers;
    const brut = typeof entetes?.get === 'function' ? entetes.get('x-vercel-oidc-token') : entetes?.['x-vercel-oidc-token'];
    if (typeof brut === 'string' && brut) return brut;
  } catch { /* hors d'une exécution Vercel */ }
  const v = (env.VERCEL_OIDC_TOKEN || '').trim();
  return v || null;
}

async function appelJson(f: FetchLike, api: string, url: string, init: Parameters<FetchLike>[1]): Promise<any> {
  let rep: ReponseHttp;
  try {
    rep = await f(url, { ...init, signal: AbortSignal.timeout(15_000), cache: 'no-store' });
  } catch (e: any) {
    throw new ErreurApiGoogle(api, 0, null, `réseau : ${String(e?.message || e)}`);
  }
  const texte = await rep.text();
  if (!rep.ok) throw erreurDepuisReponse(api, rep.status, texte);
  try { return JSON.parse(texte); } catch { throw new ErreurApiGoogle(api, rep.status, null, 'réponse illisible'); }
}

async function jetonFedere(
  fed: Federation, portees: string[], f: FetchLike, jetonOidc: string, maintenantS: number,
): Promise<{ jeton: string; expireS: number }> {
  // 1. Jeton OIDC Vercel → jeton fédéré Google (STS).
  const sts = await appelJson(f, 'sts', GOOGLE.federation.sts, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      audience: GOOGLE.federation.audience(fed.numeroProjet, fed.pool, fed.fournisseur),
      scope: GOOGLE.federation.porteeIntermediaire,
      requested_token_type: 'urn:ietf:params:oauth:token-type:access_token',
      subject_token: jetonOidc,
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
    }).toString(),
  });
  if (typeof sts?.access_token !== 'string') throw new ErreurApiGoogle('sts', 200, null, 'réponse sans access_token');

  // 2. Emprunt d'identité du compte de service, avec les seules portées en lecture demandées.
  const sa = await appelJson(f, 'iamcredentials', GOOGLE.federation.generateAccessToken(fed.compte), {
    method: 'POST',
    headers: { authorization: `Bearer ${sts.access_token}`, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ scope: portees, lifetime: '3600s' }),
  });
  if (typeof sa?.accessToken !== 'string') throw new ErreurApiGoogle('iamcredentials', 200, null, 'réponse sans accessToken');
  const expire = Date.parse(String(sa.expireTime || ''));
  return { jeton: sa.accessToken, expireS: Number.isFinite(expire) ? Math.floor(expire / 1000) : maintenantS + 3600 };
}

export async function jetonAcces(
  portees: string[],
  opts: { fetch?: FetchLike; env?: Env; maintenant?: () => number; jetonOidc?: () => string | null } = {},
): Promise<string> {
  if (!portees.length) throw new ErreurConfiguration('Aucune portée demandée');
  const interdite = portees.find(p => !PORTEES_PERMISES.includes(p));
  if (interdite) throw new ErreurConfiguration(`Portée refusée (lecture seule exigée) : ${interdite}`);

  const env = opts.env ?? process.env;
  const fed = lireFederation(env);
  if (fed) {
    const maintenantS = Math.floor((opts.maintenant ?? Date.now)() / 1000);
    const cle = `wif|${fed.compte}|${[...portees].sort().join(' ')}`;
    const connu = cache.get(cle);
    if (connu && connu.expireS - MARGE_EXPIRATION_S > maintenantS) return connu.jeton;
    const oidc = (opts.jetonOidc ?? (() => jetonOidcVercel(env)))();
    if (!oidc) {
      throw new ErreurConfiguration('Jeton OIDC Vercel absent : activer « OIDC Federation » sur le projet Vercel, ou exécuter sur Vercel');
    }
    const r = await jetonFedere(fed, portees, opts.fetch ?? ((url, init) => fetch(url, init)), oidc, maintenantS);
    cache.set(cle, r);
    return r.jeton;
  }

  const compte = lireCompteService(env);
  const maintenantS = Math.floor((opts.maintenant ?? Date.now)() / 1000);
  const cle = `${compte.client_email}|${[...portees].sort().join(' ')}`;
  const connu = cache.get(cle);
  if (connu && connu.expireS - MARGE_EXPIRATION_S > maintenantS) return connu.jeton;

  const assertion = construireJwt(compte, portees, maintenantS);
  const f = opts.fetch ?? ((url, init) => fetch(url, init));
  let rep: ReponseHttp;
  try {
    rep = await f(GOOGLE.jeton, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
      signal: AbortSignal.timeout(15_000),
      cache: 'no-store',
    });
  } catch (e: any) {
    throw new ErreurApiGoogle('oauth', 0, null, `réseau : ${String(e?.message || e)}`);
  }
  const texte = await rep.text();
  if (!rep.ok) throw erreurDepuisReponse('oauth', rep.status, texte);
  let json: any;
  try { json = JSON.parse(texte); } catch { json = null; }
  if (!json || typeof json.access_token !== 'string') {
    throw new ErreurApiGoogle('oauth', rep.status, null, 'réponse sans access_token');
  }
  const duree = Number(json.expires_in) > 0 ? Number(json.expires_in) : 3600;
  cache.set(cle, { jeton: json.access_token, expireS: maintenantS + duree });
  return json.access_token;
}
