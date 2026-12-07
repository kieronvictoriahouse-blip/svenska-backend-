import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomBytes } from 'node:crypto';
import { magasinMemoire, profils, KIERON, VICTORIA } from './magasin-memoire.mjs';

/* OAuth 2.1 (inscription, autorisation, PKCE, rotation, révocation,
   liaison à la ressource) et transport HTTP (/api/mcp), de bout en bout
   sur le magasin en mémoire. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const oauth = charger('src/lib/mcp/oauth.ts');
const serveur = charger('src/lib/mcp/serveur.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');

const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const RETOUR = 'https://claude.ai/api/mcp/auth_callback';
const pkce = () => { const v = randomBytes(32).toString('base64url'); return { v, c: createHash('sha256').update(v).digest('base64url') }; };

async function inscrire(m, corps = { redirect_uris: [RETOUR], client_name: 'Claude' }) {
  const r = await oauth.inscrireClient(m, corps);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}

async function connecter(m, { user = KIERON, niveau = 4, scope = 'mcp:lecture mcp:preparation mcp:execution mcp:administration', client } = {}) {
  const cl = client || await inscrire(m);
  const p = pkce();
  const q = new URLSearchParams({ response_type: 'code', client_id: cl.client_id, redirect_uri: RETOUR, code_challenge: p.c, code_challenge_method: 'S256', state: 'etat1', scope, resource: C.ressource });
  const d = await oauth.debuterAutorisation(m, q, C, async () => { throw new Error('pas de réseau'); });
  assert.equal(d.type, 'consentement', JSON.stringify(d));
  const dec = await oauth.decider(m, d.demandeId, user, true, niveau, C);
  assert.ok(dec.redirect, JSON.stringify(dec));
  const u = new URL(dec.redirect);
  assert.equal(u.searchParams.get('state'), 'etat1');
  assert.equal(u.searchParams.get('iss'), C.origine);
  const code = u.searchParams.get('code');
  const corps = { grant_type: 'authorization_code', code, redirect_uri: RETOUR, code_verifier: p.v, client_id: cl.client_id, resource: C.ressource };
  const j = await oauth.echangerJeton(m, corps, null, C);
  return { cl, code, corps, j };
}

test('inscription dynamique : seulement les assistants connus et la boucle locale', async () => {
  const m = magasinMemoire();
  for (const mauvaise of ['https://evil.example/cb', 'http://claude.ai/cb', 'javascript:alert(1)', 'https://claude.ai.evil.example/cb', 'https://user:pw@claude.ai/cb', 'http://192.168.1.5/cb']) {
    const r = await oauth.inscrireClient(m, { redirect_uris: [mauvaise] });
    assert.equal(r.status, 400, mauvaise);
  }
  for (const bonne of ['https://chatgpt.com/connector_platform_oauth_redirect', 'http://localhost:33418/callback', 'http://127.0.0.1:6274/oauth/callback']) {
    assert.equal((await oauth.inscrireClient(m, { redirect_uris: [bonne] })).status, 201, bonne);
  }
  assert.equal((await oauth.inscrireClient(m, { redirect_uris: [RETOUR], grant_types: ['client_credentials'] })).status, 400);
  const avecSecret = await inscrire(m, { redirect_uris: [RETOUR], token_endpoint_auth_method: 'client_secret_post' });
  assert.match(avecSecret.client_secret, /^scs_/);
  assert.notEqual(m.t.clients.get(avecSecret.client_id).secret_empreinte, avecSecret.client_secret);
});

test('autorisation : PKCE S256 obligatoire, retour exact, ressource et portée contrôlées', async () => {
  const m = magasinMemoire(); profils(m);
  const cl = await inscrire(m);
  const p = pkce();
  const base = { response_type: 'code', client_id: cl.client_id, redirect_uri: RETOUR, code_challenge: p.c, code_challenge_method: 'S256' };
  const debut = (x) => oauth.debuterAutorisation(m, new URLSearchParams({ ...base, ...x }), C, async () => null);
  assert.equal((await debut({ redirect_uri: 'https://claude.ai/autre' })).type, 'page_erreur');
  assert.match((await debut({ code_challenge_method: 'plain' })).url, /error=invalid_request/);
  assert.match((await debut({ resource: 'https://ailleurs.test/api/mcp' })).url, /error=invalid_target/);
  assert.match((await debut({ scope: 'mcp:lecture admin:tout' })).url, /error=invalid_scope/);
  assert.equal((await debut({ client_id: 'sc_inconnu_123' })).type, 'page_erreur');
  const ok = await debut({});
  assert.equal(ok.type, 'consentement');
  // Refus de l'utilisateur → access_denied ; la demande ne resert pas.
  const refus = await oauth.decider(m, ok.demandeId, KIERON, false, 1, C);
  assert.match(refus.redirect, /error=access_denied/);
  assert.ok((await oauth.decider(m, ok.demandeId, KIERON, true, 4, C)).erreur);
});

test('jetons : niveau plafonné par le profil, PKCE vérifié, code à usage unique (rejeu = famille révoquée)', async () => {
  const m = magasinMemoire(); profils(m);
  const v = await connecter(m, { user: VICTORIA, niveau: 4 });
  assert.equal(v.j.status, 200);
  assert.equal(v.j.json.scope, 'mcp:lecture mcp:preparation');      // Victoria : niveau 2 au plus
  const acces = await oauth.verifierAcces(m, 'Bearer ' + v.j.json.access_token, C);
  assert.equal(acces.acteur.niveau, 2);
  assert.ok(!acces.acteur.domaines.has('finance'));
  // Rejeu du code : refusé ET la famille déjà émise est révoquée.
  const rejeu = await oauth.echangerJeton(m, v.corps, null, C);
  assert.equal(rejeu.json.error, 'invalid_grant');
  assert.equal((await oauth.verifierAcces(m, 'Bearer ' + v.j.json.access_token, C)).erreur, 'invalide');
  // Mauvais code_verifier.
  const m2 = magasinMemoire(); profils(m2);
  const cl = await inscrire(m2);
  const p = pkce();
  const d = await oauth.debuterAutorisation(m2, new URLSearchParams({ response_type: 'code', client_id: cl.client_id, redirect_uri: RETOUR, code_challenge: p.c, code_challenge_method: 'S256' }), C, async () => null);
  const code = new URL((await oauth.decider(m2, d.demandeId, KIERON, true, 1, C)).redirect).searchParams.get('code');
  const faux = await oauth.echangerJeton(m2, { grant_type: 'authorization_code', code, redirect_uri: RETOUR, code_verifier: pkce().v, client_id: cl.client_id }, null, C);
  assert.equal(faux.json.error, 'invalid_grant');
});

test('rafraîchissement : rotation, réutilisation détectée, portée jamais élargie', async () => {
  const m = magasinMemoire(); profils(m);
  const { cl, j } = await connecter(m, { niveau: 2 });
  const r1 = await oauth.echangerJeton(m, { grant_type: 'refresh_token', refresh_token: j.json.refresh_token, client_id: cl.client_id }, null, C);
  assert.equal(r1.status, 200);
  assert.notEqual(r1.json.refresh_token, j.json.refresh_token);
  const large = await oauth.echangerJeton(m, { grant_type: 'refresh_token', refresh_token: r1.json.refresh_token, client_id: cl.client_id, scope: 'mcp:execution' }, null, C);
  assert.equal(large.json.error, 'invalid_scope');
  // L'ancien jeton rejoué : toute la famille tombe, y compris l'accès le plus récent.
  const vieux = await oauth.echangerJeton(m, { grant_type: 'refresh_token', refresh_token: j.json.refresh_token, client_id: cl.client_id }, null, C);
  assert.equal(vieux.json.error, 'invalid_grant');
  assert.equal((await oauth.verifierAcces(m, 'Bearer ' + r1.json.access_token, C)).erreur, 'invalide');
  // Autre client : refusé.
  const autre = await inscrire(m);
  const vol = await oauth.echangerJeton(m, { grant_type: 'refresh_token', refresh_token: r1.json.refresh_token, client_id: autre.client_id }, null, C);
  assert.equal(vol.json.error, 'invalid_grant');
});

test('vérification : ressource liée, révocation, profil coupé, assistant révoqué', async () => {
  const m = magasinMemoire(); profils(m);
  const { cl, j } = await connecter(m);
  const B = 'Bearer ' + j.json.access_token;
  assert.ok((await oauth.verifierAcces(m, B, C)).acteur);
  const autre = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://recette.exemple.test' });
  assert.match((await oauth.verifierAcces(m, B, autre)).description, /autre ressource/);
  assert.equal((await oauth.verifierAcces(m, 'Bearer sca_court', C)).erreur, 'invalide');
  assert.equal((await oauth.verifierAcces(m, B.replace('Bearer', 'Basic'), C)).erreur, 'absent');
  m.t.profils.get(KIERON).actif = false;
  assert.equal((await oauth.verifierAcces(m, B, C)).erreur, 'refuse');
  m.t.profils.get(KIERON).actif = true;
  m.t.clients.get(cl.client_id).revoque_le = new Date().toISOString();
  assert.equal((await oauth.verifierAcces(m, B, C)).erreur, 'refuse');
  m.t.clients.get(cl.client_id).revoque_le = null;
  // RFC 7009 : révoquer le rafraîchissement coupe la famille.
  assert.equal((await oauth.revoquer(m, { token: j.json.refresh_token, client_id: cl.client_id }, null)).status, 200);
  assert.equal((await oauth.verifierAcces(m, B, C)).erreur, 'invalide');
});

test('CIMD : document lu seulement sur un hôte connu, client_id identique, retours filtrés', async () => {
  const m = magasinMemoire(); profils(m);
  const id = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
  let lu = 0;
  const lecteur = async (url) => { lu++; return { client_id: url, client_name: 'Claude', redirect_uris: [RETOUR, 'https://evil.example/cb'] }; };
  const c = await oauth.resoudreClient(m, id, lecteur);
  assert.equal(c.type, 'cimd');
  assert.deepEqual(c.redirect_uris, [RETOUR]);
  assert.equal(await oauth.resoudreClient(m, 'https://evil.example/client.json', lecteur), null);
  assert.equal(await oauth.resoudreClient(m, 'https://claude.ai/autre', async () => ({ client_id: 'https://claude.ai/different', redirect_uris: [RETOUR] })), null);
  assert.equal(lu, 1);
});

test('jeton personnel : niveau et durée plafonnés, refusé au point de jeton', async () => {
  const m = magasinMemoire(); profils(m);
  const p = await oauth.creerJetonPersonnel(m, { userId: VICTORIA, nom: 'API', niveau: 4, jours: 400 }, C);
  const a = await oauth.verifierAcces(m, 'Bearer ' + p.jeton, C);
  assert.equal(a.acteur.niveau, 2);
  assert.ok(Date.parse(p.expire_le) - Date.now() <= 90 * 86_400_000 + 5000);
  const r = await oauth.echangerJeton(m, { grant_type: 'refresh_token', refresh_token: 'scr_x', client_id: p.client_id }, null, C);
  assert.equal(r.json.error, 'invalid_client');
});

/* ── Transport HTTP ─────────────────────────────────────────────── */
function deps(m, extra = {}) {
  return { magasin: m, config: C, outils: OUTILS, db: null, pontPour: () => ({ appeler: async () => ({ statut: 500, json: null }) }), ...extra };
}
const requete = (corps, entetes = {}) => new Request('https://admin.exemple.test/api/mcp', {
  method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...entetes }, body: typeof corps === 'string' ? corps : JSON.stringify(corps),
});

test('HTTP : 404 éteint, 401 avec métadonnées, Origin étrangère refusée, lots refusés, 202 notification', async () => {
  const m = magasinMemoire(); profils(m);
  const eteint = await serveur.traiterPost(requete({}), deps(m, { config: configMcp({}) }));
  assert.equal(eteint.status, 404);
  const sans = await serveur.traiterPost(requete({ jsonrpc: '2.0', id: 1, method: 'ping' }), deps(m));
  assert.equal(sans.status, 401);
  assert.match(sans.headers.get('www-authenticate'), /resource_metadata="https:\/\/admin\.exemple\.test\/\.well-known\/oauth-protected-resource\/api\/mcp"/);
  const { j } = await connecter(m);
  const B = { authorization: 'Bearer ' + j.json.access_token };
  assert.equal((await serveur.traiterPost(requete({ jsonrpc: '2.0', id: 1, method: 'ping' }, { ...B, origin: 'https://evil.example' }), deps(m))).status, 403);
  assert.equal((await serveur.traiterPost(requete({ jsonrpc: '2.0', id: 1, method: 'ping' }, { ...B, 'content-type': 'text/plain' }), deps(m))).status, 415);
  assert.equal((await serveur.traiterPost(requete([{ jsonrpc: '2.0', id: 1, method: 'ping' }], B), deps(m))).status, 400);
  assert.equal((await serveur.traiterPost(requete({ jsonrpc: '2.0', id: 1, method: 'ping' }, { ...B, 'mcp-protocol-version': '2020-01-01' }), deps(m))).status, 400);
  assert.equal((await serveur.traiterPost(requete({ jsonrpc: '2.0', method: 'notifications/initialized' }, B), deps(m))).status, 202);
  assert.equal((await serveur.traiterPost(requete('x'.repeat(70_000), B), deps(m))).status, 413);
  const ok = await serveur.traiterPost(requete({ jsonrpc: '2.0', id: 7, method: 'tools/list' }, { ...B, 'mcp-protocol-version': '2025-06-18' }), deps(m));
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal(ok.headers.get('access-control-allow-origin'), null);
  assert.ok((await ok.json()).result.tools.length > 0);
  assert.equal(serveur.refuserMethode(C).status, 405);
});

test('HTTP : jeton invalide journalisé sans contenu, limite par minute → 429', async () => {
  const m = magasinMemoire({ reglages: { 'limite.appels_minute': 3 } }); profils(m);
  const faux = await serveur.traiterPost(requete({ jsonrpc: '2.0', id: 1, method: 'ping' }, { authorization: 'Bearer sca_' + 'a'.repeat(43) }), deps(m));
  assert.equal(faux.status, 401);
  assert.match(faux.headers.get('www-authenticate'), /error="invalid_token"/);
  assert.equal(m.t.journal.at(-1).resultat, 'refuse');
  const { j } = await connecter(m);
  const B = { authorization: 'Bearer ' + j.json.access_token };
  const statuts = [];
  for (let i = 0; i < 4; i++) statuts.push((await serveur.traiterPost(requete({ jsonrpc: '2.0', id: i, method: 'ping' }, B), deps(m))).status);
  assert.deepEqual(statuts, [200, 200, 200, 429]);
  assert.ok(m.t.journal.some(l => l.resultat === 'limite'));
  // Le journal ne contient jamais le corps ni le jeton.
  assert.doesNotMatch(JSON.stringify(m.t.journal), /sca_|scr_/);
});

test('HTTP : arrêt d’urgence → tools/list vide et tools/call refusé', async () => {
  const m = magasinMemoire({ reglages: { arret_urgence: true } }); profils(m);
  const { j } = await connecter(m);
  const B = { authorization: 'Bearer ' + j.json.access_token };
  const l = await (await serveur.traiterPost(requete({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, B), deps(m))).json();
  assert.deepEqual(l.result.tools, []);
  const c = await (await serveur.traiterPost(requete({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'produits_rechercher', arguments: {} } }, B), deps(m))).json();
  assert.equal(c.error.code, -32000);
});
