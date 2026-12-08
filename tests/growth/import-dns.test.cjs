const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const zlib = require('node:zlib');
const { chargerTs, racine } = require('./charger-ts.cjs');

/* Import : connexion épinglée sur l'adresse contrôlée (suite du
   contre-audit Conversion du 8/12, reste « épinglage DNS »). Serveur
   local seulement (127.0.0.1) ; les noms utilisés ne se résolvent pas
   (.invalid) : si la lecture aboutit, c'est que l'IP épinglée a servi. */

const A = chargerTs('src/lib/import/adresse.ts');
const { lireHttpEpinglee } = chargerTs('src/lib/import/http-epingle.ts');

const PUBLIQUE = '93.184.216.34';

function serveur(gere) {
  return new Promise((ok) => {
    const s = http.createServer(gere);
    s.listen(0, '127.0.0.1', () => ok({ s, port: s.address().port, fermer: () => new Promise(f => s.close(f)) }));
  });
}

async function lireTout(res) {
  const r = res.body.getReader();
  const morceaux = [];
  for (;;) { const { done, value } = await r.read(); if (done) break; morceaux.push(Buffer.from(value)); }
  return Buffer.concat(morceaux).toString('utf8');
}

const init = () => ({ headers: { 'User-Agent': 'test' }, signal: AbortSignal.timeout(5000) });

test('lecture épinglée : un nom qui ne se résout pas est lu sur l’IP donnée, Host intact', async () => {
  let hote = null;
  const { port, fermer } = await serveur((req, res) => { hote = req.headers.host; res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<h1>ok</h1>'); });
  try {
    const res = await lireHttpEpinglee(new URL(`http://boutique.invalid:${port}/fiche?id=1`), '127.0.0.1', init());
    assert.equal(res.status, 200);
    assert.equal(res.ok, true);
    assert.equal(res.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(await lireTout(res), '<h1>ok</h1>');
    assert.equal(hote, `boutique.invalid:${port}`);
  } finally { await fermer(); }
});

test('lecture épinglée : gzip décompressé, redirection rendue telle quelle (jamais suivie)', async () => {
  const { port, fermer } = await serveur((req, res) => {
    if (req.url === '/redir') { res.writeHead(302, { location: 'http://10.0.0.5/secret' }); res.end('corps'); return; }
    res.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'text/html' }); res.end(zlib.gzipSync('compressé'));
  });
  try {
    const z = await lireHttpEpinglee(new URL(`http://boutique.invalid:${port}/`), '127.0.0.1', init());
    assert.equal(await lireTout(z), 'compressé');
    const r = await lireHttpEpinglee(new URL(`http://boutique.invalid:${port}/redir`), '127.0.0.1', init());
    assert.equal(r.status, 302);
    assert.equal(r.headers.get('location'), 'http://10.0.0.5/secret');
    await r.body.cancel();
  } finally { await fermer(); }
});

test('lecture épinglée : br et deflate décompressés aussi (contre-audit D16, D17)', async () => {
  const { port, fermer } = await serveur((req, res) => {
    if (req.url === '/br') { res.writeHead(200, { 'content-encoding': 'br' }); res.end(zlib.brotliCompressSync(Buffer.from('brötli'))); return; }
    res.writeHead(200, { 'content-encoding': 'deflate' }); res.end(zlib.deflateSync(Buffer.from('déflaté')));
  });
  try {
    assert.equal(await lireTout(await lireHttpEpinglee(new URL(`http://boutique.invalid:${port}/br`), '127.0.0.1', init())), 'brötli');
    assert.equal(await lireTout(await lireHttpEpinglee(new URL(`http://boutique.invalid:${port}/d`), '127.0.0.1', init())), 'déflaté');
  } finally { await fermer(); }
});

test('lirePublique sans lecteur : refus net, jamais de lecture non épinglée', async () => {
  await assert.rejects(A.lirePublique(new URL('https://boutique.example/p'), { resoudre: async () => [PUBLIQUE], entetes: {}, delaiMs: 1000, octetsMax: 10 }), /lecteur épinglé manquant/);
});

test('lecture épinglée : encodage inconnu refusé, IP invalide refusée, délai respecté', async () => {
  const { port, fermer } = await serveur((req, res) => {
    if (req.url === '/lent') { setTimeout(() => { try { res.end('trop tard'); } catch {} }, 3000); return; }
    res.writeHead(200, { 'content-encoding': 'zstd-inconnu' }); res.end('x');
  });
  try {
    await assert.rejects(lireHttpEpinglee(new URL(`http://boutique.invalid:${port}/`), '127.0.0.1', init()), /encodage/);
    await assert.rejects(lireHttpEpinglee(new URL(`http://boutique.invalid:${port}/`), 'pas-une-ip', init()), /épinglée invalide/);
    await assert.rejects(lireHttpEpinglee(new URL(`ftp://boutique.invalid/`), '127.0.0.1', init()), /http ou https/);
    const t0 = Date.now();
    await assert.rejects(lireHttpEpinglee(new URL(`http://boutique.invalid:${port}/lent`), '127.0.0.1', { headers: {}, signal: AbortSignal.timeout(300) }));
    assert.ok(Date.now() - t0 < 2500);
  } finally { await fermer(); }
});

test('verifierAdresse : une seule résolution, IPv4 d’abord, toute adresse interne refuse', async () => {
  let n = 0;
  const r1 = await A.verifierAdresse(new URL('https://boutique.example/'), async () => { n++; return ['2606:2800:220:1::1', PUBLIQUE]; });
  assert.deepEqual(r1, { motif: null, ip: PUBLIQUE });
  assert.equal(n, 1);
  assert.deepEqual(await A.verifierAdresse(new URL('https://boutique.example/'), async () => ['2606:2800:220:1::1']), { motif: null, ip: '2606:2800:220:1::1' });
  assert.equal((await A.verifierAdresse(new URL('https://boutique.example/'), async () => [PUBLIQUE, '10.0.0.5'])).motif, 'adresse interne');
  assert.equal((await A.verifierAdresse(new URL('https://boutique.example/'), async () => [])).motif, 'nom d’hôte introuvable');
  assert.deepEqual(await A.verifierAdresse(new URL(`http://${PUBLIQUE}/x`), async () => { throw new Error('jamais'); }), { motif: null, ip: PUBLIQUE });
  assert.equal((await A.verifierAdresse(new URL('http://127.0.0.1/x'), async () => [])).motif, 'adresse interne');
  assert.equal(await A.motifAdresseResolue(new URL('https://boutique.example/'), async () => ['192.168.1.1']), 'adresse interne');
});

test('lirePublique : la lecture part vers l’IP contrôlée ; un DNS qui change entre deux étapes est recontrôlé', async () => {
  // Rebinding simulé : 1re réponse publique, 2e interne. Avec l'épinglage, l'étape lit l'IP de SA résolution.
  let n = 0;
  const resoudre = async () => (n++ === 0 ? [PUBLIQUE] : ['127.0.0.1']);
  const vues = [];
  const lireEpinglee = async (url, ip) => { vues.push([url.hostname, ip]); return { status: 200, ok: true, headers: { get: () => 'text/html' }, body: null, text: async () => 'page' }; };
  const fetchInterdit = async () => { throw new Error('fetch ne doit pas servir quand lireEpinglee est fourni'); };
  const l = await A.lirePublique(new URL('https://boutique.example/p'), { resoudre, fetch: fetchInterdit, lireEpinglee, entetes: {}, delaiMs: 1000, octetsMax: 1000 });
  assert.equal(new TextDecoder().decode(l.octets), 'page');
  assert.deepEqual(vues, [['boutique.example', PUBLIQUE]]);
  assert.equal(n, 1, 'une seule résolution par étape');

  // Redirection vers le même nom : nouvelle résolution, désormais interne → refus, rien lu.
  n = 0; vues.length = 0;
  let fermes = 0;
  const corps = () => ({ cancel: async () => { fermes++; } });
  const redirige = async (url, ip) => { vues.push([url.pathname, ip]); return { status: 302, ok: false, headers: { get: (h) => (h === 'location' ? '/suite' : null) }, body: corps() }; };
  await assert.rejects(A.lirePublique(new URL('https://boutique.example/p'), { resoudre, fetch: fetchInterdit, lireEpinglee: redirige, entetes: {}, delaiMs: 1000, octetsMax: 1000 }), /adresse refusée \(adresse interne\)/);
  assert.deepEqual(vues, [['/p', PUBLIQUE]]);
  assert.equal(fermes, 1, 'corps d’une redirection fermé, pas laissé ouvert');
  // Réponse en erreur : corps fermé aussi.
  fermes = 0; n = 0;
  const erreur = async () => ({ status: 503, ok: false, headers: { get: () => null }, body: corps() });
  await assert.rejects(A.lirePublique(new URL('https://boutique.example/p'), { resoudre, fetch: fetchInterdit, lireEpinglee: erreur, entetes: {}, delaiMs: 1000, octetsMax: 1000 }), /HTTP 503/);
  assert.equal(fermes, 1);
});

test('lecteur épinglé réel : redirection non suivie, corps complet ; le port du banc local reste refusé par le contrôle de forme', async () => {
  const { port, fermer } = await serveur((req, res) => {
    if (req.url === '/r') { res.writeHead(301, { location: `http://boutique.invalid:${port}/grand` }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html' }); res.end('x'.repeat(5000));
  });
  try {
    // Le port non standard est refusé par motifAdresse : on contourne seulement ce contrôle de forme pour le banc local.
    const verifier = A.verifierAdresse;
    const lire = (url, ip, i) => lireHttpEpinglee(url, '127.0.0.1', i);
    const resoudre = async () => [PUBLIQUE];
    // Appel direct de l'étape de lecture : on vérifie la borne et l'absence de suivi automatique.
    const r = await lire(new URL(`http://boutique.invalid:${port}/r`), PUBLIQUE, init());
    assert.equal(r.status, 301);
    await r.body.cancel();
    const g = await lire(new URL(`http://boutique.invalid:${port}/grand`), PUBLIQUE, init());
    assert.equal((await lireTout(g)).length, 5000);
    assert.equal((await verifier(new URL(`http://boutique.invalid:${port}/`), resoudre)).motif, 'port non standard');
  } finally { await fermer(); }
});

test('production : les deux routes passent le lecteur épinglé', () => {
  const route = fs.readFileSync(path.join(racine, 'src/app/api/scrape/route.ts'), 'utf8');
  const image = fs.readFileSync(path.join(racine, 'src/lib/rehost-image.ts'), 'utf8');
  for (const src of [route, image]) {
    assert.match(src, /import \{ lireHttpEpinglee \} from '(?:@\/lib|\.)\/import\/http-epingle'/);
    assert.match(src, /lireEpinglee: lireHttpEpinglee,/);
    assert.doesNotMatch(src, /^\s*fetch,\s*$/m, 'aucun fetch passé en production');
  }
  assert.match(fs.readFileSync(path.join(racine, 'src/lib/import/adresse.ts'), 'utf8'), /lireEpinglee: LireEpinglee;/, 'lecteur obligatoire dans le type');
  const adresse = fs.readFileSync(path.join(racine, 'src/lib/import/adresse.ts'), 'utf8');
  assert.doesNotMatch(adresse, /Limite connue/);
});
