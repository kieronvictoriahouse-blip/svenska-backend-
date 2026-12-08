const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* Auteur des décisions Supply (src/lib/supply/api.ts) : « titulaire »
   depuis le back-office, « mcp:<libellé> » quand la requête vient du pont
   MCP (utilisateur synthétique, app_metadata.provider = 'mcp'). Avant,
   une piste transmise par le MCP était enregistrée « titulaire ». */

const RACINE = path.join(__dirname, '../..');
let utilisateur = null;
const api = chargerTs('src/lib/supply/api.ts', { '@/lib/auth': { requireAuth: async () => utilisateur } });
const req = (url = 'http://test.local/api/supply/opportunites') => ({ url, headers: new Headers(), nextUrl: new URL(url) });

test('auteur : back-office = titulaire ; pont MCP = mcp:<libellé>', () => {
  assert.equal(api.auteurDecision({ email: 'admin@example.com', app_metadata: { role: 'admin', provider: 'email' } }), 'titulaire');
  assert.equal(api.auteurDecision({ email: 'mcp:Kieron', app_metadata: { role: 'admin', provider: 'mcp' } }), 'mcp:Kieron');
  // Un e-mail « mcp:… » sans le fournisseur MCP n'est pas cru.
  assert.equal(api.auteurDecision({ email: 'mcp:Faux', app_metadata: { role: 'admin', provider: 'google' } }), 'titulaire');
  assert.equal(api.auteurDecision({ email: null, app_metadata: { provider: 'mcp' } }), 'mcp:inconnu');
  // Préfixe seul : « mcp: » serait refusé par la contrainte de 316 (500 à l'enregistrement).
  assert.equal(api.auteurDecision({ email: 'mcp:', app_metadata: { provider: 'mcp' } }), 'mcp:inconnu');
  assert.equal(api.auteurDecision({ email: 'mcp:' + 'x'.repeat(100), app_metadata: { provider: 'mcp' } }).length, 60);
});

test('garde : rend l’auteur ; sans utilisateur, 401', async () => {
  utilisateur = { id: 'u1', email: 'mcp:Kieron', app_metadata: { role: 'admin', provider: 'mcp' } };
  assert.deepEqual(await api.garde(req()), { adminId: 'u1', boutique: 'sc', auteur: 'mcp:Kieron' });
  utilisateur = { id: 'u1', email: 'admin@example.com', app_metadata: { role: 'admin' } };
  assert.equal((await api.garde(req())).auteur, 'titulaire');
  utilisateur = null;
  assert.equal((await api.garde(req())).status, 401);
});

test('opportunités : la décision enregistre l’auteur de la garde, plus « titulaire » en dur', () => {
  const src = fs.readFileSync(path.join(RACINE, 'src/app/api/supply/opportunites/route.ts'), 'utf8');
  assert.match(src, /decide_par: g\.auteur/);
  assert.doesNotMatch(src, /decide_par: 'titulaire'/);
});
