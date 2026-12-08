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
     5. version de protocole annoncée ;
     6. message JSON-RPC (pas de lot : retiré du protocole en 2025-06-18) ;
     7. limites de débit : appels d'outils par personne et assistant (minute)
        et par personne (jour de Paris) ; le reste hors quota, avec un
        plafond anti-emballement ; un refus ne consomme rien et donne le
        délai exact avant le prochain appel.
   Tout appel authentifié est journalisé (mcp.journal, sans contenu).
   ═══════════════════════════════════════════════════════════════════ */
import { PORTEES_LISTE, VERSIONS_PROTOCOLE, type ConfigMcp } from './config';
import { verifierAcces } from './oauth';
import { traiterMessage, type EnvironnementProtocole } from './protocole';
import type { Acteur, Magasin, Outil, Pont } from './types';

export const TAILLE_MAX_REQUETE = 64 * 1024;
/** Valeurs de repli si le réglage manque (alignées sur les réglages posés le 8/12 ; la migration 504 relève
 *  ceux restés aux valeurs de départ). */
export const LIMITE_MINUTE_DEFAUT = 30;
export const LIMITE_JOUR_DEFAUT = 300;
/** Toute requête qui n'est pas un appel d'outil (initialize, tools/list, notifications, ping…) : hors quota,
 *  seulement un plafond large contre l'emballement d'un client. */
export const LIMITE_PROTOCOLE_MINUTE = 120;

const partiesParis = (d: Date) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })
  .formatToParts(d).map(x => [x.type, x.value]));
const decalageParis = (d: Date) => { const p = partiesParis(d); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - Math.floor(d.getTime() / 1000) * 1000; };
/** Prochain minuit à Paris (fin de la fenêtre « jour » de mcp.consommer_appel). Les changements d'heure ont
 *  lieu vers 1 h UTC, jamais dans les trois heures qui précèdent minuit : le décalage y est celui de minuit. */
export function finJourParis(d: Date): Date {
  const p = partiesParis(d);
  const minuitMural = Date.UTC(+p.year, +p.month - 1, +p.day + 1);
  return new Date(minuitMural - decalageParis(new Date(minuitMural - 3 * 3_600_000)));
}
/** Secondes entières avant la fin de la fenêtre (minute UTC en cours, ou journée de Paris), au moins 1. */
export function delaiAvantFin(maintenant: Date, fenetre: 'minute' | 'jour'): number {
  const fin = fenetre === 'minute' ? (Math.floor(maintenant.getTime() / 60_000) + 1) * 60_000 : finJourParis(maintenant).getTime();
  return Math.max(1, Math.ceil((fin - maintenant.getTime()) / 1000));
}
export function dureeLisible(s: number): string {
  if (s < 60) return `${s} s`;
  const min = Math.ceil(s / 60);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), r = min % 60;
  return r ? `${h} h ${String(r).padStart(2, '0')}` : `${h} h`;
}
const heureParis = (d: Date) => new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(d);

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

  /* Limites (correctif opérationnel 8/12) : seuls les appels d'outils comptent pour le quota par minute (par
     personne et assistant) et par jour (par personne, journée de Paris). Le reste (initialize, tools/list,
     notifications, ping…), refait à chaque conversation, n'a qu'un plafond large anti-emballement. Un refus
     ne consomme rien (mcp.consommer_appel, un seul aller-retour) et donne le délai exact avant le prochain appel. */
  const appelOutil = msg?.method === 'tools/call';
  const parMinute = Math.max(1, Number(reglages['limite.appels_minute']) || LIMITE_MINUTE_DEFAUT);
  const parJour = Math.max(1, Number(reglages['limite.appels_jour']) || LIMITE_JOUR_DEFAUT);
  const compte = appelOutil
    ? await d.magasin.consommerAppel({ cleMinute: `am:${acteur.userId}:${acteur.clientId}`, limiteMinute: parMinute, cleJour: `aj:${acteur.userId}`, limiteJour: parJour })
    : await d.magasin.consommerAppel({ cleMinute: `ap:${acteur.userId}:${acteur.clientId}`, limiteMinute: LIMITE_PROTOCOLE_MINUTE, cleJour: null, limiteJour: null });
  if (compte.refus) {
    const fenetre = compte.refus;
    const texte = !appelOutil ? `${LIMITE_PROTOCOLE_MINUTE} requêtes par minute` : fenetre === 'minute' ? `${parMinute} appels d’outils par minute` : `${parJour} appels d’outils par jour`;
    const delai = delaiAvantFin(maintenant, fenetre);
    const reprise = new Date(maintenant.getTime() + delai * 1000);
    const reste = appelOutil && fenetre === 'minute' && compte.jour !== null ? Math.max(0, parJour - compte.jour) : null;
    const message = `Limite de ${texte} atteinte. Prochain appel possible à ${heureParis(reprise)} (heure de Paris), dans ${dureeLisible(delai)}.`
      + (reste !== null ? ` Reste aujourd’hui : ${reste}.` : '');
    const donnees = { limite: texte, prochaine_requete_dans_s: delai, prochaine_requete_le: reprise.toISOString(), ...(reste !== null ? { reste_aujourdhui: reste } : {}) };
    await journal({ methode: 'limite', outil: appelOutil ? String(msg?.params?.name ?? '').slice(0, 80) || null : null, resultat: 'limite', detail: texte });
    const entetes = { ...cors, 'Retry-After': String(delai) };
    // Appel d'outil : résultat d'outil en erreur, que l'assistant lit et rapporte (un 429 brut interrompt
    // l'échange côté client sans dire combien attendre).
    if (appelOutil && msg?.id !== undefined && msg?.id !== null) {
      return json({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: message }], structuredContent: donnees } }, 200, entetes);
    }
    return json({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32000, message, data: donnees } }, 429, entetes);
  }
  const env: EnvironnementProtocole = {
    acteur,
    outils: [...d.outils],
    desactives: await d.magasin.outilsDesactives(),
    arret: reglages['arret_urgence'] === true,
    limiteOctets: Math.min(200_000, Math.max(8_000, Number(reglages['limite.octets_reponse']) || 40_000)),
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
