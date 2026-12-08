import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { NextRequest } from 'next/server.js';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';
import { magasinMemoire, profils, KIERON, VICTORIA, balayable } from './magasin-memoire.mjs';
import { fichier, migrations } from '../growth/base-pglite.mjs';

/* Contre-audit MCP-01 (Conversion) : une garde par mutation restée
   invisible aux tests. Chaque test porte l'identifiant de la mutation
   qu'il doit faire échouer (O = OAuth, K = crypto, P = protocole,
   S = serveur, N = consentement, A = actions, D = administration,
   G = SQL, F = fuites financières). */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const oauth = charger('src/lib/mcp/oauth.ts');
const crypto = charger('src/lib/mcp/crypto.ts');
const serveur = charger('src/lib/mcp/serveur.ts');
const proto = charger('src/lib/mcp/protocole.ts');
const consent = charger('src/lib/mcp/consentement.ts');
const actions = charger('src/lib/mcp/actions.ts');
const admin = charger('src/lib/mcp/administration.ts');
const pontMod = charger('src/lib/mcp/pont.ts');
const contexte = charger('src/lib/mcp/pont-contexte.ts');
const routeAdmin = charger('src/app/api/admin/mcp/route.ts');
const { S } = charger('src/lib/mcp/schema.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const achats = charger('src/lib/mcp/outils/achats.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');
const { supabaseAdmin } = charger('src/lib/supabase.ts');

const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const RETOUR = 'https://claude.ai/api/mcp/auth_callback';
const FUTUR = () => new Date(Date.now() + 3_600_000).toISOString();
const PASSE = () => new Date(Date.now() - 1000).toISOString();
const pkce = () => { const v = randomBytes(32).toString('base64url'); return { v, c: createHash('sha256').update(v).digest('base64url') }; };

async function inscrire(m, corps = { redirect_uris: [RETOUR], client_name: 'Claude' }) {
  const r = await oauth.inscrireClient(m, corps);
  assert.equal(r.status, 201, JSON.stringify(r.json));
  return r.json;
}
/** Jusqu'au code d'autorisation, sans l'échanger. */
async function obtenirCode(m, { user = KIERON, niveau = 4, scope = 'mcp:lecture mcp:preparation mcp:execution mcp:administration', client } = {}) {
  const cl = client || await inscrire(m);
  const p = pkce();
  const d = await oauth.debuterAutorisation(m, new URLSearchParams({ response_type: 'code', client_id: cl.client_id, redirect_uri: RETOUR, code_challenge: p.c, code_challenge_method: 'S256', scope, resource: C.ressource }), C, async () => null);
  assert.equal(d.type, 'consentement', JSON.stringify(d));
  const dec = await oauth.decider(m, d.demandeId, user, true, niveau, C);
  assert.ok(dec.redirect, JSON.stringify(dec));
  const code = new URL(dec.redirect).searchParams.get('code');
  return { cl, code, corps: { grant_type: 'authorization_code', code, redirect_uri: RETOUR, code_verifier: p.v, client_id: cl.client_id, resource: C.ressource } };
}
async function connecter(m, o) {
  const x = await obtenirCode(m, o);
  const j = await oauth.echangerJeton(m, x.corps, null, C);
  assert.equal(j.status, 200, JSON.stringify(j.json));
  return { ...x, j };
}
const monde = (reglages) => { const m = magasinMemoire({ reglages }); profils(m); return m; };

/* ── OAuth : point de jeton ─────────────────────────────────────────── */

test('O5 : ressource différente au point de jeton → invalid_target', async () => {
  const m = monde();
  const { corps } = await obtenirCode(m);
  const r = await oauth.echangerJeton(m, { ...corps, resource: 'https://ailleurs.exemple.test/api/mcp' }, null, C);
  assert.equal(r.json.error, 'invalid_target');
});

test('O8 : un code émis pour un client est refusé à un autre client', async () => {
  const m = monde();
  const { corps } = await obtenirCode(m);
  const autre = await inscrire(m);
  const r = await oauth.echangerJeton(m, { ...corps, client_id: autre.client_id }, null, C);
  assert.equal(r.json.error, 'invalid_grant');
  assert.match(r.json.error_description, /autre client/);
});

test('O9 : code expiré → invalid_grant', async () => {
  const m = monde();
  const { code, corps } = await obtenirCode(m);
  m.t.codes.get(crypto.empreinte(code)).expire_le = PASSE();
  const r = await oauth.echangerJeton(m, corps, null, C);
  assert.equal(r.json.error, 'invalid_grant');
  assert.match(r.json.error_description, /expiré/);
});

test('O10 : redirect_uri différente de celle du code → invalid_grant', async () => {
  const m = monde();
  const { corps } = await obtenirCode(m);
  const r = await oauth.echangerJeton(m, { ...corps, redirect_uri: 'http://localhost:9999/callback' }, null, C);
  assert.equal(r.json.error, 'invalid_grant');
});

test('O13 : un jeton de rafraîchissement valide est refusé à un autre client, et reste utilisable par le sien', async () => {
  const m = monde();
  const { cl, j } = await connecter(m);
  const autre = await inscrire(m);
  const vol = await oauth.echangerJeton(m, { grant_type: 'refresh_token', refresh_token: j.json.refresh_token, client_id: autre.client_id }, null, C);
  assert.equal(vol.json.error, 'invalid_grant');
  const ok = await oauth.echangerJeton(m, { grant_type: 'refresh_token', refresh_token: j.json.refresh_token, client_id: cl.client_id }, null, C);
  assert.equal(ok.status, 200);
});

test('O14 : client à secret — mauvais secret → invalid_client', async () => {
  const m = monde();
  const cl = await inscrire(m, { redirect_uris: [RETOUR], token_endpoint_auth_method: 'client_secret_post' });
  const { corps } = await obtenirCode(m, { client: cl });
  const faux = await oauth.echangerJeton(m, { ...corps, client_secret: 'scs_' + 'x'.repeat(43) }, null, C);
  assert.equal(faux.status, 401);
  assert.equal(faux.json.error, 'invalid_client');
  const sans = await oauth.echangerJeton(m, corps, null, C);
  assert.equal(sans.json.error, 'invalid_client');
});

/* ── OAuth : vérification d'un appel ────────────────────────────────── */

test('O16 : jeton d’accès expiré → invalide', async () => {
  const m = monde();
  const { j } = await connecter(m);
  m.t.jetons.get(crypto.empreinte(j.json.access_token)).expire_le = PASSE();
  const v = await oauth.verifierAcces(m, 'Bearer ' + j.json.access_token, C);
  assert.equal(v.erreur, 'invalide');
  assert.match(v.description, /expiré/);
});

test('O20 : niveau plafonné par le client ; O21 : niveau plafonné par la portée', async () => {
  const m = monde();
  const a = await connecter(m, { niveau: 4 });
  m.t.clients.get(a.cl.client_id).niveau_max = 1;
  assert.equal((await oauth.verifierAcces(m, 'Bearer ' + a.j.json.access_token, C)).acteur.niveau, 1);
  const b = await connecter(m, { niveau: 2 });
  assert.equal((await oauth.verifierAcces(m, 'Bearer ' + b.j.json.access_token, C)).acteur.niveau, 2);
});

test('O23 : un jeton qui n’est ni d’accès ni personnel n’ouvre rien, même bien formé', async () => {
  const m = monde();
  const cl = await inscrire(m);
  const brut = 'sca_' + crypto.aleatoire(32);
  await m.creerJetons([{ empreinte: crypto.empreinte(brut), famille: 'f', nature: 'rafraichissement', client_id: cl.client_id, user_id: KIERON, scope: 'mcp:lecture', resource: C.ressource, expire_le: FUTUR() }]);
  const v = await oauth.verifierAcces(m, 'Bearer ' + brut, C);
  assert.equal(v.erreur, 'invalide');
  assert.match(v.description, /inconnu/);
});

test('O36 : un jeton de rafraîchissement présenté comme Bearer est « mal formé »', async () => {
  const m = monde();
  const { j } = await connecter(m);
  const v = await oauth.verifierAcces(m, 'Bearer ' + j.json.refresh_token, C);
  assert.equal(v.erreur, 'invalide');
  assert.match(v.description, /mal formé/);
});

/* ── OAuth : autorisation et décision ───────────────────────────────── */

test('O28 : le niveau accordé ne dépasse jamais la portée demandée par l’assistant', async () => {
  const m = monde();
  const { j } = await connecter(m, { scope: 'mcp:lecture', niveau: 4 });
  assert.equal(j.json.scope, 'mcp:lecture');
});

test('O29 : profil désactivé entre la demande et la décision → aucun code', async () => {
  const m = monde();
  const cl = await inscrire(m);
  const p = pkce();
  const d = await oauth.debuterAutorisation(m, new URLSearchParams({ response_type: 'code', client_id: cl.client_id, redirect_uri: RETOUR, code_challenge: p.c, code_challenge_method: 'S256' }), C, async () => null);
  m.t.profils.get(KIERON).actif = false;
  const dec = await oauth.decider(m, d.demandeId, KIERON, true, 1, C);
  assert.ok(dec.erreur);
  assert.equal(dec.redirect, undefined);
  assert.equal(m.t.codes.size, 0);
});

test('O37 : un client de jeton personnel ne passe pas par l’écran d’autorisation', async () => {
  const m = monde();
  const p = await oauth.creerJetonPersonnel(m, { userId: KIERON, nom: 'API', niveau: 1, jours: 7 }, C);
  m.t.clients.get(p.client_id).redirect_uris = [RETOUR];
  const pk = pkce();
  const d = await oauth.debuterAutorisation(m, new URLSearchParams({ response_type: 'code', client_id: p.client_id, redirect_uri: RETOUR, code_challenge: pk.c, code_challenge_method: 'S256' }), C, async () => null);
  assert.equal(d.type, 'page_erreur');
  assert.match(d.message, /jetons personnels/);
});

/* ── Crypto, protocole, serveur ─────────────────────────────────────── */

test('K3 : l’empreinte d’une action dépend de ses paramètres', () => {
  const base = { type: 'produit.prix', userId: KIERON, montantMinor: 990, versionObjet: 'v1' };
  assert.notEqual(crypto.empreinteAction({ ...base, params: { prix: 9.9 } }), crypto.empreinteAction({ ...base, params: { prix: 0.1 } }));
});

test('K4 : PKCE — un code_verifier trop court est refusé même si son empreinte correspond', () => {
  const court = 'abc';
  assert.equal(crypto.pkceValide(court, createHash('sha256').update(court).digest('base64url')), false);
  const bon = pkce();
  assert.equal(crypto.pkceValide(bon.v, bon.c), true);
});

test('P11 : le résumé d’un outil passe par la garde de sortie', async () => {
  const m = monde();
  const outil = { nom: 'test_resume', titre: 't', domaine: 'commandes', niveau: 1, lectureSeule: true, description: 'test', entree: S.objet({}),
    async executer() { return { donnees: {}, resume: 'Écrire à jeanne.test@exemple-client.fr ou au +33 6 12 34 56 78', statut_donnees: 'reel', sources: [] }; } };
  const acteur = { userId: KIERON, libelle: 'Kieron', emailMasque: null, clientId: 'c', assistant: 'claude', niveau: 1, domaines: new Set(['commandes']), outilsInterdits: new Set(), natureJeton: 'acces' };
  const env = { acteur, outils: [outil], desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: m, config: C, reglages: await m.reglages(), pont: null, maintenant: new Date(), db: null } };
  const r = (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'test_resume', arguments: {} } }, env)).result;
  const txt = JSON.stringify(r);
  assert.ok(!txt.includes('jeanne.test@'), txt);
  assert.ok(!txt.includes('12 34 56 78'), txt);
});

test('S7 : sans jeton, 401 « unauthorized » avant toute lecture du corps, rien au journal', async () => {
  const m = monde();
  const req = new Request('https://admin.exemple.test/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: '{pas du json' });
  const r = await serveur.traiterPost(req, { magasin: m, config: C, outils: OUTILS, db: null, pontPour: () => null });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, 'unauthorized');
  assert.doesNotMatch(r.headers.get('www-authenticate'), /invalid_token/);
  assert.equal(m.t.journal.length, 0);
});

/* ── Écran de consentement ──────────────────────────────────────────── */

// Compte du back-office simulé : seul le jeton « bon » est un admin.
supabaseAdmin.auth.getUser = async (t) => ({ data: { user: t === 'bon' ? { id: KIERON, email: 'titulaire@exemple.test', app_metadata: { role: 'admin' } } : null }, error: null });

async function demandeConsentement(m, scope) {
  const cl = await inscrire(m);
  const p = pkce();
  const q = { response_type: 'code', client_id: cl.client_id, redirect_uri: RETOUR, code_challenge: p.c, code_challenge_method: 'S256' };
  if (scope) q.scope = scope;
  return (await oauth.debuterAutorisation(m, new URLSearchParams(q), C, async () => null)).demandeId;
}
function reqConsent(corps, entetes = {}) {
  return new NextRequest(C.origine + '/api/mcp/oauth/autoriser', { method: 'POST', headers: { 'content-type': 'application/json', origin: C.origine, 'sec-fetch-site': 'same-origin', authorization: 'Bearer bon', ...entetes }, body: JSON.stringify(corps) });
}

test('N1 : origine étrangère refusée (403 « Origine refusée »)', async () => {
  const m = monde();
  const demande = await demandeConsentement(m);
  const r = await consent.decisionConsentement(reqConsent({ op: 'infos', demande }, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' }), m, C);
  assert.equal(r.status, 403);
  assert.equal((await r.json()).erreur, 'Origine refusée');
});

test('N2 : le seul cookie ne suffit pas, un Bearer est exigé', async () => {
  const m = monde();
  const demande = await demandeConsentement(m);
  const req = reqConsent({ op: 'infos', demande }, { authorization: '', cookie: 'sd_admin_token=bon' });
  const r = await consent.decisionConsentement(req, m, C);
  assert.equal(r.status, 401);
});

test('N3 : une requête du pont MCP ne décide jamais d’un consentement', async () => {
  const m = monde();
  const demande = await demandeConsentement(m);
  const req = reqConsent({ op: 'infos', demande });
  contexte.marquerRequeteInterne(req, pontMod.utilisateurSynthetique({ userId: KIERON, libelle: 'Kieron', clientId: 'c' }));
  const r = await consent.decisionConsentement(req, m, C);
  assert.equal(r.status, 403);
});

test('N4 : la page de consentement interdit l’affichage en cadre', () => {
  const r = consent.pageConsentement(new Request(C.origine + '/api/mcp/oauth/autoriser?demande=12345678-1234-4234-8234-123456789012'), C);
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
});

test('N5 : sans case cochée, pas de portée finance, même demandée par l’assistant', async () => {
  const m = monde();
  const demande = await demandeConsentement(m, 'mcp:lecture mcp:finance');
  const r = await consent.decisionConsentement(reqConsent({ op: 'decider', demande, accepte: true, niveau: 1 }), m, C);
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const codes = [...m.t.codes.values()];
  assert.equal(codes.length, 1);
  assert.ok(!codes[0].scope.includes('mcp:finance'), codes[0].scope);
});

test('N6 : 30 tentatives de consentement par 10 minutes au plus', async () => {
  const m = monde();
  const demande = await demandeConsentement(m);
  const statuts = [];
  for (let i = 0; i < 31; i++) statuts.push((await consent.decisionConsentement(reqConsent({ op: 'infos', demande }), m, C)).status);
  assert.equal(statuts[0], 200);
  assert.equal(statuts[30], 429);
});

/* ── Actions en deux temps ──────────────────────────────────────────── */

let executions = 0;
actions.declarerTypeAction({ type: 'test.mutation', niveau: 3, titre: 'Action de test', conversationPossible: true, async executeur() { executions++; return { ok: true }; } });

const acteurN = (niveau) => ({ userId: KIERON, libelle: 'Kieron', emailMasque: null, clientId: 'c', assistant: 'claude', niveau, domaines: new Set(['actions']), outilsInterdits: new Set(), natureJeton: 'acces' });
async function preparer(m, niveau = 3) {
  return actions.preparerAction({ magasin: m, config: C, reglages: await m.reglages(), acteur: acteurN(niveau), maintenant: new Date(), pont: null, db: null },
    { type: 'test.mutation', params: { x: randomBytes(4).toString('hex') }, resume: 'test', consequences: [] });
}
const confirmer = async (m, d, niveau = 3) => actions.confirmerAction({ magasin: m, reglages: await m.reglages(), id: d.action_id, empreinte: d.empreinte, par: acteurN(niveau), canal: 'back_office', pontPour: () => null, db: null });

test('A9 : préparer demande le niveau du type', async () => {
  const m = monde({ 'execution.active': true });
  await assert.rejects(preparer(m, 2), /niveau 3/);
  assert.equal(m.t.actions.size, 0);
});

test('A6 : confirmer demande le niveau du type, même pour la personne qui a préparé', async () => {
  const m = monde({ 'execution.active': true });
  const d = await preparer(m);
  const avant = executions;
  const r = await confirmer(m, d, 2);
  assert.equal(r.ok, false);
  assert.match(r.raison, /Niveau 3 requis/);
  assert.equal(executions, avant);
});

test('A7 : une action déjà exécutée n’est pas reconfirmée (statut dit)', async () => {
  const m = monde({ 'execution.active': true });
  const d = await preparer(m);
  assert.equal((await confirmer(m, d)).ok, true);
  const r = await confirmer(m, d);
  assert.equal(r.ok, false);
  assert.match(r.raison, /déjà executee/);
});

test('A8 : type désactivé → coupé, rien n’est exécuté', async () => {
  const m = monde({ 'execution.active': true });
  const d = await preparer(m);
  m.t.reglages.set('actions.test.mutation.active', false);
  const avant = executions;
  const r = await confirmer(m, d);
  assert.equal(r.code, 'coupee');
  assert.equal(executions, avant);
});

/* ── Administration ─────────────────────────────────────────────────── */

function depsAdmin(m, ecritures = []) {
  const mcp = { from(table) {
    const ch = {
      upsert: (v) => { ecritures.push({ table, v }); return Promise.resolve({ data: null, error: null }); },
      update: (v) => { ecritures.push({ table, v }); return ch; }, insert: (v) => { ecritures.push({ table, v }); return ch; },
      eq: () => ch, is: () => ch, select: () => ch, single: () => Promise.resolve({ data: { id: 'x' }, error: null }),
      then: (ok) => ok({ data: [], error: null }),
    };
    return ch;
  } };
  const comptes = [{ id: KIERON, email: 'titulaire@exemple.test', app_metadata: { role: 'admin' } }, { id: VICTORIA, email: 'victoria@exemple.test', app_metadata: { role: 'admin' } }];
  return { magasin: m, config: C, mcp, auth: { admin: { listUsers: async () => ({ data: { users: comptes }, error: null }) } }, db: null, outils: OUTILS, administrateurs: ['titulaire@exemple.test'], pontPour: () => null };
}
const TITULAIRE = { id: KIERON, email: 'titulaire@exemple.test' };
const VICTO = { id: VICTORIA, email: 'victoria@exemple.test' };

test('D3 : un profil créé sans domaines n’a jamais la finance', async () => {
  const m = monde(); const ecr = [];
  const r = await admin.operation(TITULAIRE, { op: 'profil', user_id: VICTORIA, libelle: 'Victoria', niveau_max: 2, actif: true }, depsAdmin(m, ecr));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const p = ecr.find(e => e.table === 'profils').v;
  assert.ok(p.domaines.length > 0);
  assert.ok(!p.domaines.includes('finance'));
});

test('D5 : profil MCP inactif → pas de confirmation depuis le back-office', async () => {
  const m = monde({ 'execution.active': true });
  const d = await preparer(m);
  m.t.profils.get(KIERON).actif = false;
  const avant = executions;
  const r = await admin.operation(TITULAIRE, { op: 'confirmer_action', id: d.action_id, empreinte: d.empreinte }, depsAdmin(m));
  assert.equal(r.status, 403);
  assert.equal(executions, avant);
});

test('D6 : on n’annule pas l’action d’un autre sans être administrateur MCP', async () => {
  const m = monde({ 'execution.active': true });
  const d = await preparer(m);
  const r = await admin.operation(VICTO, { op: 'annuler_action', id: d.action_id }, depsAdmin(m));
  assert.equal(r.status, 404);
  assert.equal(m.t.actions.get(d.action_id).statut, 'en_attente');
});

test('D7 : la route d’administration MCP refuse le pont (un assistant ne s’administre pas)', async () => {
  const p = pontMod.creerPont(acteurN(4));
  const r = await p.appeler(routeAdmin.GET, { chemin: '/api/admin/mcp' });
  assert.equal(r.statut, 401);
  const r2 = await p.appeler(routeAdmin.POST, { methode: 'POST', chemin: '/api/admin/mcp', corps: { op: 'reglage', cle: 'execution.active', valeur: true } });
  assert.equal(r2.statut, 401);
});

/* ── SQL (migration 500) : environnement pessimiste ─────────────────── */
/* L'hébergeur peut donner tout par défaut aux rôles anon/authenticated
   (privilèges par défaut) : la migration doit tout refermer elle-même. */

test('G5, G7, G8, G13, G14 : droits refermés par la migration elle-même ; finance jamais par défaut', async () => {
  const db = new PGlite({ extensions: { pgcrypto, uuid_ossp } });
  await fichier(db, resolve(import.meta.dirname, '../growth/supabase-fixture.sql'));
  await db.exec(`ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES GRANT ALL ON FUNCTIONS TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES GRANT ALL ON SEQUENCES TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES GRANT USAGE ON SCHEMAS TO anon, authenticated;`);
  await fichier(db, resolve(migrations, '500_mcp_socle.sql'));
  const q = async (sql) => (await db.query(sql)).rows;
  // G14
  for (const role of ['anon', 'authenticated']) assert.equal((await q(`SELECT has_schema_privilege('${role}', 'mcp', 'USAGE') AS v`))[0].v, false, role);
  // G13 + G7
  const tables = (await q(`SELECT tablename FROM pg_tables WHERE schemaname = 'mcp'`)).map(r => r.tablename);
  assert.ok(tables.length >= 8);
  for (const t of tables) {
    for (const role of ['anon', 'authenticated']) {
      for (const droit of ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) {
        assert.equal((await q(`SELECT has_table_privilege('${role}', 'mcp.${t}', '${droit}') AS v`))[0].v, false, `${role} ${droit} ${t}`);
      }
    }
    assert.equal((await q(`SELECT has_table_privilege('service_role', 'mcp.${t}', 'TRUNCATE') AS v`))[0].v, false, `service_role TRUNCATE ${t}`);
  }
  // G8
  const fonctions = await q(`SELECT p.oid::regprocedure::text AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'mcp'`);
  assert.ok(fonctions.length >= 3);
  for (const { f } of fonctions) for (const role of ['anon', 'authenticated']) {
    assert.equal((await q(`SELECT has_function_privilege('${role}', '${f}', 'EXECUTE') AS v`))[0].v, false, `${role} ${f}`);
  }
  // G5
  await db.exec(`INSERT INTO mcp.profils (user_id, libelle) VALUES ('55555555-5555-4555-8555-555555555555', 'Défaut')`);
  const dom = (await q(`SELECT domaines FROM mcp.profils WHERE libelle = 'Défaut'`))[0].domaines;
  assert.ok(dom.length > 0);
  assert.ok(!dom.includes('finance'), String(dom));
  await db.close();
});

/* ── Fuites financières (F6, F7, F10, F12, F13 ; Supply M8) ─────────── */

function base(tables, lectures = []) {
  const chaine = (table) => {
    const filtres = [];
    const r = new Proxy(function () {}, {
      get(_c, p) {
        if (p === 'then') return (ok) => { const rows = (tables[table] || []).filter(l => filtres.every(f => f(l))); return ok({ data: rows, error: null, count: rows.length }); };
        if (p === 'select') return (cols) => { lectures.push(`${table}:${cols}`); return r; };
        if (p === 'eq') return (k, v) => { filtres.push(l => !(k in l) || l[k] === v); return r; };
        if (p === 'maybeSingle') return () => Promise.resolve({ data: (tables[table] || []).filter(l => filtres.every(f => f(l)))[0] ?? null, error: null });
        return () => r;
      },
      apply() { return r; },
    });
    return r;
  };
  return { from: chaine, schema: () => ({ from: chaine }) };
}
async function ctxSans(domaines, db, pont = null, niveau = 3) {
  const m = monde();
  return { magasin: m, config: C, reglages: await m.reglages(), pont, maintenant: new Date('2026-12-07T10:00:00Z'), db, acteur: { ...acteurN(niveau), domaines: new Set(domaines) } };
}
const outil = (nom) => OUTILS.find(o => o.nom === nom);

test('F6 : sans finance, la préparation d’un prix ne cite pas la marge', async () => {
  const P = '12345678-1234-4234-8234-123456789012';
  const ctx = await ctxSans(['catalogue'], base({ products: [{ id: P, name_fr: 'Kexchoklad', price: 10, cost_price: 4, updated_at: 'x' }] }));
  const r = await outil('produit_preparer_prix').executer(ctx, { produit_id: P, nouveau_prix_eur: 12, motif: 'Essai' });
  const txt = JSON.stringify(r);
  assert.doesNotMatch(txt, /Marge catalogue TTC/);
  assert.doesNotMatch(txt, /60\.0 %|66\.7 %/);
});

test('F7 : sans finance, les totaux de tickets ne sont même pas lus', async () => {
  const lectures = [];
  const ctx = await ctxSans(['achats'], base({ purchase_tickets: [], receptions: [] }, lectures));
  await outil('achats_tickets_receptions').executer(ctx, { limite: 5 });
  const l = lectures.find(x => x.startsWith('purchase_tickets:'));
  assert.ok(l);
  assert.doesNotMatch(l, /total_ocr|total_lines|goods_eur_ht|exchange_rate/);
});

test('F10 : sans finance, les lignes de proposition ne portent ni coût, ni marge, ni prix plafond', async () => {
  const pont = { appeler: async () => ({ statut: 200, json: { propositions: [{ id: 'p1', statut: 'proposee', motif: 'panier 600 € sous 750 €', budget_minor: 100000, lignes: [{ product_id: 'x', enveloppe: 'reassort', quantite: 3, cout_minor: 450, marge_attendue_minor: 300, prix_max_sek: 39 }] }] } }) };
  const ctx = await ctxSans(['achats'], null, pont);
  const r = await outil('achats_propositions').executer(ctx, { limite: 3 });
  const l = r.donnees[0].lignes[0];
  for (const k of ['cout_eur', 'marge_attendue_eur', 'prix_max_sek']) assert.ok(!(k in l), k);
  assert.ok(!('budget_eur' in r.donnees[0]));
  assert.doesNotMatch(balayable(r.donnees), /600|750/);
});

test('F12 (M8) : sans finance, un montant écrit dans une alerte est masqué', async () => {
  const db = base({ alerts: [{ severity: 'haute', source: 'supply', message: 'Dépense inhabituelle : 845,20 € chez Grossiste', opened_at: '2026-12-07T08:00:00Z' }] });
  const ctx = await ctxSans(['direction'], db, null, 1);
  const r = await outil('direction_priorites').executer(ctx, { limite: 15 });
  const txt = JSON.stringify(r.donnees);
  assert.match(txt, /Dépense inhabituelle/);
  assert.doesNotMatch(balayable(txt), /845/);
});

test('point 4 (8/12) : signal d’anomalies sans finance neutre (nombre seul), avec finance détaillé', async () => {
  const anomalies = [{ gravite: 'haute', type: 'depense_inhabituelle', objet: 'Facture Grossiste', montant_minor: 84520, vue_derniere: '2026-12-07T08:00:00Z' }, { gravite: 'basse', type: 'ecart_stock', objet: 'Kexchoklad', montant_minor: null, vue_derniere: '2026-12-06T08:00:00Z' }];
  const sans = await outil('direction_priorites').executer(await ctxSans(['direction'], base({ anomalies }), null, 1), { limite: 15 });
  const s = JSON.stringify(sans.donnees);
  assert.match(s, /2 anomalie\(s\) Supply ouverte\(s\) — détail : outil finance_anomalies ou écran Supply → Anomalies\./);
  assert.doesNotMatch(s, /réservé|Grossiste|depense_inhabituelle|Kexchoklad/);
  assert.doesNotMatch(balayable(s), /845/);
  const avec = JSON.stringify((await outil('direction_priorites').executer(await ctxSans(['direction', 'finance'], base({ anomalies }), null, 1), { limite: 15 })).donnees);
  assert.match(avec, /depense_inhabituelle — Facture Grossiste \(845\.20 €\)/);
});

test('F13 : la liste Gekås sans finance ne cite ni prix, ni budget, ni somme, même si une ligne porte un prix', () => {
  const lignes = [{ enveloppe: 'reassort', antal: 3, produkt: 'Kexchoklad', ean: '7310350118663', senaste_pris_sek: 12.5 }];
  const sans = achats.texteListeGekas({ magasin: 'Gekås', budgetSek: 5000, lignes, fin: false, totalSek: 37.5, sansPrix: 0 });
  assert.match(sans, /3 × Kexchoklad/);
  assert.doesNotMatch(sans, /kr|5000|12\.5|37/);
  const avec = achats.texteListeGekas({ magasin: 'Gekås', budgetSek: 5000, lignes, fin: true, totalSek: 37.5, sansPrix: 0 });
  assert.match(avec, /ca 12\.5 kr\/st/);
});
