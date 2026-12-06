const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { createHash, createHmac, randomBytes } = require('node:crypto');
const { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } = require('node:fs');
const http = require('node:http');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const root = resolve(__dirname, '../..');
const loopback = '127.0.0.1';
const next = join(root, 'node_modules', 'next', 'dist', 'bin', 'next');
const productId = 'e1010000-0000-4000-8000-000000000001';
const orderId = 'e2010000-0000-4000-8000-000000000042';
const cartId = 'e4010000-0000-4000-8000-000000000043';
const hostKeys = new Set(['PATH', 'PATHEXT', 'WINDIR', 'SYSTEMROOT', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'USERPROFILE', 'HOME']);
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => hostKeys.has(key.toUpperCase())));

function diagnostics() {
  const versions = new Map();
  for (const command of ['postgres', 'initdb', 'pg_ctl', 'psql', 'postgrest']) {
    const probe = spawnSync(command, ['--version'], { env: baseEnv, encoding: 'utf8', windowsHide: true, timeout: 5000 });
    const version = probe.status === 0 && probe.stdout.trim().split('\n')[0];
    versions.set(command, version || '');
    console.log(command + '  ' + (version || 'binaire indisponible sur PATH'));
  }
  console.log('Next  ' + (existsSync(next) ? 'dépendances locales disponibles' : 'dépendances locales absentes'));
  const major = Number(/\)\s+(\d+)/.exec(versions.get('postgres'))?.[1]);
  return [...versions.values()].every(Boolean) && major >= 17 && existsSync(next);
}

function run(cmd, args, { env = baseEnv, input, quiet = false } = {}) {
  const result = spawnSync(cmd, args, {
    cwd: root, env, input, encoding: 'utf8', windowsHide: true, timeout: 120000,
    stdio: [input ? 'pipe' : 'ignore', quiet ? 'ignore' : 'inherit', 'inherit'],
  });
  if (result.status !== 0) throw result.error || new Error(cmd + ' a quitté avec le code ' + result.status);
}

async function listen(server) {
  await new Promise((ok, reject) => {
    server.once('error', reject);
    server.listen(0, loopback, ok);
  });
  return server.address().port;
}

async function availablePort() {
  const probe = http.createServer();
  const port = await listen(probe);
  await new Promise(ok => probe.close(ok));
  return port;
}

function jwt(secret, role) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const claims = Buffer.from(JSON.stringify({ role, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url');
  const data = header + '.' + claims;
  return data + '.' + createHmac('sha256', secret).update(data).digest('base64url');
}

function localFetch(address, options) {
  return fetch(address, { ...options, redirect: 'manual' });
}

async function ready(address, child, startupTimeout = 90000, requestTimeout = 5000) {
  const until = Date.now() + startupTimeout;
  while (Date.now() < until) {
    if (child.exitCode != null || child.signalCode) throw new Error('Un service local a quitté pendant le démarrage.');
    try {
      const response = await localFetch(address, { signal: AbortSignal.timeout(requestTimeout) });
      await response.body?.cancel();
      if (response.status < 500) return;
    } catch (error) {}
    await delay(350);
  }
  throw new Error('Délai de démarrage dépassé pour ' + address);
}

async function start(serve, exerciceStripeHttps) {
  const dir = mkdtempSync(join(tmpdir(), 'sc-recette-http-'));
  const pg = join(dir, 'postgres');
  const app = join(dir, 'next');
  const children = [];
  let proxy;
  let checkout;
  let databaseStarted = false;
  let stopping = false;
  console.log('Dossier local de recette  ' + dir);
  exerciceStripeHttps?.retenirDossier(dir);

  function stop() {
    if (stopping) return;
    stopping = true;
    if (proxy) { proxy.close(); proxy.closeAllConnections(); }
    for (const child of children.reverse()) {
      if (!child.pid || child.exitCode != null || child.signalCode) continue;
      if (process.platform === 'win32') {
        spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { env: baseEnv, stdio: 'ignore', windowsHide: true });
      } else {
        try { process.kill(-child.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
      }
    }
    if (databaseStarted) run('pg_ctl', ['-D', pg, '-m', 'fast', '-w', 'stop'], { quiet: true });
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
    try { stop(); } catch (error) { console.error(error.message); process.exitCode = 1; }
  });
  function launch(program, args, cwd, env) {
    const child = spawn(program, args, {
      cwd, env, stdio: 'inherit', windowsHide: true, detached: process.platform !== 'win32',
    });
    child.on('error', error => console.error(error.message));
    children.push(child);
    return child;
  }

  try {
    mkdirSync(app);
    for (const name of ['src', 'public', 'next.config.js', 'tsconfig.json', 'next-env.d.ts', 'package.json', 'package-lock.json',
      'sentry.client.config.ts', 'sentry.edge.config.ts', 'sentry.server.config.ts']) {
      const file = join(root, name);
      if (existsSync(file)) cpSync(file, join(app, name), {
        recursive: true,
        filter: source => !/(^|[\\/])\.env(?:[._]|$)/i.test(source),
      });
    }
    symlinkSync(join(root, 'node_modules'), join(app, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
    const pgPort = await availablePort();
    const restPort = await availablePort();
    const appPort = await availablePort();
    const pgPassword = randomBytes(32).toString('hex');
    const authenticatorPassword = randomBytes(32).toString('hex');
    const jwtSecret = randomBytes(32).toString('hex');
    const viewSecret = randomBytes(32).toString('hex');
    const audienceSecret = randomBytes(32).toString('hex');
    const passwordFile = join(dir, 'postgres-password');
    writeFileSync(passwordFile, pgPassword + '\n', { mode: 0o600 });
    run('initdb', ['-D', pg, '-U', 'postgres', '--pwfile=' + passwordFile,
      '--auth=scram-sha-256', '--encoding=UTF8', '--no-locale'], { quiet: true });
    writeFileSync(passwordFile, '');
    appendFileSync(join(pg, 'postgresql.conf'), "\nlisten_addresses = '127.0.0.1'\nport = " + pgPort + "\nunix_socket_directories = ''\n");
    run('pg_ctl', ['-D', pg, '-l', join(dir, 'postgres.log'), '-w', 'start'], { quiet: true });
    databaseStarted = true;
    const sql = ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-h', loopback, '-p', String(pgPort), '-U', 'postgres', '-d', 'postgres'];
    const sqlEnv = { ...baseEnv, PGPASSWORD: pgPassword, PGCLIENTENCODING: 'UTF8' };
    const psql = statement => {
      const input = statement.trimEnd().endsWith(';') ? statement : statement + ';';
      const result = spawnSync('psql', [...sql, '-A', '-t'], {
        input: input + '\n', env: sqlEnv, encoding: 'utf8', windowsHide: true, timeout: 25000,
      });
      if (result.status !== 0) throw result.error || new Error(result.stderr.trim() || 'Échec de la requête PostgreSQL');
      return result.stdout.trim();
    };
    const delta = readdirSync(join(root, 'supabase', 'migrations')).sort().filter(file => {
      const number = Number(/^(\d+)_/.exec(file)?.[1]);
      return file.endsWith('.sql') && number > 54 && file !== '20260503_customer_profiles.sql';
    });
    assert.ok(delta.length >= 16, 'Delta de migrations manquant');
    const files = [join(__dirname, 'supabase-fixture.sql'), join(root, 'install', 'schema.sql')];
    run('psql', [...sql, ...files.flatMap(file => ['-f', file]),
      '-c', 'SET search_path = public, extensions; SET check_function_bodies = true; SET row_security = on;',
      '-f', join(root, 'install', 'seed.sql'),
      ...delta.flatMap(file => ['-f', join(root, 'supabase', 'migrations', file)]),
      '-f', join(__dirname, 'integrated-fixture.sql')], { env: sqlEnv });
    run('psql', sql, { env: sqlEnv, input: "CREATE ROLE recette_authenticator LOGIN NOINHERIT PASSWORD '" + authenticatorPassword +
      "'; GRANT anon, authenticated, service_role TO recette_authenticator;\n" });
    console.log(delta.length + ' migrations rejouées sur le cluster éphémère');

    const rest = launch('postgrest', [], dir, {
      ...baseEnv, PGRST_SERVER_HOST: loopback, PGRST_SERVER_PORT: String(restPort), PGRST_DB_SCHEMAS: 'public',
      PGRST_DB_URI: 'postgresql://recette_authenticator:' + authenticatorPassword + '@' + loopback + ':' + pgPort + '/postgres',
      PGRST_DB_ANON_ROLE: 'anon', PGRST_JWT_SECRET: jwtSecret,
    });
    await ready('http://' + loopback + ':' + restPort + '/', rest);
    proxy = http.createServer((request, response) => {
      const target = request.url || '';
      if (!target.startsWith('/rest/v1/')) { response.writeHead(404).end(); return; }
      const upstream = http.request({
        host: loopback, port: restPort, path: target.slice('/rest/v1'.length),
        method: request.method, headers: { ...request.headers, host: loopback + ':' + restPort },
      }, data => { response.writeHead(data.statusCode, data.headers); data.pipe(response); });
      upstream.on('error', () => response.writeHead(502).end());
      request.pipe(upstream);
    });
    const proxyPort = await listen(proxy);
    const restBase = 'http://' + loopback + ':' + proxyPort;
    const base = 'http://' + loopback + ':' + appPort;
    const checkoutEnv = {};
    if (exerciceStripeHttps) {
      const fixture = await exerciceStripeHttps.preparer({ appOrigin: base, psql, productId });
      assert.match(fixture.apiKey, /^(?:rkcs|rk|sk)_test_[A-Za-z0-9_]+$/);
      assert.match(fixture.webhookSecret, /^whsec_[A-Za-z0-9_]+$/);
      checkoutEnv.STRIPE_SECRET_KEY_TEST = fixture.apiKey;
      checkoutEnv.STRIPE_WEBHOOK_SECRET_TEST = fixture.webhookSecret;
    } else if (process.env.SC_RECETTE_STRIPE_LOOPBACK === '1') {
      checkout = await require('./integrated-checkout.cjs').prepare({ appOrigin: base, frontOrigin: restBase, psql });
      for (const name of ['CONVERSION_RECIPE_STRIPE_API_URL', 'CONVERSION_RECIPE_EMAIL_URL']) {
        const url = new URL(checkout.env[name]);
        assert.ok(url.protocol === 'http:' && url.hostname === loopback && url.port && !url.username && !url.password,
          'Adresse du prestataire de recette non locale : ' + name);
        checkoutEnv[name] = url.toString().replace(/\/$/, '');
      }
      assert.match(checkout.env.STRIPE_SECRET_KEY_TEST, /^sk_test_/);
      assert.match(checkout.env.STRIPE_WEBHOOK_SECRET_TEST, /^whsec_/);
      for (const name of ['STRIPE_SECRET_KEY_TEST', 'STRIPE_WEBHOOK_SECRET_TEST', 'CONVERSION_CHECKOUT_ATTEMPTS',
        'CONVERSION_PAYMENT_WORKER', 'CONVERSION_OFFRES_RECETTE', 'CONVERSION_CATALOGUE_OFFRES',
        'CONVERSION_PILOTE_OFFRES', 'CONVERSION_AFFECTATION_CLE',
        'CONVERSION_GROWTH_READ_TOKEN']) checkoutEnv[name] = checkout.env[name];
    }
    const anon = jwt(jwtSecret, 'anon');
    const service = jwt(jwtSecret, 'service_role');
    const securityHook = join(__dirname, 'loopback-only.cjs').replace(/\\/g, '/');
    const argumentsBackend = exerciceStripeHttps?.handlerDirect
      ? [join(__dirname, 'stripe-https-handler-process.cjs'), String(appPort)]
      : [next, 'dev', '--hostname', loopback, '--port', String(appPort)];
    const backend = launch(process.execPath, argumentsBackend, app, {
      ...baseEnv,
      ...checkoutEnv,
      NODE_OPTIONS: '--require "' + securityHook + '"',
      NEXT_TELEMETRY_DISABLED: '1',
      NEXT_PUBLIC_SUPABASE_URL: restBase,
      NEXT_PUBLIC_SUPABASE_ANON_KEY: anon,
      SUPABASE_SERVICE_ROLE_KEY: service,
      CONVERSION_ORDER_VIEW_SECRET: viewSecret,
      CONVERSION_DURABLE_RECEIPT: 'true',
      CONVERSION_RECEIPT_MEASUREMENT: 'true',
      CONVERSION_AUDIENCE_PURCHASE_SECRET: audienceSecret,
      CONVERSION_RECIPE_MODE: '1',
      CONVERSION_CART_REGISTRATION_MODE: 'test',
      CONVERSION_CART_RECOVERY_MODE: 'test',
      CONVERSION_CART_ALLOWED_ORIGIN: restBase,
      NEXT_PUBLIC_BACKEND_URL: base,
      NEXT_PUBLIC_FRONT_URL: restBase,
      SMTP_FROM: 'recette@example.invalid',
    });
    const api = base + '/api';
    await ready(api + '/public-config', backend, 240000, 120000);
    if (exerciceStripeHttps) {
      await exerciceStripeHttps.verifier({ api, psql });
      return;
    }
    const endpoint = restBase + '/rest/v1/conversion_checkout_attempts?select=id';
    const headers = token => ({ Authorization: 'Bearer ' + token, apikey: token });
    const blocked = await localFetch(endpoint, { headers: headers(anon), signal: AbortSignal.timeout(30000) });
    assert.ok([401, 403, 404].includes(blocked.status), 'Les tentatives doivent être privées');
    const internal = await localFetch(endpoint, { headers: headers(service), signal: AbortSignal.timeout(30000) });
    assert.equal(internal.status, 200);
    assert.equal((await internal.json()).length, 1);

    const post = async (path, body, extraHeaders) => {
      const result = await localFetch(api + path, {
        method: 'POST', headers: { Origin: restBase, 'Content-Type': 'application/json', ...extraHeaders },
        signal: AbortSignal.timeout(45000), body: JSON.stringify(body),
      });
      if (path === '/checkout') assert.equal(result.headers.get('Access-Control-Allow-Origin'), '*');
      return result;
    };
    const options = (path, method, headers = 'content-type') => localFetch(path, {
      method: 'OPTIONS',
      headers: { Origin: restBase, 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': headers },
      signal: AbortSignal.timeout(45000),
    });
    for (const [part, origin] of [
      ['checkout', '*'], ['panier/devis', '*'], ['panier/enregistrement', restBase],
      ['panier/reprise', restBase], ['panier/recommandations', '*'], ['panier/recommandations/pilote', '*'],
    ]) {
      const rule = await options(api + '/' + part, 'POST');
      assert.equal(rule.status, 204, 'Précontrôle ' + part);
      assert.equal(rule.headers.get('Access-Control-Allow-Origin'), origin, part);
    }
    const cart = { items: [{ id: productId, quantity: 1 }], delivery_mode: 'pickup', country: 'FR' };
    const quoteResponse = await post('/panier/devis', cart);
    assert.equal(quoteResponse.status, 200);
    assert.equal(quoteResponse.headers.get('Access-Control-Allow-Origin'), '*');
    const quote = await quoteResponse.json();
    assert.equal(quote.selected?.totalMinor, 1220);

    const refused = await post('/panier/enregistrement', { cartId }, { Origin: 'https://autre.example.invalid' });
    assert.equal(refused.status, 403);
    assert.equal(refused.headers.get('Access-Control-Allow-Origin'), null);
    for (let index = 0; index < 2; index++) {
      const registered = await post('/panier/enregistrement', { cartId });
      assert.equal(registered.status, 204);
      assert.equal(registered.headers.get('Access-Control-Allow-Origin'), restBase);
    }
    const created = await post('/panier/reprise', {
      action: 'create', requested: true, cartId, ...cart, promo_code: 'RECETTE-NON-REPRIS',
    });
    assert.equal(created.status, 201);
    assert.equal(created.headers.get('Access-Control-Allow-Origin'), restBase);
    const { token } = await created.json();
    assert.match(token, /^[a-zA-Z0-9_-]{43}$/);
    const resumed = await post('/panier/reprise', { action: 'open', token });
    assert.equal(resumed.status, 200);
    assert.equal(resumed.headers.get('Access-Control-Allow-Origin'), restBase);
    const recovered = { ...cart, items: [{ id: productId, quantity: 1, variant: null }] };
    assert.deepEqual(await resumed.json(), { cartId, ...recovered });
    const stored = JSON.parse(psql("SELECT json_build_object('cohortes',"
      + " (SELECT count(*) FROM public.conversion_cart_registry WHERE cart_id = '" + cartId + "' AND boutique_id='sc' AND is_test),"
      + " 'reprises', (SELECT json_agg(json_build_object('empreinte', token_hash, 'panier', cart_payload))"
      + " FROM public.conversion_cart_recoveries WHERE cart_id = '" + cartId + "' AND boutique_id='sc' AND is_test));"));
    const hash = createHash('sha256').update('swedish-cravings:reprise-panier:v1\0').update(token).digest('hex');
    assert.deepEqual(stored, { cohortes: 1, reprises: [{ empreinte: hash, panier: recovered }] });

    const order = api + '/orders/' + orderId + '/public';
    const preflight = await options(order, 'GET', 'authorization,x-sd-purchase-purposes');
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*');
    assert.match(preflight.headers.get('Access-Control-Allow-Headers') || '', /x-sd-purchase-purposes/i);
    assert.equal((await localFetch(order, { signal: AbortSignal.timeout(45000) })).status, 404);
    const exp = Math.floor(Date.now() / 1000) + 60;
    const signed = (scope, prefix = '') => prefix + exp + '.' + createHmac('sha256', viewSecret)
      .update(JSON.stringify([scope, orderId, exp])).digest('base64url');
    const read = async token => {
      const result = await localFetch(order, {
        headers: { Authorization: 'Bearer ' + token, 'X-SD-Purchase-Purposes': 'audience' },
        signal: AbortSignal.timeout(30000),
      });
      assert.equal(result.status, 200);
      assert.equal(result.headers.get('Access-Control-Allow-Origin'), '*');
      return (await result.json()).order;
    };
    assert.match((await read(signed('order-view-v1'))).purchase_measurement.audience, /^sd_a_[\da-f]{32}$/);
    const receipt = await read(signed('order-receipt-v1', 'r.'));
    assert.equal(receipt.purchase_measurement, undefined);
    assert.equal(receipt.reorder_lines[0].product_id, productId);
    if (checkout) await checkout.verify({ api, post, quote, cartId, productId });
    console.log('Recette HTTP passée  ' + base);
    if (serve && !stopping) {
      console.log('Next  ' + base + '  |  PostgREST  ' + restBase + '/rest/v1/');
      console.log('Ctrl+C pour arrêter les services de recette.');
      await new Promise(done => {
        for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, done);
        for (const child of children) child.once('exit', () => {
          if (!stopping) process.exitCode = 1;
          done();
        });
      });
    }
  } finally {
    try {
      stop();
    } finally {
      if (checkout) await checkout.close();
    }
    console.log('Services arrêtés. Journaux locaux  ' + dir);
  }
}

async function main() {
  const mode = process.argv[2] || 'check';
  if (!['check', 'smoke', 'serve'].includes(mode)) throw new Error('Usage : node tests/recette/integrated.cjs [check|smoke|serve]');
  if (!diagnostics()) throw new Error('Recette HTTP indisponible. PostgreSQL 17+, PostgREST et les dépendances Next doivent être présents.');
  if (mode !== 'check') await start(mode === 'serve');
}

if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { diagnostics, start };
