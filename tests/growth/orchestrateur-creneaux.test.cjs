const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs, racine } = require('./charger-ts.cjs');

/* Trois créneaux d'orchestration par jour : le deuxième et le troisième
   ne reprennent que ce que le premier n'a pas eu le temps de jouer. */

const { tacheDue } = chargerTs('src/lib/growth/cadence.ts');

test('vercel.json : /api/cron/growth à 5 h 30, 6 h 30 et 7 h 30 UTC, une seule entrée', () => {
  const crons = JSON.parse(fs.readFileSync(path.join(racine, 'vercel.json'), 'utf8')).crons;
  const growth = crons.filter(c => c.path === '/api/cron/growth');
  assert.equal(growth.length, 1);
  assert.equal(growth[0].schedule, '30 5,6,7 * * *');
});

test('créneau suivant le même jour : une tâche déjà jouée n’est plus due, une tâche non jouée ou partielle l’est', () => {
  const premier = '2027-01-20T05:31:00Z';
  const deuxieme = new Date('2027-01-20T06:30:00Z');
  assert.equal(tacheDue('daily', premier, deuxieme), false, 'jouée au premier créneau');
  assert.equal(tacheDue('daily', '2027-01-19T05:31:00Z', deuxieme), true, 'pas encore jouée aujourd’hui (budget épuisé)');
  assert.equal(tacheDue('daily', premier, deuxieme, { page: 2 }), true, 'partielle : reprend au curseur');
  assert.equal(tacheDue('weekly:3', premier, deuxieme), false, 'hebdomadaire déjà jouée ce mercredi');
});
