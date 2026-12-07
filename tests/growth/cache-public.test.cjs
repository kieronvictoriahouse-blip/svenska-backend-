const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs } = require('./charger-ts.cjs');

/* § 7 : cache CDN des lectures publiques (sortie réseau Supabase). */

const C = chargerTs('src/lib/cache-public.ts');
const rep = (status = 200) => ({ status, headers: new Headers({ 'Content-Type': 'application/json' }) });

test('lecture publique réussie : CDN quelques minutes, navigateur toujours revalidé', () => {
  const r = C.cachePublic(rep(), C.CDN_CATALOGUE);
  assert.equal(r.headers.get('Cache-Control'), 'public, no-cache');
  assert.equal(r.headers.get('Vercel-CDN-Cache-Control'), 'max-age=300, stale-while-revalidate=600');
  const f = C.cachePublic(rep(), C.CDN_FICHE);
  assert.equal(f.headers.get('Vercel-CDN-Cache-Control'), 'max-age=120, stale-while-revalidate=600');
});

test('une erreur ou un 404 ne part jamais en cache', () => {
  for (const s of [401, 404, 500]) {
    const r = C.cachePublic(rep(s));
    assert.equal(r.headers.get('Cache-Control'), null, String(s));
    assert.equal(r.headers.get('Vercel-CDN-Cache-Control'), null, String(s));
  }
});

test('back-office : private, no-store, aucune consigne CDN', () => {
  const r = C.cacheSelon(rep(), true);
  assert.equal(r.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(r.headers.get('Vercel-CDN-Cache-Control'), null);
  const p = C.cacheSelon(rep(), false);
  assert.equal(p.headers.get('Cache-Control'), 'public, no-cache');
});

test('les quatre lectures publiques passent par cacheSelon, avec le drapeau admin de la route', () => {
  const racine = path.join(__dirname, '..', '..');
  const lire = (f) => fs.readFileSync(path.join(racine, f), 'utf8');
  const routes = {
    'src/app/api/products/route.ts': /cacheSelon\(NextResponse\.json\(\{ products: produits \}\), isAdmin, CDN_CATALOGUE\)/,
    'src/app/api/products/[id]/route.ts': /cacheSelon\(NextResponse\.json\(\{ product: data \}\), isAdmin, CDN_FICHE\)/,
    'src/app/api/categories/route.ts': /cacheSelon\(NextResponse\.json\(\{ categories: data \}\), admin, CDN_FICHE\)/,
    'src/app/api/cms/route.ts': /cacheSelon\(NextResponse\.json\(\{ cms: existing\.filter[^\n]*\), admin, CDN_FICHE\)/,
  };
  for (const [f, re] of Object.entries(routes)) assert.match(lire(f), re, f);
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
