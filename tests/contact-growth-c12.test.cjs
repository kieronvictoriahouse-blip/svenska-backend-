const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const root = path.join(__dirname, '..', 'src');
const compileBefore = require.extensions['.ts'];
const originalLoad = Module._load;
let actions;
let fournirReservation;
let fournirConfirmation;
const fakeSupabase = {
  async rpc(nom, params) {
    actions.push({ nom, params });
    if (nom === 'growth_reserver_sollicitation_v1') return fournirReservation(params);
    if (nom === 'growth_confirmer_sollicitation_v1') return fournirConfirmation(params);
    throw new Error('RPC inattendue');
  },
  from() { throw new Error('Une relance fermée ne doit lire aucun contact'); },
};

require.extensions['.ts'] = (module, filename) => {
  const js = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: filename,
  }).outputText;
  module._compile(js, filename);
};
Module._load = function (name, parent, isMain) {
  if (name === '@/lib/supabase') return { supabaseAdmin: fakeSupabase };
  if (name === '@/lib/email-send') return { sendEmail() { throw new Error('Transport en dehors de la fixture interdit'); } };
  if (name === '@/lib/email-templates') return { renderEmail() { throw new Error('Relance fermée'); } };
  if (name.startsWith('@/')) return originalLoad.call(this, path.join(root, name.slice(2)), parent, isMain);
  return originalLoad.call(this, name, parent, isMain);
};
const { executerRelanceC12, relancesCommercialesC12Actives } = require('../src/lib/conversion/contact-growth-c12.ts');
const { envoyerRelance } = require('../src/lib/relance-panier.ts');
Module._load = originalLoad;
if (compileBefore) require.extensions['.ts'] = compileBefore;
else delete require.extensions['.ts'];

const reservationId = 'c1200000-0000-4000-8000-000000000001';
const entree = {
  email: '  CONTACTS@example.invalid  ', commandeId: 'c1200000-0000-4000-8000-000000000002', boutique: 'sc',
  rang: 1, maintenant: new Date('2026-12-06T15:00:00Z'),
};
const prise = async () => { actions.push('prise'); return true; };
const envoyer = async () => { actions.push('transport fictif'); };
const resultatReserve = { etat: 'reserved', acquired: true, reservation_id: reservationId };

function configurer(t, actif = true) {
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  delete process.env.CONVERSION_RECIPE_MODE;
  process.env.CONVERSION_GROWTH_CONTACT_KEY_SECRET = 'fixture-c12-une-cle-synthetique-non-active';
  if (actif) process.env.CONVERSION_COMMERCIAL_RECOVERY_ENABLED = '1';
  else delete process.env.CONVERSION_COMMERCIAL_RECOVERY_ENABLED;
  actions = [];
  fournirReservation = () => ({ data: resultatReserve, error: null });
  fournirConfirmation = () => ({ data: true, error: null });
}

test('le chemin webhook et cron s’arrête avant de lire l’adresse en l’absence d’activation', async (t) => {
  configurer(t, false);
  assert.equal(relancesCommercialesC12Actives(), false);
  assert.deepEqual(await envoyerRelance(entree.commandeId, 1), { ok: false, raison: 'relances commerciales inactives' });
  assert.equal(await executerRelanceC12(entree, prise, envoyer), 'inactif');
  process.env.CONVERSION_COMMERCIAL_RECOVERY_ENABLED = '1';
  process.env.CONVERSION_RECIPE_MODE = '1';
  assert.equal(await executerRelanceC12(entree, prise, envoyer), 'inactif');
  delete process.env.CONVERSION_RECIPE_MODE;
  process.env.CONVERSION_GROWTH_CONTACT_KEY_SECRET = 'trop-courte';
  assert.equal(await executerRelanceC12(entree, prise, envoyer), 'inactif');
  assert.deepEqual(actions, []);
});

test('la réservation précède la prise et le fournisseur, sans adresse ni identifiant de commande dans le contrat', async (t) => {
  configurer(t);
  assert.equal(await executerRelanceC12(entree, prise, envoyer), 'envoye');
  const [reservation, priseLocale, transport, confirmation] = actions;
  assert.equal(reservation.nom, 'growth_reserver_sollicitation_v1');
  assert.deepEqual(Object.keys(reservation.params).sort(), ['attempted_at', 'contact_key', 'finalite', 'request_ref']);
  assert.equal(reservation.params.attempted_at, '2026-12-06T15:00:00.000Z');
  assert.equal(reservation.params.finalite, 'relance_panier_r1');
  assert.match(reservation.params.contact_key, /^[a-f0-9]{64}$/);
  assert.match(reservation.params.request_ref, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(reservation), /example|c1200000/);
  assert.equal(priseLocale, 'prise');
  assert.equal(transport, 'transport fictif');
  assert.deepEqual(confirmation, { nom: 'growth_confirmer_sollicitation_v1', params: { reservation_id: reservationId, etat: 'sent' } });
  assert.equal(await executerRelanceC12({ ...entree, email: 'contacts@EXAMPLE.invalid', maintenant: new Date() }, prise, envoyer), 'envoye');
  assert.equal(actions[4].params.contact_key, reservation.params.contact_key);
  assert.equal(actions[4].params.request_ref, reservation.params.request_ref);
  await executerRelanceC12({ ...entree, rang: 2 }, prise, envoyer);
  assert.equal(actions[8].params.contact_key, reservation.params.contact_key);
  assert.equal(actions[8].params.finalite, 'relance_panier_r2');
  assert.notEqual(actions[8].params.request_ref, reservation.params.request_ref);
  const nombre = actions.length;
  assert.equal(await executerRelanceC12({ ...entree, boutique: 'fc' }, prise, envoyer), 'refuse');
  assert.equal(await executerRelanceC12({ ...entree, email: 'contact s@example.invalid' }, prise, envoyer), 'refuse');
  assert.equal(actions.length, nombre);
});

test('absence de RPC, refus, preuve mal formée et conflit ne débloquent aucun envoi', async (t) => {
  configurer(t);
  for (const reponse of [
    { data: null, error: { code: 'PGRST202' } },
    { data: { etat: 'denied', raison: 'preuve_absente' }, error: null },
    { data: { ...resultatReserve, acquired: false }, error: null },
    { data: { ...resultatReserve, reservation_id: 'fausse-preuve' }, error: null },
    { data: [resultatReserve, resultatReserve], error: null },
  ]) {
    actions = [];
    fournirReservation = () => reponse;
    assert.equal(await executerRelanceC12(entree, prise, envoyer), 'refuse');
    assert.equal(actions.length, 1);
  }
  fournirReservation = () => { throw new Error('Échec réseau fictif'); };
  assert.equal(await executerRelanceC12(entree, prise, envoyer), 'refuse');
});

test('deux appelants avec la même référence idempotente ne font partir que l’acquisition fraîche', async (t) => {
  configurer(t);
  const reservations = new Set();
  fournirReservation = ({ request_ref }) => {
    const acquis = !reservations.has(request_ref);
    reservations.add(request_ref);
    return { data: [{ ...resultatReserve, acquired: acquis }], error: null };
  };
  const resultats = await Promise.all([executerRelanceC12(entree, prise, envoyer), executerRelanceC12(entree, prise, envoyer)]);
  assert.deepEqual(resultats.sort(), ['envoye', 'refuse']);
  assert.equal(actions.filter((action) => action === 'transport fictif').length, 1);
});

test('libération avant transport, maintien en revue lorsqu’un envoi a pu partir', async (t) => {
  configurer(t);
  assert.equal(await executerRelanceC12(entree, async () => false, envoyer), 'non_envoye');
  assert.equal(actions.at(-1).params.etat, 'released');
  assert.equal(actions.includes('transport fictif'), false);
  assert.equal(await executerRelanceC12(entree, prise, async () => { throw new Error('Timeout fictif'); }), 'revue');
  assert.equal(actions.at(-1).params.etat, 'review');
  fournirConfirmation = ({ etat }) => ({ data: etat === 'review', error: null });
  assert.equal(await executerRelanceC12(entree, prise, envoyer), 'envoye_a_rapprocher');
  assert.deepEqual(actions.slice(-2).map((a) => a.params.etat), ['sent', 'review']);
});
