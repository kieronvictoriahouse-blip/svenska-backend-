const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs } = require('./charger-ts.cjs');

/* Reconstruction nocturne de la vitrine (Merchant) : aucun réseau, fetch factice. */

const V = chargerTs('src/lib/vitrine-rafraichir.ts');
const HOOK = 'https://api.vercel.com/v1/integrations/deploy/prj_Abc123/Kz9xYw';

test('adresse : seul un Deploy Hook Vercel en https est accepté', () => {
  assert.ok(V.adresseHookValide(HOOK));
  assert.ok(V.adresseHookValide(HOOK + '/'));
  for (const x of [
    '', null, 42, 'pas une adresse',
    'http://api.vercel.com/v1/integrations/deploy/prj_Abc123/Kz9xYw',
    'https://evil.example.com/v1/integrations/deploy/prj_Abc123/Kz9xYw',
    'https://api.vercel.com.evil.example.com/v1/integrations/deploy/prj_Abc123/Kz9xYw',
    'https://user:pw@api.vercel.com/v1/integrations/deploy/prj_Abc123/Kz9xYw',
    'https://api.vercel.com:8443/v1/integrations/deploy/prj_Abc123/Kz9xYw',
    'https://api.vercel.com/v13/deployments',
    'https://api.vercel.com/v1/integrations/deploy/prj_Abc123/Kz9xYw/../../../v13/deployments',
  ]) assert.equal(V.adresseHookValide(x), null, String(x));
});

test('sans variable : ignorée, aucun appel', async () => {
  let appels = 0;
  const r = await V.rafraichirVitrine(undefined, async () => { appels++; return { ok: true, status: 201 }; });
  assert.equal(r.statut, 'ignore');
  assert.equal(appels, 0);
});

test('adresse invalide : erreur, aucun appel, adresse jamais recopiée', async () => {
  let appels = 0;
  const r = await V.rafraichirVitrine('https://evil.example.com/x', async () => { appels++; return { ok: true, status: 201 }; });
  assert.equal(r.statut, 'erreur');
  assert.equal(appels, 0);
  assert.doesNotMatch(JSON.stringify(r), /evil/);
});

test('demande acceptée : un seul POST, statut « demande »', async () => {
  const vus = [];
  const r = await V.rafraichirVitrine(HOOK, async (url, init) => { vus.push([url, init.method]); return { ok: true, status: 201 }; });
  assert.deepEqual(r, { statut: 'demande', code: 201 });
  assert.deepEqual(vus, [[HOOK, 'POST']]);
});

test('refus ou panne de Vercel : erreur lisible, sans l\'adresse ni sa clé', async () => {
  const refus = await V.rafraichirVitrine(HOOK, async () => ({ ok: false, status: 404 }));
  assert.equal(refus.statut, 'erreur');
  assert.equal(refus.code, 404);
  const panne = await V.rafraichirVitrine(HOOK, async () => { throw new Error('ECONNRESET ' + HOOK); });
  assert.equal(panne.statut, 'erreur');
  for (const r of [refus, panne]) assert.doesNotMatch(JSON.stringify(r), /Kz9xYw|prj_Abc123/);
  const lent = await V.rafraichirVitrine(HOOK, (url, init) => new Promise((_, rej) => {
    init.signal.addEventListener('abort', () => { const e = new Error('abort'); e.name = 'AbortError'; rej(e); });
  }), 20);
  assert.equal(lent.statut, 'erreur');
  assert.match(lent.raison, /à temps/);
});

test('planification : une fois par nuit, avant la lecture du flux à minuit (Paris)', () => {
  const v = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'vercel.json'), 'utf8'));
  const c = v.crons.filter(x => x.path === '/api/cron/vitrine');
  assert.equal(c.length, 1);
  assert.equal(c[0].schedule, '30 21 * * *');
  const route = fs.readFileSync(path.join(__dirname, '..', '..', 'src/app/api/cron/vitrine/route.ts'), 'utf8');
  assert.match(route, /Bearer \$\{secret\}/);
  assert.doesNotMatch(route, /FRONT_DEPLOY_HOOK_URL[^\n]*(json|message|log)/i);
});
