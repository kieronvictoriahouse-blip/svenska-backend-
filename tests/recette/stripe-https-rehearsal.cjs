const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { createHash, randomUUID } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { basename, dirname, join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const Stripe = require('stripe');
const { start, diagnostics } = require('./integrated.cjs');
const { route, startStripeHttpsGateway } = require('./stripe-https-gateway.cjs');

const ex = promisify(execFile);
const amountMinor = 1220;
const fingerprint = id => createHash('sha256').update(id).digest('hex').slice(0, 16);

async function waitFor(fn, timeout, message) {
  const end = Date.now() + timeout;
  do {
    const value = await fn();
    if (value) return value;
    await delay(400);
  } while (Date.now() < end);
  throw new Error(message);
}

async function originTunnel(child) {
  return new Promise((resolveOrigin, reject) => {
    const finish = (error, value) => {
      clearTimeout(timer);
      if (error) reject(error);
      else resolveOrigin(value);
    };
    const timer = setTimeout(() => finish(new Error('Délai de création du Quick Tunnel')), 40_000);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => {
      output = (output + chunk.toString()).slice(-8192);
      const url = /(https:\/\/[a-z0-9-]+\.trycloudflare\.com)/i.exec(output)?.[1];
      if (url) finish(null, url);
    });
    child.once('error', () => finish(new Error('Impossible de lancer cloudflared')));
    child.once('exit', () => finish(new Error('Quick Tunnel arrêté')));
  });
}

async function cliStripe(cliPath, args, apiKey, temp) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^STRIPE_/i.test(key)));
  env.STRIPE_API_KEY = apiKey;
  env.STRIPE_NO_AUTO_UPDATE = '1';
  try {
    await ex(cliPath, ['--config', join(temp, 'profil-stripe-vide.toml'), '--project-name', 'sc-recette-directe', ...args], {
      env, encoding: 'utf8', windowsHide: true, timeout: 45_000, maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    const output = String(error.stderr || '') + String(error.stdout || '');
    throw new Error('Stripe CLI ' + args[0] + ' a échoué (' +
      (error.killed ? 'délai' : /permission|not authorized|restricted/i.test(output) ? 'permission' : 'commande refusée') + ')');
  }
}

async function stripeOp(operation, description) {
  try {
    return await operation();
  } catch (error) {
    throw new Error(description + ' refusée (HTTP ' + (error.statusCode || 'indisponible') + ')');
  }
}

function scriptPaiement(session) {
  // Étapes de la fixture checkout.session.completed du CLI Stripe.
  const path = '/v1/payment_pages/' + session;
  return { _meta: { template_version: 0 }, fixtures: [
    { name: 'payment_page', path, method: 'get' },
    { name: 'payment_method', path: '/v1/payment_methods', method: 'post', params: {
      type: 'card', card: { token: 'tok_visa' },
      billing_details: { email: 'acheteur-recette@example.invalid', name: 'Client fictif de recette' },
    } },
    { name: 'payment_page_confirm', path: path + '/confirm', method: 'post', params: {
      payment_method: '${payment_method:id}', expected_amount: amountMinor,
    } },
  ] };
}

async function suppDossierTemporaire(path, prefix) {
  if (!path) return;
  const target = await fs.realpath(path);
  const temp = await fs.realpath(tmpdir());
  if (dirname(target).toLowerCase() !== temp.toLowerCase() || !basename(target).startsWith(prefix)) {
    throw new Error('Refus de supprimer un dossier hors du périmètre de recette');
  }
  await fs.rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

async function main() {
  if (process.env.SC_STRIPE_HTTPS_APPROUVE !== '1') throw new Error('Exercice Stripe HTTPS explicite requis');
  if (!diagnostics()) throw new Error('La recette native PostgreSQL, PostgREST et Next est requise');
  const executable = resolve(process.env.SC_CLOUDFLARED_EXE || '');
  const cliPath = resolve(process.env.SC_STRIPE_CLI_EXE || '');
  const keyFile = resolve(process.env.SC_STRIPE_KEY_FILE || '');
  const apiKey = (await fs.readFile(keyFile, 'utf8')).trim();
  if (!/^(?:rkcs|rk|sk)_test_[A-Za-z0-9_]+$/.test(apiKey)) throw new Error('Clé Stripe sandbox attendue');
  const stripe = new Stripe(apiKey, { timeout: 20_000, maxNetworkRetries: 0 });
  const dir = await fs.mkdtemp(join(tmpdir(), 'sc-stripe-exercice-'));
  const orderId = randomUUID();
  const attemptId = randomUUID();
  const freshCartId = randomUUID();
  const observations = [];
  let gateway;
  let tunnel;
  let endpoint;
  let checkout;
  let publicOrigin;
  let dossierNatif;
  let semerPaiement;
  const handlerDirect = process.env.SC_STRIPE_HTTPS_HANDLER_DIRECT === '1';

  try {
    gateway = await startStripeHttpsGateway({ orderId, attemptId, amountMinor, observe: item => observations.push(item) });
    tunnel = spawn(executable, ['tunnel', '--url', gateway.origin, '--protocol', 'http2', '--no-autoupdate'],
      { cwd: dir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    publicOrigin = await originTunnel(tunnel);
    const publicPath = publicOrigin + route;
    await waitFor(async () => {
      try {
        const response = await fetch(publicPath, { redirect: 'error', signal: AbortSignal.timeout(3000) });
        await response.body?.cancel();
        return response.status === 405;
      } catch {
        return false;
      }
    }, 40_000, 'URL HTTPS du Quick Tunnel inaccessible');
    const outside = await fetch(publicOrigin + '/api/admin', { redirect: 'error', signal: AbortSignal.timeout(6000) });
    assert.equal(outside.status, 404);
    await outside.body?.cancel();
    endpoint = await stripeOp(() => stripe.webhookEndpoints.create({
      url: publicPath, enabled_events: ['checkout.session.completed'],
      description: 'Swedish Cravings recette HTTPS temporaire',
    }), 'Création du webhook sandbox');
    assert.equal(endpoint.livemode, false);
    assert.equal(endpoint.url, publicPath);
    assert.match(endpoint.secret, /^whsec_[A-Za-z0-9_]+$/);
    console.log('Endpoint HTTPS Stripe test enregistré, empreinte ' + fingerprint(endpoint.id));

    checkout = await stripeOp(() => stripe.checkout.sessions.create({
      mode: 'payment', payment_method_types: ['card'],
      success_url: 'https://example.invalid/recette-succes', cancel_url: 'https://example.invalid/recette-annulation',
      line_items: [{ quantity: 1, price_data: {
        currency: 'eur', product_data: { name: 'Article de recette fictif' }, unit_amount: amountMinor,
      } }],
      metadata: { order_id: orderId, conversion_attempt_id: attemptId },
    }), 'Création du Checkout de test');
    assert.match(checkout.id, /^cs_test_[A-Za-z0-9_]+$/);
    assert.equal(checkout.livemode, false);
    assert.equal(checkout.amount_total, amountMinor);
    assert.equal(checkout.payment_status, 'unpaid');
    const paiement = join(dir, 'paiement-fictif.json');
    await fs.writeFile(paiement, JSON.stringify(scriptPaiement(checkout.id)));

    await start(false, {
      handlerDirect,
      retenirDossier(value) { dossierNatif = value; },
      async preparer({ appOrigin, psql, productId }) {
        semerPaiement = () => psql("INSERT INTO public.conversion_checkout_attempts " +
          "(id, boutique_id, is_test, cart_id, cart_revision, request_hash, status, expires_at, stripe_session_id, stock_reserved_at) " +
          "VALUES ('" + attemptId + "','sc',TRUE,'" + freshCartId + "','stripe-https-test',repeat('a',64),'open'," +
          "now()+interval '30 minutes','" + checkout.id + "',now()); " +
          "INSERT INTO public.orders (id,order_number,status,is_test,boutique_id,currency,delivery_mode,lines,subtotal,shipping,total,conversion_attempt_id) " +
          "VALUES ('" + orderId + "','RECETTE-STRIPE-HTTPS','pending',TRUE,'sc','EUR','pickup','" +
          JSON.stringify([{ product_id: productId, qty: 1, price: 12.20, variant: null }]) + "',12.20,0,12.20,'" + attemptId + "'); " +
          "INSERT INTO public.conversion_stock_holds (attempt_id, product_id, quantity) " +
          "VALUES ('" + attemptId + "','" + productId + "',1);");
        gateway.configure({ apiKey, secret: endpoint.secret, backendOrigin: appOrigin });
        return { apiKey, webhookSecret: endpoint.secret };
      },
      async verifier({ api, psql }) {
        semerPaiement();
        const etat = () => JSON.parse(psql("SELECT json_build_object(" +
          "'commande',o.status,'tentative',a.status,'centimes',(o.total*100)::integer,'devise',o.currency," +
          "'session',o.stripe_session_id,'job_count',(SELECT count(*) FROM public.conversion_payment_jobs j WHERE j.order_id=o.id)," +
          "'paid_at',(SELECT j.paid_at FROM public.conversion_payment_jobs j WHERE j.order_id=o.id)," +
          "'stock_hold',(SELECT count(*) FROM public.conversion_stock_holds h WHERE h.attempt_id=a.id)) " +
          "FROM public.orders o JOIN public.conversion_checkout_attempts a ON a.id=o.conversion_attempt_id WHERE o.id='" + orderId + "'"));
        assert.equal(etat().commande, 'pending');
        assert.equal(etat().stock_hold, 1);

        const refused = await fetch(publicPath, {
          method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': 'factice' },
          redirect: 'error', signal: AbortSignal.timeout(6000), body: '{}',
        });
        assert.equal(refused.status, 400);
        await refused.body?.cancel();

        const chaud = await fetch(api + '/webhook/stripe', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          redirect: 'error', signal: AbortSignal.timeout(90_000), body: '{}',
        });
        assert.equal(chaud.status, 400);
        await chaud.body?.cancel();

        await cliStripe(cliPath, ['fixtures', paiement], apiKey, dir);
        const first = await waitFor(() => observations.find(r => r.accepted), 45_000, 'Livraison HTTPS initiale Stripe non observée');
        assert.equal(first.status, 200);
        assert.equal(first.sessionId, checkout.id);
        assert.match(first.eventId, /^evt_[A-Za-z0-9_]+$/);
        assert.equal(first.queued, true);
        const after = etat();
        assert.equal(after.commande, 'paid');
        assert.equal(after.tentative, 'paid');
        assert.equal(after.centimes, amountMinor);
        assert.equal(after.devise, 'EUR');
        assert.equal(after.session, checkout.id);
        assert.equal(after.job_count, 1);
        assert.equal(after.stock_hold, 0);

        await cliStripe(cliPath, ['events', 'resend', first.eventId, '--webhook-endpoint', endpoint.id, '--confirm'], apiKey, dir);
        await waitFor(() => observations.filter(r => r.accepted && r.eventId === first.eventId).length >= 2,
          45_000, 'Rejeu Stripe du même événement non observé');
        assert.deepEqual(etat(), after);
        const confirmed = await stripeOp(() => stripe.checkout.sessions.retrieve(checkout.id), 'Lecture de la session payée');
        assert.equal(confirmed.payment_status, 'paid');
        assert.equal(confirmed.livemode, false);
        console.log(JSON.stringify({ httpsProviderDirect: true, adaptateur: handlerDirect ? 'HTTP local' : 'Next.js', signatureFausse: 400,
          statutStripe: confirmed.payment_status, correspondance: fingerprint(first.eventId),
          livraisons: observations.filter(r => r.accepted).map(r => r.status), commande: after.commande,
          tentative: after.tentative, centimes: after.centimes, devise: after.devise, travailUnique: after.job_count, stockReserve: after.stock_hold }));
      },
    });
  } finally {
    try {
      if (endpoint?.id && endpoint.livemode === false && endpoint.url === publicOrigin + route) {
        const deleted = await stripeOp(() => stripe.webhookEndpoints.del(endpoint.id), 'Suppression du seul webhook créé');
        assert.equal(deleted.deleted, true);
        console.log('Endpoint Stripe de l’exercice supprimé.');
      }
      if (checkout?.id && checkout.livemode === false) {
        const session = await stripeOp(() => stripe.checkout.sessions.retrieve(checkout.id), 'Vérification de la session test');
        if (session.status === 'open') await stripeOp(() => stripe.checkout.sessions.expire(session.id), 'Expiration de la session test ouverte');
      }
    } finally {
      if (tunnel && tunnel.exitCode === null && tunnel.signalCode === null) {
        const exit = new Promise(resolveExit => tunnel.once('exit', resolveExit));
        tunnel.kill();
        await exit;
      }
      if (gateway) await gateway.close();
      await suppDossierTemporaire(dossierNatif, 'sc-recette-http-');
      await suppDossierTemporaire(dir, 'sc-stripe-exercice-');
    }
  }
}

main().catch(error => {
  const message = String(error.message || 'Échec').replace(/(?:sk|rkcs|rk|pk|whsec)_[A-Za-z0-9_]+/g, '[secret masqué]');
  console.error(message);
  process.exitCode = 1;
});
