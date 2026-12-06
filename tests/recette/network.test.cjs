const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { test } = require('node:test');

test('la recette refuse un transport HTTP éloigné avant résolution réseau', async () => {
  assert.equal(process.env.NEXT_PUBLIC_SUPABASE_URL, 'http://127.0.0.1:1');
  const simulatedProviders = ['paiement', 'courriel', 'transport', 'comptabilite'];

  for (const provider of simulatedProviders) {
    await assert.rejects(fetch('https://' + provider + '.recette.invalid/'), error =>
      error.cause?.code === 'ERR_SC_RECETTE_NETWORK',
    );
  }
});

test('la recette autorise sa fixture HTTP sans transmettre les identifiants de services', async t => {
  const server = createServer((req, res) => res.end('fixture'));
  server.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  await once(server, 'listening');

  const response = await fetch('http://127.0.0.1:' + server.address().port);
  assert.equal(await response.text(), 'fixture');
  assert.equal(process.env.NEXT_PUBLIC_SUPABASE_URL, 'http://127.0.0.1:1');
  for (const name of ['STRIPE_SECRET_KEY', 'STRIPE_SECRET_KEY_TEST', 'RESEND_API_KEY', 'SENTRY_AUTH_TOKEN']) {
    assert.equal(process.env[name], undefined, name);
  }
});
