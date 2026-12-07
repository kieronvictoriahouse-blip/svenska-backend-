import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { NextRequest } from 'next/server.js';
import { magasinMemoire, profils, KIERON } from './magasin-memoire.mjs';

/* Pont MCP → routes admin : les trois tests demandés par Growth.
   1. Aucune requête venue de l'extérieur, quels que soient ses en-têtes
      ou cookies « MCP », ne passe par le chemin 0 de requireAuth.
   2. MCP_ACTIF absent : aucun pont construit, aucune requête marquée.
   3. Le rôle admin du compte Supabase est relu à CHAQUE appel : retiré,
      l'appel suivant est refusé avant tout pont. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const auth = charger('src/lib/auth.ts');
const contexte = charger('src/lib/mcp/pont-contexte.ts');
const pont = charger('src/lib/mcp/pont.ts');
const oauth = charger('src/lib/mcp/oauth.ts');
const serveur = charger('src/lib/mcp/serveur.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');

const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const appel = (jeton, nom = 'conversion_drapeaux') => new Request('https://admin.exemple.test/api/mcp', {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', authorization: 'Bearer ' + jeton },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: nom, arguments: {} } }),
});
function deps(m, config, compte) {
  return {
    magasin: m, config, outils: OUTILS, db: null,
    pontPour: (acteur) => { compte.ponts++; return { async appeler() { compte.appels++; return { statut: 200, json: { drapeau: true } }; } }; },
  };
}

test('pont 1 : en-têtes, cookies ou clone « MCP » venus de l’extérieur → jamais le chemin 0', async () => {
  const variantes = [
    { authorization: 'Bearer interne-mcp', 'x-mcp-interne': '1' },
    { 'x-mcp-interne': 'true', 'x-mcp-acteur': JSON.stringify({ id: KIERON, app_metadata: { role: 'admin' } }) },
    { cookie: 'mcp=1; mcp_interne=1; sd_admin_token=interne-mcp', 'sec-fetch-site': 'same-origin' },
    { authorization: 'Bearer mcp:Kieron', 'user-agent': 'mcp-pont' },
  ];
  for (const h of variantes) {
    const r = new NextRequest('https://admin.exemple.test/api/admin/paniers', { headers: h });
    assert.equal(contexte.acteurInterne(r), undefined, JSON.stringify(h));
    assert.equal(await auth.requireAuth(r), null, JSON.stringify(h));
  }
  // Une vraie requête du pont, recopiée dans un nouvel objet (même URL, mêmes en-têtes) : plus d'acteur.
  let copie = null;
  const p = pont.creerPont({ userId: KIERON, libelle: 'Kieron', emailMasque: null, clientId: 'c1', assistant: 'claude', niveau: 1, domaines: new Set(), outilsInterdits: new Set(), natureJeton: 'acces' });
  await p.appeler(async (req) => { assert.ok(contexte.acteurInterne(req)); copie = new NextRequest(req.url, { headers: req.headers }); return new Response('{}'); }, { chemin: '/api/admin/paniers' });
  assert.equal(contexte.acteurInterne(copie), undefined);
  assert.equal(await auth.requireAuth(copie), null);
});

test('pont 2 : MCP_ACTIF absent → 404, aucun pont construit, aucune requête marquée', async () => {
  const m = magasinMemoire(); profils(m);
  const { jeton } = await oauth.creerJetonPersonnel(m, { userId: KIERON, nom: 'API', niveau: 1, jours: 7 }, C);
  const origine = contexte.marquerRequeteInterne;
  let marquees = 0;
  contexte.marquerRequeteInterne = (...a) => { marquees++; return origine(...a); };
  try {
    const compte = { ponts: 0, appels: 0 };
    for (const off of [configMcp({}), configMcp({ MCP_ACTIF: '0', MCP_ORIGINE: 'https://admin.exemple.test' }), configMcp({ MCP_ACTIF: '1' })]) {
      const r = await serveur.traiterPost(appel(jeton), deps(m, off, compte));
      assert.equal(r.status, 404);
    }
    assert.deepEqual(compte, { ponts: 0, appels: 0 });
    assert.equal(marquees, 0);
    // Contrôle : allumé, le même jeton passe bien par le pont (le test ci-dessus n'est pas vide).
    const r = await serveur.traiterPost(appel(jeton), deps(m, C, compte));
    assert.equal(r.status, 200);
    assert.equal(compte.ponts, 1);
    // Contrôle de l'espion : le vrai pont marque bien sa requête (le compteur à 0 plus haut a un sens).
    await pont.creerPont({ userId: KIERON, libelle: 'Kieron', clientId: 'c1', domaines: new Set(), outilsInterdits: new Set() }).appeler(async () => new Response('{}'), { chemin: '/x' });
    assert.equal(marquees, 1);
  } finally { contexte.marquerRequeteInterne = origine; }
});

test('pont 3 : rôle admin relu à chaque appel ; retiré → refus avant tout pont, sans cache', async () => {
  const m = magasinMemoire(); profils(m);
  const { jeton } = await oauth.creerJetonPersonnel(m, { userId: KIERON, nom: 'API', niveau: 1, jours: 7 }, C);
  const compte = { ponts: 0, appels: 0 };
  const avant = m.t.lecturesAdmin || 0;
  for (let i = 0; i < 3; i++) assert.equal((await serveur.traiterPost(appel(jeton), deps(m, C, compte))).status, 200);
  assert.equal((m.t.lecturesAdmin || 0) - avant, 3, 'une lecture du rôle par appel');
  // Le titulaire retire le rôle admin du compte Supabase ; le profil MCP, lui, reste actif.
  m.t.nonAdmins = new Set([KIERON]);
  assert.equal(m.t.profils.get(KIERON).actif, true);
  const refus = await serveur.traiterPost(appel(jeton), deps(m, C, compte));
  assert.ok(refus.status === 401 || refus.status === 403, String(refus.status));
  assert.equal(compte.ponts, 3, 'aucun pont construit après le retrait');
  assert.equal((await oauth.verifierAcces(m, 'Bearer ' + jeton, C)).erreur, 'refuse');
  // Rôle rendu : l'accès revient, toujours relu.
  m.t.nonAdmins.clear();
  assert.equal((await serveur.traiterPost(appel(jeton), deps(m, C, compte))).status, 200);
  // L'acteur que voient les routes est admin, au nom du canal MCP (jamais l'adresse réelle).
  const u = pont.utilisateurSynthetique({ userId: KIERON, libelle: 'Kieron', clientId: 'c1' });
  assert.equal(auth.estAdmin(u), true);
  assert.equal(u.email, 'mcp:Kieron');
});
