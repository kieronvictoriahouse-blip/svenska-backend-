/* ═══════════════════════════════════════════════════════════════════
   MCP — serveur d'autorisation OAuth 2.1 (spécification MCP 2025-06-18
   et 2025-11-25)

   · métadonnées : ressource protégée (RFC 9728) et serveur (RFC 8414) ;
   · clients : inscription dynamique (RFC 7591) limitée aux adresses de
     retour connues, ou document d'identité (CIMD) lu sur un hôte connu ;
   · code + PKCE S256 obligatoire, usage unique (rejeu = famille révoquée) ;
   · jeton lié à la ressource (RFC 8707) : refusé pour toute autre adresse ;
   · rafraîchissement avec rotation et détection de réutilisation ;
   · l'humain s'authentifie avec son compte admin du back-office, et ne
     peut accorder que le niveau de son profil MCP (jamais plus).
   ═══════════════════════════════════════════════════════════════════ */
import { randomUUID } from 'node:crypto';
import { aFinance, assistantDeRetour, type ConfigMcp, DUREES, HOTES_BOUCLE, HOTES_CIMD, HOTES_RETOUR, niveauDePortee, PORTEE_FINANCE, PORTEES_LISTE, porteePourNiveau } from './config';
import { aleatoire, egalConstant, empreinte, pkceValide } from './crypto';
import type { Acteur, Client, Magasin } from './types';

export type Lecteur = (url: string) => Promise<unknown>;

export function metadonneesRessource(c: ConfigMcp) {
  return {
    resource: c.ressource,
    authorization_servers: [c.origine],
    scopes_supported: PORTEES_LISTE,
    bearer_methods_supported: ['header'],
    resource_name: 'Swedish Cravings — AI Control Center',
    resource_documentation: `${c.origine}/admin/mcp`,
  };
}

export function metadonneesServeur(c: ConfigMcp) {
  const o = c.origine;
  return {
    issuer: o,
    authorization_endpoint: `${o}/api/mcp/oauth/authorize`,
    token_endpoint: `${o}/api/mcp/oauth/token`,
    registration_endpoint: `${o}/api/mcp/oauth/register`,
    revocation_endpoint: `${o}/api/mcp/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: PORTEES_LISTE,
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

/* ── Adresses de retour ─────────────────────────────────────────── */
export function retourAutorise(uri: string): boolean {
  if (typeof uri !== 'string' || uri.length > 500) return false;
  let u: URL;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  if (u.protocol === 'https:' && HOTES_RETOUR.includes(u.hostname)) return true;
  if (u.protocol === 'http:' && HOTES_BOUCLE.includes(u.hostname)) return true;
  return false;
}

/* ── Inscription dynamique (RFC 7591) ───────────────────────────── */
export async function inscrireClient(m: Magasin, corps: any): Promise<{ status: number; json: Record<string, unknown> }> {
  const refus = (description: string, code = 'invalid_client_metadata') => ({ status: 400, json: { error: code, error_description: description } });
  if (!corps || typeof corps !== 'object') return refus('Corps JSON attendu');
  const uris: unknown = corps.redirect_uris;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5) return refus('redirect_uris : 1 à 5 adresses', 'invalid_redirect_uri');
  for (const u of uris) if (!retourAutorise(String(u))) return refus('Adresse de retour non autorisée : ' + String(u).slice(0, 120), 'invalid_redirect_uri');
  const methode = String(corps.token_endpoint_auth_method || 'none');
  if (!['none', 'client_secret_post', 'client_secret_basic'].includes(methode)) return refus('token_endpoint_auth_method non pris en charge');
  const grants: string[] = Array.isArray(corps.grant_types) ? corps.grant_types.map(String) : ['authorization_code', 'refresh_token'];
  if (grants.some(g => !['authorization_code', 'refresh_token'].includes(g))) return refus('grant_types non pris en charge');
  const reponses: string[] = Array.isArray(corps.response_types) ? corps.response_types.map(String) : ['code'];
  if (reponses.some(r => r !== 'code')) return refus('response_types : code seulement');
  const nom = String(corps.client_name || 'Client MCP').replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 100) || 'Client MCP';
  if (!(await m.compter('dcr:global', 3600, 30))) return { status: 429, json: { error: 'too_many_requests', error_description: 'Trop d’inscriptions, réessayer plus tard' } };

  const clientId = 'sc_' + aleatoire(18);
  const secret = methode === 'none' ? null : 'scs_' + aleatoire(32);
  await m.enregistrerClient({
    client_id: clientId, type: 'dcr', nom, assistant: assistantDeRetour(uris as string[]),
    redirect_uris: uris as string[], niveau_max: 4, secret_empreinte: secret ? empreinte(secret) : null,
  });
  return {
    status: 201,
    json: {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_name: nom,
      redirect_uris: uris,
      grant_types: grants,
      response_types: ['code'],
      token_endpoint_auth_method: methode,
    },
  };
}

/* ── Document d'identité de client (CIMD) ───────────────────────── */
export function urlCimdAutorisee(clientId: string): boolean {
  try {
    const u = new URL(clientId);
    const h = u.hostname;
    return u.protocol === 'https:' && u.pathname.length > 1 && !u.hash && !u.username
      && HOTES_CIMD.some(d => h === d || h.endsWith('.' + d));
  } catch { return false; }
}

export const lecteurCimd: Lecteur = async (url) => {
  const ctrl = new AbortController();
  const minuteur = setTimeout(() => ctrl.abort(), 4000);
  try {
    const r = await fetch(url, { redirect: 'error', signal: ctrl.signal, headers: { Accept: 'application/json' }, cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const texte = await r.text();
    if (texte.length > 16_384) throw new Error('document trop grand');
    return JSON.parse(texte);
  } finally { clearTimeout(minuteur); }
};

export async function resoudreClient(m: Magasin, clientId: string, lire: Lecteur = lecteurCimd): Promise<Client | null> {
  if (typeof clientId !== 'string' || clientId.length < 8 || clientId.length > 300) return null;
  const connu = await m.client(clientId);
  const recent = connu?.cree_le && Date.now() - Date.parse(connu.cree_le) < 86_400_000;
  if (connu && (connu.type !== 'cimd' || recent || connu.revoque_le)) return connu;
  if (!urlCimdAutorisee(clientId)) return connu;
  let doc: any;
  try { doc = await lire(clientId); } catch { return connu; }
  if (!doc || typeof doc !== 'object' || doc.client_id !== clientId) return connu;
  const uris = Array.isArray(doc.redirect_uris) ? doc.redirect_uris.map(String).filter(retourAutorise).slice(0, 10) : [];
  if (!uris.length) return connu;
  const nom = String(doc.client_name || new URL(clientId).hostname).replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 100);
  await m.enregistrerClient({ client_id: clientId, type: 'cimd', nom, assistant: assistantDeRetour(uris), redirect_uris: uris, niveau_max: connu?.niveau_max ?? 4, secret_empreinte: null });
  return m.client(clientId);
}

/* ── Point d'autorisation ───────────────────────────────────────── */
export type DebutAutorisation =
  | { type: 'page_erreur'; message: string }
  | { type: 'redirection'; url: string }
  | { type: 'consentement'; demandeId: string };

export function urlRetour(base: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(base);
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined) u.searchParams.set(k, v);
  return u.toString();
}

export async function debuterAutorisation(m: Magasin, q: URLSearchParams, c: ConfigMcp, lire: Lecteur = lecteurCimd): Promise<DebutAutorisation> {
  const clientId = q.get('client_id') || '';
  const retour = q.get('redirect_uri') || '';
  const client = await resoudreClient(m, clientId, lire);
  if (!client) return { type: 'page_erreur', message: 'Client inconnu. Reconnecter l’assistant depuis ses réglages de connecteurs.' };
  if (client.revoque_le) return { type: 'page_erreur', message: 'Cet assistant a été révoqué par le titulaire.' };
  if (client.type === 'jeton_personnel') return { type: 'page_erreur', message: 'Client réservé aux jetons personnels.' };
  // L'adresse de retour doit être exactement l'une de celles du client (sinon : on ne redirige PAS).
  if (!retour || !client.redirect_uris.includes(retour)) return { type: 'page_erreur', message: 'Adresse de retour non reconnue pour ce client.' };

  const state = q.get('state');
  const err = (code: string, description: string): DebutAutorisation =>
    ({ type: 'redirection', url: urlRetour(retour, { error: code, error_description: description, state, iss: c.origine }) });
  if (state && state.length > 500) return err('invalid_request', 'state trop long');
  if (q.get('response_type') !== 'code') return err('unsupported_response_type', 'response_type=code attendu');
  const challenge = q.get('code_challenge') || '';
  if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return err('invalid_request', 'PKCE S256 obligatoire');
  const resource = q.get('resource') || c.ressource!;
  if (resource !== c.ressource) return err('invalid_target', 'Ressource inconnue');
  const demandees = (q.get('scope') || '').split(/\s+/).filter(Boolean);
  if (demandees.some(s => !PORTEES_LISTE.includes(s))) return err('invalid_scope', 'Portée inconnue');
  const scope = demandees.length ? demandees.join(' ') : porteePourNiveau(4);
  if (!(await m.compter('autorisation:' + clientId.slice(0, 80), 600, 30))) return err('temporarily_unavailable', 'Trop de demandes');

  const demandeId = await m.creerDemande({
    client_id: client.client_id, redirect_uri: retour, code_challenge: challenge, scope, state, resource,
    expire_le: new Date(Date.now() + DUREES.demandeSecondes * 1000).toISOString(),
  });
  return { type: 'consentement', demandeId };
}

/** Informations montrées sur l'écran de consentement. */
export async function infosDemande(m: Magasin, demandeId: string, userId: string) {
  const d = await m.demande(demandeId);
  if (!d || d.traitee_le || Date.parse(d.expire_le) < Date.now()) return { erreur: 'Demande expirée ou déjà traitée. Relancer la connexion depuis l’assistant.' };
  const [client, profil] = await Promise.all([m.client(d.client_id), m.profil(userId)]);
  if (!client || client.revoque_le) return { erreur: 'Assistant révoqué.' };
  if (!profil || !profil.actif || profil.niveau_max < 1) return { erreur: 'Aucun profil MCP actif pour ce compte. Le titulaire l’active dans Paramètres → Assistants IA / MCP.' };
  return {
    client: { nom: client.nom, assistant: client.assistant, type: client.type, retour: new URL(d.redirect_uri).host },
    niveau_demande: niveauDePortee(d.scope),
    niveau_max: Math.min(profil.niveau_max, client.niveau_max),
    // Case « données financières » : proposée seulement si l'assistant la demande ET que le profil a le domaine.
    finance_demandee: aFinance(d.scope),
    finance_possible: profil.domaines.includes('finance'),
    profil: profil.libelle,
    expire_le: d.expire_le,
  };
}

export async function decider(m: Magasin, demandeId: string, userId: string, accepte: boolean, niveauChoisi: number, c: ConfigMcp, finance = false): Promise<{ redirect?: string; erreur?: string }> {
  const d = await m.demande(demandeId);
  if (!d || d.traitee_le || Date.parse(d.expire_le) < Date.now()) return { erreur: 'Demande expirée ou déjà traitée.' };
  if (!(await m.traiterDemande(demandeId))) return { erreur: 'Demande déjà traitée.' };
  if (!accepte) return { redirect: urlRetour(d.redirect_uri, { error: 'access_denied', error_description: 'Refusé par l’utilisateur', state: d.state, iss: c.origine }) };
  const [client, profil] = await Promise.all([m.client(d.client_id), m.profil(userId)]);
  if (!client || client.revoque_le || !profil || !profil.actif) return { erreur: 'Accès impossible (profil inactif ou assistant révoqué).' };
  const plafond = Math.min(profil.niveau_max, client.niveau_max, niveauDePortee(d.scope));
  const niveau = Math.max(0, Math.min(Math.trunc(Number(niveauChoisi) || 0), plafond));
  if (niveau < 1) return { erreur: 'Niveau 1 au moins.' };
  const code = 'scc_' + aleatoire(32);
  const avecFinance = finance === true && aFinance(d.scope) && profil.domaines.includes('finance');
  await m.creerCode({
    empreinte: empreinte(code), client_id: d.client_id, user_id: userId, redirect_uri: d.redirect_uri,
    code_challenge: d.code_challenge, scope: porteePourNiveau(niveau) + (avecFinance ? ' ' + PORTEE_FINANCE : ''), resource: d.resource,
    expire_le: new Date(Date.now() + DUREES.codeSecondes * 1000).toISOString(),
  });
  return { redirect: urlRetour(d.redirect_uri, { code, state: d.state, iss: c.origine }) };
}

/* ── Point de jeton ─────────────────────────────────────────────── */
type ReponseJeton = { status: number; json: Record<string, unknown> };
const refusJeton = (error: string, description: string, status = 400): ReponseJeton => ({ status, json: { error, error_description: description } });

function identifiantsClient(corps: Record<string, string>, autorisation: string | null): { id: string | null; secret: string | null } {
  if (autorisation?.startsWith('Basic ')) {
    try {
      const [id, secret] = Buffer.from(autorisation.slice(6), 'base64').toString('utf8').split(':');
      return { id: decodeURIComponent(id || ''), secret: decodeURIComponent(secret || '') };
    } catch { return { id: null, secret: null }; }
  }
  return { id: corps.client_id || null, secret: corps.client_secret || null };
}

async function authentifierClient(m: Magasin, corps: Record<string, string>, autorisation: string | null): Promise<Client | ReponseJeton> {
  const { id, secret } = identifiantsClient(corps, autorisation);
  if (!id) return refusJeton('invalid_client', 'client_id manquant', 401);
  const client = await m.client(id);
  if (!client || client.revoque_le || client.type === 'jeton_personnel') return refusJeton('invalid_client', 'Client inconnu ou révoqué', 401);
  if (client.secret_empreinte) {
    if (!secret || !egalConstant(empreinte(secret), client.secret_empreinte)) return refusJeton('invalid_client', 'Secret invalide', 401);
  }
  return client;
}

async function emettre(m: Magasin, p: { famille: string; clientId: string; userId: string; scope: string; resource: string }): Promise<ReponseJeton> {
  const acces = 'sca_' + aleatoire(32);
  const rafraichissement = 'scr_' + aleatoire(32);
  const maintenant = Date.now();
  await m.creerJetons([
    { empreinte: empreinte(acces), famille: p.famille, nature: 'acces', client_id: p.clientId, user_id: p.userId, scope: p.scope, resource: p.resource,
      expire_le: new Date(maintenant + DUREES.accesSecondes * 1000).toISOString() },
    { empreinte: empreinte(rafraichissement), famille: p.famille, nature: 'rafraichissement', client_id: p.clientId, user_id: p.userId, scope: p.scope, resource: p.resource,
      expire_le: new Date(maintenant + DUREES.rafraichissementJours * 86_400_000).toISOString() },
  ]);
  await m.toucherClient(p.clientId);
  return { status: 200, json: { access_token: acces, token_type: 'Bearer', expires_in: DUREES.accesSecondes, refresh_token: rafraichissement, scope: p.scope } };
}

export async function echangerJeton(m: Magasin, corps: Record<string, string>, autorisation: string | null, c: ConfigMcp): Promise<ReponseJeton> {
  const client = await authentifierClient(m, corps, autorisation);
  if ('status' in client) return client;
  if (!(await m.compter('jeton:' + client.client_id.slice(0, 80), 60, 30))) return refusJeton('slow_down', 'Trop de demandes', 429);
  if (corps.resource && corps.resource !== c.ressource) return refusJeton('invalid_target', 'Ressource inconnue');

  if (corps.grant_type === 'authorization_code') {
    const code = corps.code || '';
    if (!code.startsWith('scc_')) return refusJeton('invalid_grant', 'Code invalide');
    const famille = randomUUID();
    const { code: ligne, deja } = await m.consommerCode(empreinte(code), famille);
    if (deja && ligne?.famille) { await m.revoquerFamille(ligne.famille, 'code rejoué'); }
    if (!ligne || deja) return refusJeton('invalid_grant', 'Code inconnu, expiré ou déjà utilisé');
    if (ligne.client_id !== client.client_id) return refusJeton('invalid_grant', 'Code émis pour un autre client');
    if (Date.parse(ligne.expire_le) < Date.now()) return refusJeton('invalid_grant', 'Code expiré');
    if (corps.redirect_uri !== ligne.redirect_uri) return refusJeton('invalid_grant', 'redirect_uri différente');
    if (!pkceValide(corps.code_verifier || '', ligne.code_challenge)) return refusJeton('invalid_grant', 'code_verifier invalide');
    const profil = await m.profil(ligne.user_id);
    if (!profil || !profil.actif) return refusJeton('invalid_grant', 'Profil inactif');
    return emettre(m, { famille, clientId: client.client_id, userId: ligne.user_id, scope: ligne.scope, resource: ligne.resource });
  }

  if (corps.grant_type === 'refresh_token') {
    const brut = corps.refresh_token || '';
    if (!brut.startsWith('scr_')) return refusJeton('invalid_grant', 'Jeton de rafraîchissement invalide');
    const j = await m.jeton(empreinte(brut));
    if (!j || j.nature !== 'rafraichissement' || j.client_id !== client.client_id) return refusJeton('invalid_grant', 'Jeton inconnu');
    if (j.revoque_le) return refusJeton('invalid_grant', 'Jeton révoqué');
    if (j.utilise_le) { await m.revoquerFamille(j.famille, 'rafraîchissement réutilisé'); return refusJeton('invalid_grant', 'Jeton déjà utilisé : accès révoqué par sécurité'); }
    if (Date.parse(j.expire_le) < Date.now()) return refusJeton('invalid_grant', 'Jeton expiré');
    if (!(await m.consommerRafraichissement(j.empreinte))) { await m.revoquerFamille(j.famille, 'rafraîchissement concurrent'); return refusJeton('invalid_grant', 'Jeton déjà utilisé'); }
    const profil = await m.profil(j.user_id);
    if (!profil || !profil.actif) return refusJeton('invalid_grant', 'Profil inactif');
    // Une portée plus étroite peut être demandée, jamais plus large.
    let scope = j.scope;
    if (corps.scope) {
      const demande = corps.scope.split(/\s+/).filter(Boolean);
      if (demande.some(s => !j.scope.split(' ').includes(s))) return refusJeton('invalid_scope', 'Portée plus large que l’autorisation');
      scope = demande.join(' ');
    }
    return emettre(m, { famille: j.famille, clientId: client.client_id, userId: j.user_id, scope, resource: j.resource });
  }
  return refusJeton('unsupported_grant_type', 'grant_type non pris en charge');
}

export async function revoquer(m: Magasin, corps: Record<string, string>, autorisation: string | null): Promise<ReponseJeton> {
  const client = await authentifierClient(m, corps, autorisation);
  if ('status' in client) return client;
  const brut = corps.token || '';
  if (brut) {
    const j = await m.jeton(empreinte(brut));
    if (j && j.client_id === client.client_id) {
      if (j.nature === 'rafraichissement') await m.revoquerFamille(j.famille, 'révoqué par le client');
      else await m.revoquerJeton(j.empreinte, 'révoqué par le client');
    }
  }
  return { status: 200, json: {} };   // RFC 7009 : toujours 200
}

/* ── Vérification d'un appel ────────────────────────────────────── */
export type Verification = { acteur: Acteur; empreinteJeton: string } | { erreur: 'absent' | 'invalide' | 'refuse'; description: string };

export async function verifierAcces(m: Magasin, autorisation: string | null, c: ConfigMcp): Promise<Verification> {
  if (!autorisation?.startsWith('Bearer ')) return { erreur: 'absent', description: 'Jeton manquant' };
  const brut = autorisation.slice(7).trim();
  if (!/^sc[ap]_[A-Za-z0-9_-]{40,60}$/.test(brut)) return { erreur: 'invalide', description: 'Jeton mal formé' };
  const h = empreinte(brut);
  const j = await m.jeton(h);
  if (!j || (j.nature !== 'acces' && j.nature !== 'personnel')) return { erreur: 'invalide', description: 'Jeton inconnu' };
  if (j.revoque_le) return { erreur: 'invalide', description: 'Jeton révoqué' };
  if (Date.parse(j.expire_le) < Date.now()) return { erreur: 'invalide', description: 'Jeton expiré' };
  if (j.resource !== c.ressource) return { erreur: 'invalide', description: 'Jeton émis pour une autre ressource' };
  const [profil, client] = await Promise.all([m.profil(j.user_id), m.client(j.client_id)]);
  if (!profil || !profil.actif) return { erreur: 'refuse', description: 'Profil MCP inactif' };
  if (!client || client.revoque_le) return { erreur: 'refuse', description: 'Assistant révoqué' };
  // Le profil MCP ne suffit pas : le compte doit être admin du back-office AU MOMENT de l'appel.
  if (!(await m.compteAdmin(j.user_id))) return { erreur: 'refuse', description: 'Compte sans rôle admin du back-office' };
  if (!j.dernier_usage_le || Date.now() - Date.parse(j.dernier_usage_le) > 300_000) await m.toucherJeton(h);
  const niveau = Math.max(0, Math.min(niveauDePortee(j.scope), profil.niveau_max, client.niveau_max)) as Acteur['niveau'];
  return {
    empreinteJeton: h,
    acteur: {
      userId: profil.user_id, libelle: profil.libelle, emailMasque: profil.email_masque, clientId: client.client_id,
      // Domaine finance : seulement si le profil l'a ET que cette connexion a reçu mcp:finance.
      assistant: client.assistant, niveau, domaines: new Set(profil.domaines.filter(x => x !== 'finance' || aFinance(j.scope))), outilsInterdits: new Set(profil.outils_interdits),
      natureJeton: j.nature,
    },
  };
}

/** Jeton personnel (API Anthropic/OpenAI, Claude Code sans navigateur) : affiché une seule fois. */
export async function creerJetonPersonnel(m: Magasin, p: { userId: string; nom: string; niveau: number; jours: number; finance?: boolean }, c: ConfigMcp): Promise<{ jeton: string; client_id: string; expire_le: string }> {
  const profil = await m.profil(p.userId);
  if (!profil || !profil.actif) throw new Error('Profil MCP inactif');
  const niveau = Math.max(1, Math.min(Math.trunc(p.niveau), profil.niveau_max));
  const jours = Math.max(1, Math.min(Math.trunc(p.jours), DUREES.personnelJoursMax));
  const clientId = 'scp_client_' + aleatoire(12);
  await m.enregistrerClient({ client_id: clientId, type: 'jeton_personnel', nom: p.nom.slice(0, 100) || 'Jeton personnel', assistant: 'autre', redirect_uris: [], niveau_max: niveau, secret_empreinte: null });
  const jeton = 'scp_' + aleatoire(32);
  const expire = new Date(Date.now() + jours * 86_400_000).toISOString();
  await m.creerJetons([{ empreinte: empreinte(jeton), famille: randomUUID(), nature: 'personnel', client_id: clientId, user_id: p.userId, scope: porteePourNiveau(niveau) + (p.finance === true && profil.domaines.includes('finance') ? ' ' + PORTEE_FINANCE : ''), resource: c.ressource!, expire_le: expire }]);
  return { jeton, client_id: clientId, expire_le: expire };
}
