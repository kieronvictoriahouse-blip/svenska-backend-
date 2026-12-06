const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac } = require('node:crypto');
const { chargerTs } = require('./growth/charger-ts.cjs');

/* G05 : pseudonymes communs avec le Conversion Engine (C12) et
   correspondances pures vers le schéma growth. Données fictives. */

const cleMod = chargerTs('src/lib/growth/contact-cle.ts');
const sync = chargerTs('src/lib/growth/moteurs/ret/sync.ts');
const CLE = 'cle-de-recette-fictive-de-32-octets-au-moins!';

// Dérivation recopiée de src/lib/conversion/contact-growth-c12.ts (branche Conversion).
const codex = (cle, champs) => createHmac('sha256', cle).update(JSON.stringify(champs)).digest('hex');

test('pseudonyme de contact identique à celui de Conversion', () => {
  const attendu = codex(CLE, ['growth:c12:contact:v1', 'client@example.test']);
  assert.equal(cleMod.pseudonymeContact(CLE, '  Client@Example.TEST '), attendu);
  assert.match(attendu, /^[0-9a-f]{64}$/);
  assert.equal(cleMod.pseudonymeContact(CLE, 'pas-une-adresse'), null);
});

test('référence de relance identique à celle de Conversion', () => {
  const id = '3F2504E0-4F89-11D3-9A0C-0305E82C3301';
  assert.equal(cleMod.referenceRelance(CLE, 'sc', id, 2), codex(CLE, ['growth:c12:request:v1', 'sc', id.toLowerCase(), '2']));
});

test('clé commune : absente ou trop courte = inactif', () => {
  assert.equal(cleMod.cleContact({}), null);
  assert.equal(cleMod.cleContact({ CONVERSION_GROWTH_CONTACT_KEY_SECRET: 'courte' }), null);
  assert.equal(cleMod.cleContact({ CONVERSION_GROWTH_CONTACT_KEY_SECRET: CLE }), CLE);
});

test('oppositions : pseudonymes dédoublonnés, aucune adresse', () => {
  const l = sync.lignesOppositions(CLE, [
    { email: 'A@x.test', created_at: '2026-10-01T10:00:00Z' },
    { email: 'a@x.test ', created_at: '2026-11-01T10:00:00Z' },
    { email: null, created_at: '2026-11-01T10:00:00Z' },
  ]);
  assert.equal(l.length, 1);
  assert.equal(l[0].opposed_at, '2026-10-01T10:00:00Z');
  assert.ok(!JSON.stringify(l).includes('@'));
});

test('points de contact R1/R2 : hors test, même référence que la réservation', () => {
  const id = '11111111-2222-3333-4444-555555555555';
  const l = sync.lignesTouchpoints(CLE, [
    { id, boutique_id: null, customer_email: 'c@x.test', is_test: false, recovery_1_sent_at: '2026-12-01T09:00:00Z', recovery_2_sent_at: '2026-12-02T09:00:00Z' },
    { id: '99999999-2222-3333-4444-555555555555', boutique_id: 'sc', customer_email: 't@x.test', is_test: true, recovery_1_sent_at: '2026-12-01T09:00:00Z', recovery_2_sent_at: null },
  ]);
  assert.deepEqual(l.map(x => x.finalite), ['relance_panier_r1', 'relance_panier_r2']);
  assert.equal(l[1].request_ref, codex(CLE, ['growth:c12:request:v1', 'sc', id, '2']));
  assert.ok(!JSON.stringify(l).includes(id) && !JSON.stringify(l).includes('@'));
});

test('inscrits newsletter : preuve historique, inactifs exclus', () => {
  const l = sync.lignesConsentementsNewsletter(CLE, [
    { email: 'n@x.test', created_at: '2026-05-01T10:00:00Z', is_active: true },
    { email: 'off@x.test', created_at: '2026-05-01T10:00:00Z', is_active: false },
  ]);
  assert.equal(l.length, 1);
  assert.equal(l[0].notice_version, 'historique');
  assert.equal(l[0].base, 'opt_in');
  assert.match(l[0].preuve_ref, /^[0-9a-f]{64}$/);
});
