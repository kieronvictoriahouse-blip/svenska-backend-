import { createSign } from 'node:crypto';
import { ErreurApiGoogle, ErreurConfiguration, GOOGLE, SourceNonConfiguree, erreurDepuisReponse, type FetchLike, type ReponseHttp } from './google-api';

/* ═══════════════════════════════════════════════════════════════
   JETON D'ACCÈS DU COMPTE DE SERVICE GOOGLE (G01)

   Identifiants : variable GOOGLE_SA_JSON, le fichier JSON de la clé du
   compte de service, collé brut ou encodé en base64. Le JWT est signé
   en RS256 avec node:crypto, puis échangé contre un jeton d'accès
   gardé en mémoire jusqu'à peu avant son expiration.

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
  if (!brut) throw new SourceNonConfiguree(['GOOGLE_SA_JSON']);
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

export async function jetonAcces(
  portees: string[],
  opts: { fetch?: FetchLike; env?: Env; maintenant?: () => number } = {},
): Promise<string> {
  if (!portees.length) throw new ErreurConfiguration('Aucune portée demandée');
  const interdite = portees.find(p => !PORTEES_PERMISES.includes(p));
  if (interdite) throw new ErreurConfiguration(`Portée refusée (lecture seule exigée) : ${interdite}`);

  const compte = lireCompteService(opts.env);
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
