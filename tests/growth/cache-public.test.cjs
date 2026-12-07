const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs } = require('./charger-ts.cjs');

/* § 7 : cache CDN des lectures publiques (sortie réseau Supabase).
   Contre-audit Conversion du 7/12 : R1 (x-boutique), R2 (Vary), R3 (no-cache), N1 (swr). */

const C = chargerTs('src/lib/cache-public.ts');
const rep = (status = 200) => ({ status, headers: new Headers({ 'Content-Type': 'application/json' }) });
const req = (h = {}) => ({ headers: new Headers(h) });

test('lecture publique réussie : CDN quelques minutes, navigateur toujours revalidé', () => {
  const r = C.cachePublic(rep(), C.CDN_CATALOGUE);
  assert.equal(r.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate');
  assert.equal(r.headers.get('Vercel-CDN-Cache-Control'), 'max-age=300, stale-while-revalidate=60');
  const f = C.cachePublic(rep(), C.CDN_FICHE);
  assert.equal(f.headers.get('Vercel-CDN-Cache-Control'), 'max-age=120, stale-while-revalidate=60');
  assert.doesNotMatch(r.headers.get('Cache-Control'), /no-cache|no-store/);
});

test('R2 : chaque réponse publique varie sur Authorization et X-Boutique', () => {
  const r = C.cachePublic(rep());
  assert.equal(r.headers.get('Vary'), 'Authorization, X-Boutique');
  // Un Vary déjà posé (ex. Accept-Encoding) est complété, pas écrasé.
  const v = rep(); v.headers.set('Vary', 'Accept-Encoding');
  assert.equal(C.cachePublic(v).headers.get('Vary'), 'Accept-Encoding, Authorization, X-Boutique');
});

test('une erreur ou un 404 ne part jamais en cache', () => {
  for (const s of [401, 404, 500]) {
    const r = C.cacheSelon(req(), rep(s), false);
    assert.equal(r.headers.get('Cache-Control'), null, String(s));
    assert.equal(r.headers.get('Vercel-CDN-Cache-Control'), null, String(s));
  }
});

test('back-office : private, no-store, aucune consigne CDN', () => {
  const r = C.cacheSelon(req({ authorization: 'Bearer x' }), rep(), true);
  assert.equal(r.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(r.headers.get('Vercel-CDN-Cache-Control'), null);
  const p = C.cacheSelon(req(), rep(), false);
  assert.equal(p.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate');
  assert.equal(p.headers.get('Vercel-CDN-Cache-Control'), C.CDN_CATALOGUE);
});

test('R1 : une requête qui nomme sa boutique par en-tête n\'est jamais partagée', () => {
  for (const b of ['zz', 'swedish-cravings', '']) {
    const r = C.cacheSelon(req({ 'x-boutique': b }), rep(), false, C.CDN_CATALOGUE);
    assert.equal(r.headers.get('Cache-Control'), 'private, no-store', `x-boutique=${b}`);
    assert.equal(r.headers.get('Vercel-CDN-Cache-Control'), null, `x-boutique=${b}`);
  }
});

test('un jeton présent mais non admin (route publique) ne part pas non plus au CDN', () => {
  const r = C.cacheSelon(req({ authorization: 'Bearer invalide' }), rep(), false, C.CDN_FICHE);
  assert.equal(r.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(r.headers.get('Vercel-CDN-Cache-Control'), null);
});

test('les quatre lectures publiques passent par cacheSelon(req, …), avec le drapeau admin de la route', () => {
  const racine = path.join(__dirname, '..', '..');
  const lire = (f) => fs.readFileSync(path.join(racine, f), 'utf8');
  const routes = {
    'src/app/api/products/route.ts': /cacheSelon\(req, NextResponse\.json\(\{ products: produits \}\), isAdmin, CDN_CATALOGUE\)/,
    'src/app/api/products/[id]/route.ts': /cacheSelon\(req, NextResponse\.json\(\{ product: data \}\), isAdmin, CDN_FICHE\)/,
    'src/app/api/categories/route.ts': /cacheSelon\(req, NextResponse\.json\(\{ categories: data \}\), admin, CDN_FICHE\)/,
    'src/app/api/cms/route.ts': /cacheSelon\(req, NextResponse\.json\(\{ cms: existing\.filter[^\n]*\), admin, CDN_FICHE\)/,
  };
  for (const [f, re] of Object.entries(routes)) assert.match(lire(f), re, f);
  // Aucun appel à l'ancienne signature (sans la requête).
  for (const f of Object.keys(routes)) assert.doesNotMatch(lire(f), /cacheSelon\(NextResponse/, f);
  // Fiche : les deux sorties réussies (produit simple et box) sont couvertes.
  assert.equal((lire('src/app/api/products/[id]/route.ts').match(/cacheSelon\(/g) || []).length, 2);
  // Aucune écriture ne pose de cache public.
  for (const f of Object.keys(routes)) {
    const src = lire(f);
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const i = src.indexOf(`export async function ${m}`);
      if (i < 0) continue;
      const fin = src.indexOf('export async function', i + 10);
      assert.doesNotMatch(src.slice(i, fin < 0 ? undefined : fin), /cachePublic|cacheSelon/, `${f} ${m}`);
    }
  }
});
