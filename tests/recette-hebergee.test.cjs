const assert = require('node:assert/strict');
const fs = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const ts = require('typescript');

function charger(nom, imports = {}) {
  const fichier = join(__dirname, '../src/lib/conversion', nom + '.ts');
  const { outputText } = ts.transpileModule(fs.readFileSync(fichier, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const module = { exports: {} };
  new Function('module', 'exports', 'require', outputText)(
    module, module.exports, id => Object.hasOwn(imports, id) ? imports[id] : require(id),
  );
  return module.exports;
}

const environnement = charger('environnement-recette');
const { recetteHebergeeAutorisee, routeRecetteHebergeeAutorisee } = environnement;
const { preuveCourrielRecette } = charger('prestataires-recette', { './environnement-recette': environnement });

const preview = {
  VERCEL_ENV: 'preview', VERCEL_PROJECT_ID: 'prj_recette',
  CONVERSION_RECIPE_MODE: '1', CONVERSION_RECIPE_VERCEL_PROJECT_ID: 'prj_recette',
  CONVERSION_RECIPE_SUPABASE_REF: 'aaaaaaaaaaaaaaaaaaaa',
  NEXT_PUBLIC_SUPABASE_URL: 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co',
  NEXT_PUBLIC_FRONT_URL: 'https://front-recette.example.invalid',
  CONVERSION_CART_ALLOWED_ORIGIN: 'https://front-recette.example.invalid',
  STRIPE_SECRET_KEY_TEST: 'sk_test_fictif', STRIPE_WEBHOOK_SECRET_TEST: 'whsec_fictif',
};

test('recette hébergée : le projet, la base et Stripe sont liés au périmètre de test', () => {
  assert.equal(recetteHebergeeAutorisee(preview), true);
  for (const modifications of [
    { VERCEL_ENV: 'production' }, { VERCEL_PROJECT_ID: 'prj_autre' },
    { CONVERSION_RECIPE_SUPABASE_REF: 'fdagtzhodyxulhqbkkoz', NEXT_PUBLIC_SUPABASE_URL: 'https://fdagtzhodyxulhqbkkoz.supabase.co' },
    { NEXT_PUBLIC_SUPABASE_URL: 'https://aaaaaaaaaaaaaaaaaaaa.supabase.co.example.invalid' },
    { CONVERSION_RECIPE_MODE: undefined }, { STRIPE_SECRET_KEY_TEST: 'sk_live_fictif' },
    { STRIPE_WEBHOOK_SECRET: 'whsec_live_fictif' }, { LOGSPHER_API_KEY: 'fictif' },
    { RESEND_API_KEY: 'fictif' }, { CONVERSION_COMMERCIAL_RECOVERY_ENABLED: '1' },
    { NEXT_PUBLIC_FRONT_URL: 'https://www.swedishcravings.fr', CONVERSION_CART_ALLOWED_ORIGIN: 'https://www.swedishcravings.fr' },
    { CONVERSION_CART_ALLOWED_ORIGIN: 'https://autre.example.invalid' },
    { VERCEL_URL: 'front-recette.example.invalid' }, { CONVERSION_RECIPE_EMAIL_URL: 'http://127.0.0.1:3031' },
  ]) assert.equal(recetteHebergeeAutorisee({ ...preview, ...modifications }), false);
});

test('recette hébergée : seuls les crons et callbacks nécessaires sont disponibles', () => {
  for (const route of ['/api/cron/conversion', '/api/cron/sync', '/api/webhook/stripe', '/api/checkout']) {
    assert.equal(routeRecetteHebergeeAutorisee(route), true);
  }
  for (const route of ['/api/cron', '/api/cron/newsletter', '/api/webhook/resend', '/api/odoo/envoyer']) {
    assert.equal(routeRecetteHebergeeAutorisee(route), false);
  }
});

test('courriels hébergés : preuve stable, données synthétiques et empreinte de la pièce jointe', () => {
  const donnees = {
    to: 'client@example.invalid',
    from: 'recette@example.invalid',
    subject: 'Facture de recette',
    html: '<p>Document de test</p>',
    attachments: [{ filename: 'facture-recette.pdf', content: Buffer.from('PDF de test') }],
  };
  const id = 'conversion:commande-test:envoi_facture';
  const preuve = preuveCourrielRecette(id, donnees);
  assert.deepEqual(preuveCourrielRecette(id, donnees), preuve);
  assert.equal(preuve.attachment_count, 1);
  assert.match(preuve.payload_sha256, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(preuve), /client@example|Document de test|PDF de test/);
  assert.throws(() => preuveCourrielRecette(id, { ...donnees, to: 'client@example.com' }), /invalides/);
});
