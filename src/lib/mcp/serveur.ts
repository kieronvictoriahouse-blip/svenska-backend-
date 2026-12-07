/* ═══════════════════════════════════════════════════════════════════
   Transport HTTP du serveur MCP (Streamable HTTP, mode sans session)

   POST /api/mcp : un message JSON-RPC → une réponse JSON (ou 202 pour
   une notification). Pas de flux SSE : aucun outil n'envoie de
   notification au client, et une fonction Vercel ne garde pas de
   connexion ouverte. GET et DELETE → 405, ce que la spécification
   prévoit pour un serveur sans flux ni session.

   Ordre des contrôles (chaque refus est final) :
     1. serveur allumé (MCP_ACTIF) — sinon 404, rien n'est révélé ;
     2. Origin (anti DNS rebinding) ;
     3. taille et type du corps ;
     4. jeton Bearer (RFC 6750 / 9728) — 401 avec l'adresse des métadonnées ;
     5. limites de débit par personne et assistant ;
     6. version de protocole annoncée ;
     7. message JSON-RPC (pas de lot : retiré du protocole en 2025-06-18).
   Tout appel authentifié est journalisé (mcp.journal, sans contenu).
   ═══════════════════════════════════════════════════════════════════ */
import { PORTEES_LISTE, VERSIONS_PROTOCOLE, type ConfigMcp } from './config';
import { verifierAcces } from './oauth';
import { traiterMessage, type EnvironnementProtocole } from './protocole';
import type { Acteur, Magasin, Outil, Pont } from './types';

export const TAILLE_MAX_REQUETE = 64 * 1024;

export type DependancesServeur = {
  magasin: Magasin;
  config: ConfigMcp;
  outils: readonly Outil[];
  db: any;
  pontPour: (a: Acteur) => Pont;
  maintenant?: () => Date;
};

const ENTETES_BASE: Record<string, string> = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

function entetesCors(origine: string | null, c: ConfigMcp): Record<string, string> {
  if (!origine || !c.originesNavigateur.includes(origine)) return {};
  return {
    'Access-Control-Allow-Origin': origine,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, content-type, mcp-protocol-version, accept',
    'Access-Control-Expose-Headers': 'WWW-Authenticate',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };
}

function json(corps: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(corps), { status, headers: { ...ENTETES_BASE, 'Content-Type': 'application/json', ...extra } });
}

function vide(status: number, extra: Record<string, string> = {}): Response {
  return new Response(null, { status, headers: { ...ENTETES_BASE, ...extra } });
}

export function urlMetadonneesRessource(c: ConfigMcp): string {
  return `${c.origine}/.well-known/oauth-protected-resource/api/mcp`;
}

function defiBearer(c: ConfigMcp, erreur?: { code: string; description: string }): string {
  const parts = [`Bearer resource_metadata="${urlMetadonneesRessource(c)}"`, `scope="${PORTEES_LISTE.join(' ')}"`];
  if (erreur) parts.push(`error="${erreur.code}"`, `error_description="${erreur.description.replace(/["\\]/g, '')}"`);
  return parts.join(', ');
}

/** L'Origin d'un navigateur doit être la nôtre ou une origine déclarée ; un client serveur n'en envoie pas. */
export function origineAcceptee(origine: string | null, c: ConfigMcp): boolean {
  if (!origine) return true;
  return origine === c.origine || c.originesNavigateur.includes(origine);
}

export async function traiterPost(req: Request, d: DependancesServeur): Promise<Response> {
  const c = d.config;
  if (!c.actif || !c.origine) return vide(404);
  const origine = req.headers.get('origin');
  const cors = entetesCors(origine, c);
  if (!origineAcceptee(origine, c)) return json({ error: 'origin_refusee' }, 403);

  const type = (req.headers.get('content-type') || '').toLowerCase();
  if (!type.startsWith('application/json')) return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Content-Type application/json attendu' } }, 415, cors);
  const accepte = (req.headers.get('accept') || '*/*').toLowerCase();
  if (!/(application\/json|\*\/\*|application\/\*)/.test(accepte)) return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Accept doit inclure application/json' } }, 406, cors);
  const longueur = Number(req.headers.get('content-length') || 0);
  if (longueur > TAILLE_MAX_REQUETE) return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Requête trop volumineuse' } }, 413, cors);

  // Authentification avant toute lecture du corps.
  const v = await verifierAcces(d.magasin, req.headers.get('authorization'), c);
  if ('erreur' in v) {
    if (v.erreur === 'absent') return json({ error: 'unauthorized', error_description: v.description }, 401, { ...cors, 'WWW-Authenticate': defiBearer(c) });
    // Jeton faux, expiré, révoqué, profil coupé ou assistant révoqué : 401 invalid_token, le client doit se reconnecter.
    // Journal borné : un flot de faux jetons ne remplit pas mcp.journal (120 lignes par minute au plus).
    if (await d.magasin.compter('refus:auth', 60, 120)) {
      await d.magasin.journaliser({ user_id: null, client_id: null, methode: 'auth', outil: null, niveau: null, resultat: 'refuse', duree_ms: null, octets: null, detail: v.description.slice(0, 300) });
    }
    return json({ error: 'invalid_token', error_description: v.description }, 401, { ...cors, 'WWW-Authenticate': defiBearer(c, { code: 'invalid_token', description: v.description }) });
  }
  const acteur = v.acteur;
  const debut = Date.now();
  const journal = (l: { methode: string; outil?: string | null; niveau?: number | null; resultat: 'ok' | 'refuse' | 'erreur' | 'limite' | 'arret' | 'invalide'; octets?: number | null; detail?: string | null; duree?: number | null }) =>
    d.magasin.journaliser({ user_id: acteur.userId, client_id: acteur.clientId, methode: l.methode.slice(0, 40), outil: l.outil ?? null, niveau: l.niveau ?? null, resultat: l.resultat, duree_ms: l.duree ?? Date.now() - debut, octets: l.octets ?? null, detail: l.detail ?? null });

  const reglages = await d.magasin.reglages();
  const parMinute = Math.max(1, Number(reglages['limite.appels_minute']) || 30);
  const parJour = Math.max(1, Number(reglages['limite.appels_jour']) || 1500);
  const okMinute = await d.magasin.compter(`m:${acteur.userId}:${acteur.clientId}`, 60, parMinute);
  const okJour = okMinute && await d.magasin.compter(`j:${acteur.userId}`, 86_400, parJour);
  if (!okMinute || !okJour) {
    await journal({ methode: 'limite', resultat: 'limite', detail: okMinute ? 'limite journalière' : 'limite par minute' });
    return json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: `Limite d’appels atteinte (${okMinute ? parJour + ' par jour' : parMinute + ' par minute'}). Réessayer plus tard.` } }, 429, { ...cors, 'Retry-After': okMinute ? '3600' : '60' });
  }

  const versionEntete = req.headers.get('mcp-protocol-version');
  if (versionEntete && !(VERSIONS_PROTOCOLE as readonly string[]).includes(versionEntete)) {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: `Version de protocole non prise en charge : ${versionEntete.slice(0, 20)}` } }, 400, cors);
  }

  let texte: string;
  try { texte = await req.text(); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Corps illisible' } }, 400, cors); }
  if (texte.length > TAILLE_MAX_REQUETE) return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Requête trop volumineuse' } }, 413, cors);
  let msg: any;
  try { msg = JSON.parse(texte); } catch {
    await journal({ methode: 'analyse', resultat: 'invalide', detail: 'JSON invalide' });
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON invalide' } }, 400, cors);
  }
  if (Array.isArray(msg)) return json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Lots JSON-RPC non pris en charge' } }, 400, cors);

  const maintenant = d.maintenant ? d.maintenant() : new Date();
  const env: EnvironnementProtocole = {
    acteur,
    outils: [...d.outils],
    desactives: await d.magasin.outilsDesactives(),
    arret: reglages['arret_urgence'] === true,
    limiteOctets: Math.min(200_000, Math.max(8_000, Number(reglages['limite.octets_reponse']) || 60_000)),
    contexte: { magasin: d.magasin, config: c, reglages, pont: d.pontPour(acteur), maintenant, db: d.db },
    apres: async i => journal({ methode: 'tools/call', outil: i.outil, niveau: i.niveau, resultat: i.resultat, octets: i.octets, detail: i.detail, duree: i.duree }),
  };
  const reponse = await traiterMessage(msg, env);
  if (msg?.method && msg.method !== 'tools/call') {
    await journal({ methode: String(msg.method), resultat: reponse && 'error' in reponse ? 'invalide' : 'ok' });
  }
  if (reponse === null) return vide(202, cors);
  return json(reponse, 200, cors);
}

export function traiterOptions(req: Request, c: ConfigMcp): Response {
  if (!c.actif) return vide(404);
  const cors = entetesCors(req.headers.get('origin'), c);
  return vide(Object.keys(cors).length ? 204 : 403, cors);
}

export function refuserMethode(c: ConfigMcp): Response {
  if (!c.actif) return vide(404);
  return json({ jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Méthode non autorisée : ce serveur accepte seulement POST (pas de flux SSE ni de session).' } }, 405, { Allow: 'POST, OPTIONS' });
}
