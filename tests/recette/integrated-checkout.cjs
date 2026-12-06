const assert = require('node:assert/strict');
const http = require('node:http');
const { createHmac, randomUUID, randomBytes } = require('node:crypto');
const { once } = require('node:events');

async function prepare({ appOrigin, frontOrigin, psql }) {
  const key = 'sk_test_recette_' + randomBytes(16).toString('hex');
  const secret = 'whsec_' + randomBytes(32).toString('hex');
  const sessions = new Map();
  const idempotence = new Map();
  const coupons = new Map();
  const messages = new Map();
  const clePilote = randomBytes(32).toString('base64url');
  const cleGrowth = randomBytes(32).toString('base64url');
  const version = 'recette-http-v1';
  const articleA = 'e1010000-0000-4000-8000-000000000001';
  const articleB = 'e1010000-0000-4000-8000-000000000019';
  const reglePilote = {
    version, devise: 'EUR', partTemoinPb: 1, plancherContributionMinor: 100,
    plafondPanierMinor: 100, budgetPeriodeMinor: 100, engagementMinor: 100,
  };
  const catalogue = {
    boutique: 'sc', devise: 'EUR', version, source: 'Coûts synthétiques documentés', plancherMinor: 100,
    expireLe: new Date(Date.now() + 86400000).toISOString(),
    coutUnitaireParProduit: { [articleA]: 170, [articleB]: 120 },
    coutsParMode: { pickup: {
      taxePb: 550, transportMinor: 0, emballageMinor: 25, preparationMinor: 30,
      fraisPaiementFixeMinor: 25, fraisPaiementPb: 150, cotisationsPb: 1240, autresVariablesMinor: 0, acquisitionMinor: 0,
    } },
    regles: [{ id: 'recette-association', declencheur: articleA, motif: 'recette', pertinence: 10,
      ajouter: [{ id: articleB, quantity: 1, variant: null }] }],
  };
  await psql("INSERT INTO public.products (id, name_fr, name_sv, name_en, price, boutique_id, is_active, stock, track_stock) " +
    "VALUES ('" + articleB + "', 'Complément fictif', 'Komplement', 'Fixture add-on', 5.20, 'sc', TRUE, 12, TRUE); " +
    "INSERT INTO conversion_experiments.offer_trials (boutique_id, version, devise, actif, debut, fin, part_temoin_pb, " +
    "plancher_minor, plafond_panier_minor, budget_periode_minor, quota_reservations) VALUES " +
    "('sc','" + version + "','EUR',TRUE,now()-interval '1 hour',now()+interval '1 hour',1,100,100,100,1);");
  const created = Math.floor(Date.now() / 1000);
  let origin;
  const server = http.createServer(async (req, res) => {
    const json = (body, status = 200) =>
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    try {
      const { pathname } = new URL(req.url, origin);
      const identifiant = req.headers['idempotency-key'];
      let raw = '';
      for await (const chunk of req) raw += chunk;
      if (pathname === '/courriels' && req.method === 'POST' && identifiant) {
        if (!messages.has(identifiant)) messages.set(identifiant, JSON.parse(raw));
        return json({ id: identifiant });
      }
      if (req.headers.authorization !== 'Bearer ' + key) return json({ error: { message: 'Fixture test uniquement' } }, 401);
      if (identifiant && idempotence.has(identifiant)) return json(idempotence.get(identifiant));
      const data = new URLSearchParams(raw);
      if (pathname === '/v1/coupons' && req.method === 'POST') {
        const coupon = { id: 'coupon_test_' + randomUUID(), object: 'coupon', amount_off: Number(data.get('amount_off')) };
        coupons.set(coupon.id, coupon.amount_off);
        if (identifiant) idempotence.set(identifiant, coupon);
        return json(coupon);
      }
      if (pathname === '/v1/checkout/sessions' && req.method === 'POST') {
        let subtotal = 0;
        const metadata = {};
        for (const [k, v] of data) {
          const line = /^line_items\[(\d+)\]\[price_data\]\[unit_amount\]$/.exec(k);
          const m = /^metadata\[([^\]]+)\]$/.exec(k);
          if (line) subtotal += Number(v) * Number(data.get('line_items[' + line[1] + '][quantity]'));
          if (m) metadata[m[1]] = v;
        }
        const port = Number(data.get('shipping_options[0][shipping_rate_data][fixed_amount][amount]')) || 0;
        const remise = coupons.get(data.get('discounts[0][coupon]')) || 0;
        const id = 'cs_test_' + randomUUID().replace(/-/g, '');
        const session = {
          id, object: 'checkout.session', livemode: false, status: 'open', payment_status: 'unpaid', created,
          url: origin + '/checkout/' + id, success_url: data.get('success_url'), currency: 'eur', metadata,
          amount_total: subtotal - remise + port, amount_subtotal: subtotal,
          total_details: { amount_discount: remise, amount_shipping: port, amount_tax: 0 },
          customer_details: { email: 'acheteur@example.invalid', name: 'Client recette' },
          payment_intent: 'pi_test_' + id.slice(8),
        };
        sessions.set(id, session);
        if (identifiant) idempotence.set(identifiant, session);
        return json(session);
      }
      if (pathname.startsWith('/v1/checkout/sessions/') && req.method === 'GET') {
        const session = sessions.get(pathname.split('/').pop());
        return session ? json(session) : json({ error: { message: 'Session fictive inconnue' } }, 404);
      }
      if (pathname.startsWith('/v1/payment_intents/') && req.method === 'GET') {
        const id = pathname.split('/').pop();
        const session = Array.from(sessions.values()).find(s => s.payment_intent === id);
        if (!session) return json({ error: { message: 'Règlement fictif inconnu' } }, 404);
        const amount = session.amount_total;
        return json({ id, latest_charge: { currency: 'eur', amount, balance_transaction: {
          id: 'txn_fixture_' + id.slice(8), currency: 'eur', amount, fee: 45, net: amount - 45, created,
        } } });
      }
      return json({ error: { message: 'Opération non simulée' } }, 404);
    } catch { return json({ error: { message: 'Fixture illisible' } }, 400); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'http://127.0.0.1:' + server.address().port;

  async function webhook(api, session, type) {
    const payload = JSON.stringify({ id: 'evt_test_' + randomUUID(), object: 'event', created, livemode: false, type, data: { object: session } });
    const instant = Math.floor(Date.now() / 1000);
    const signature = 't=' + instant + ',v1=' + createHmac('sha256', secret).update(instant + '.' + payload).digest('hex');
    const response = await fetch(api + '/webhook/stripe', {
      method: 'POST', headers: { 'Stripe-Signature': signature },
      body: payload, signal: AbortSignal.timeout(90000), redirect: 'error',
    });
    assert.equal(response.status, 200, 'Webhook ' + type + ' attendu');
    return response.json();
  }

  async function verify({ api, post, quote, cartId, productId }) {
    const checkout = async (id, items, devis, pilote) => {
      const response = await post('/checkout', {
        items, customer_email: 'acheteur@example.invalid', delivery_mode: 'pickup', lang: 'fr',
        checkout_attempt: { id: randomUUID(), cartId: id, revision: randomUUID() },
        devis_accepte: { ...devis.selected, currency: devis.currency },
        ...(pilote ? { conversion_pilot: pilote } : {}),
      });
      return { status: response.status, data: await response.json() };
    };
    const grosPanier = [{ id: productId, quantity: 5 }];
    const grand = await post('/panier/devis', { items: grosPanier, delivery_mode: 'pickup', country: 'FR' });
    assert.equal(grand.status, 200);
    const grandDevis = await grand.json();
    const concurrents = await Promise.all([checkout(randomUUID(), grosPanier, grandDevis), checkout(randomUUID(), grosPanier, grandDevis)]);
    assert.deepEqual(concurrents.map(r => r.status).sort(), [200, 409], JSON.stringify(concurrents.map(r => ({ status: r.status, code: r.data.code }))));
    assert.equal(concurrents.find(r => r.status === 409).data.code, 'CHECKOUT_STOCK_CONFLICT');
    const sessionRetenue = sessions.get(concurrents.find(r => r.status === 200).data.url.split('/').pop());
    sessionRetenue.status = 'expired';
    await webhook(api, sessionRetenue, 'checkout.session.expired');

    const essai = await checkout(cartId, [{ id: productId, quantity: 1 }], quote);
    assert.equal(essai.status, 200, String(essai.data.code));
    assert.match(essai.data.order_id, /^[0-9a-f-]{36}$/);
    const session = sessions.get(essai.data.url.split('/').pop());
    assert.equal(session.amount_total, 1220);
    const view = new URLSearchParams(new URL(session.success_url).hash.slice(1)).get('order_view');
    const receipt = () => fetch(api + '/orders/' + essai.data.order_id + '/public', {
      headers: { Authorization: 'Bearer ' + view }, signal: AbortSignal.timeout(45000),
    }).then(r => r.json());

    session.status = 'complete';
    await webhook(api, session, 'checkout.session.completed');
    assert.equal((await receipt()).order.status, 'pending');
    assert.equal(messages.size, 0);

    session.payment_status = 'paid';
    await webhook(api, session, 'checkout.session.async_payment_succeeded');
    assert.equal((await receipt()).order.status, 'paid');
    const mailAvantRejeu = messages.size;
    await webhook(api, session, 'checkout.session.async_payment_succeeded');
    assert.ok(mailAvantRejeu >= 2, 'Confirmation et avis de recette attendus');
    assert.equal(messages.size, mailAvantRejeu);
    assert.equal(await psql("SELECT count(*) FROM public.conversion_payment_jobs WHERE order_id = '" + essai.data.order_id + "'"), '1');
    assert.equal(await psql("SELECT stripe_fee_eur::text FROM public.orders WHERE id = '" + essai.data.order_id + "'"), '0.45');
    assert.equal(await psql("SELECT count(*) FROM public.invoices WHERE order_id = '" + essai.data.order_id + "'"), '1');
    console.log('Checkout natif : dernier stock, Stripe simulé, différé puis payé, reçu signé, frais, facture et rejeu vérifiés');

    const items = [{ id: productId, quantity: 1 }];
    const demande = { items, delivery_mode: 'pickup', country: 'FR' };
    const devisPilote = await (await post('/panier/devis', demande)).json();
    const suggestions = await (await post('/panier/recommandations', demande)).json();
    assert.equal(suggestions.offers[0].ajouter[0].id, articleB);
    const preuvePour = (cart) => {
      const jeton = randomBytes(24).toString('base64url');
      const expiration = Date.now() + 600000;
      const hash = createHmac('sha256', Buffer.from(clePilote, 'base64url')).update(JSON.stringify([
        'swedish-cravings:conversion:choix-recette:v1', 'sc', version, cart, jeton, expiration,
      ])).digest('base64url');
      return { choixRecette: true, devis: demande, quote_id: devisPilote.quote_id, cartId: cart, jeton, preuve: expiration + '.' + hash };
    };
    let demandeOffre;
    for (let n = 0; n < 5; n++) {
      const fixture = preuvePour(randomUUID());
      const affectation = await (await post('/panier/recommandations/pilote', { ...fixture, phase: 'affecter' })).json();
      assert.equal(affectation.etat, 'affecte');
      if (affectation.bras === 'traitement') { demandeOffre = fixture; break; }
    }
    assert.ok(demandeOffre);
    assert.equal((await post('/panier/enregistrement', { cartId: demandeOffre.cartId })).status, 204);
    const reservationId = randomUUID();
    const reservee = await (await post('/panier/recommandations/pilote', {
      ...demandeOffre, phase: 'reserver', reservation_id: reservationId,
    })).json();
    assert.equal(reservee.etat, 'reserve_en_recette');
    const ajuste = { ...devisPilote, selected: { ...devisPilote.selected,
      discountMinor: reservee.offre.remiseMinor, totalMinor: reservee.offre.totalMinor } };
    const achetee = await checkout(demandeOffre.cartId, items, ajuste, { reservationId, version, quoteId: devisPilote.quote_id });
    assert.equal(achetee.status, 200, String(achetee.data.code));
    const sessionPilote = sessions.get(achetee.data.url.split('/').pop());
    assert.equal(sessionPilote.amount_total, 1120);
    assert.equal(sessionPilote.total_details.amount_discount, 100);
    sessionPilote.status = 'complete';
    sessionPilote.payment_status = 'paid';
    await webhook(api, sessionPilote, 'checkout.session.completed');
    assert.equal(await psql("SELECT etat FROM conversion_experiments.offer_reservations WHERE id = '" + reservationId + "'"), 'consumed');
    const from = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    const to = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const responseGrowth = await fetch(api + '/admin/conversion-intelligence?from=' + from + '&to=' + to, {
      headers: { Authorization: 'Bearer ' + cleGrowth }, signal: AbortSignal.timeout(60000),
    });
    assert.equal(responseGrowth.status, 200);
    const synthese = await responseGrowth.json();
    assert.equal(synthese.experience.traitement.paniersCrees, 1);
    assert.equal(synthese.experience.traitement.paniersPayesRapproches, 1);
    assert.equal(JSON.stringify(synthese).includes(demandeOffre.cartId), false);
    console.log('Panier intelligent natif : offre catalogue, affectation, quota, remise Stripe test et consommation vérifiés');
  }

  return {
    env: {
      CONVERSION_RECIPE_MODE: '1', CONVERSION_RECIPE_STRIPE_API_URL: origin,
      CONVERSION_RECIPE_EMAIL_URL: origin + '/courriels', STRIPE_SECRET_KEY_TEST: key, STRIPE_WEBHOOK_SECRET_TEST: secret,
      CONVERSION_CHECKOUT_ATTEMPTS: '1', CONVERSION_PAYMENT_WORKER: '1',
      CONVERSION_OFFRES_RECETTE: '1', CONVERSION_CATALOGUE_OFFRES: JSON.stringify(catalogue),
      CONVERSION_PILOTE_OFFRES: JSON.stringify(reglePilote), CONVERSION_AFFECTATION_CLE: clePilote,
      CONVERSION_GROWTH_READ_TOKEN: cleGrowth,
      NEXT_PUBLIC_BACKEND_URL: appOrigin, NEXT_PUBLIC_FRONT_URL: frontOrigin, SMTP_FROM: 'recette@example.invalid',
    },
    verify,
    close: () => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }),
  };
}

module.exports = { prepare };
