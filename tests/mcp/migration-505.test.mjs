import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { base, fichier, racine, valeur } from '../growth/base-pglite.mjs';

/* Migration 505 (point 2, validité longue des brouillons et propositions) sur PGlite : une ligne de
   réglage à 72 h, jamais écrasée ; validité courte inchangée ; retour arrière qui ne retire jamais un
   réglage choisi à l'écran. */

const db = await base();
const MIG = resolve(racine, 'supabase/migrations/505_mcp_validite_longue.sql');
const RETOUR = resolve(racine, 'supabase/rollback/505_mcp_validite_longue_down.sql');
const lire = async (cle) => {
  const r = await valeur(db, `SELECT valeur, modifie_par FROM mcp.reglages WHERE cle = $1`, [cle]);
  return r ? `${r.valeur}|${r.modifie_par}` : null;
};

test('appliquée sur une base neuve : 72 h ; validité courte inchangée (15 min)', async () => {
  assert.equal(await lire('actions.validite_longue_heures'), '72|migration 505');
  assert.equal(await lire('actions.validite_minutes'), '15|migration 500');
});

test('retour arrière puis réapplication', async () => {
  await fichier(db, RETOUR);
  assert.equal(await lire('actions.validite_longue_heures'), null);
  assert.equal(await lire('actions.validite_minutes'), '15|migration 500');
  await fichier(db, MIG);
  assert.equal(await lire('actions.validite_longue_heures'), '72|migration 505');
});

test('un réglage choisi à l’écran n’est jamais écrasé ni retiré', async () => {
  await db.exec(`UPDATE mcp.reglages SET valeur = '120'::jsonb, modifie_par = 'kieron' WHERE cle = 'actions.validite_longue_heures'`);
  await fichier(db, MIG);
  assert.equal(await lire('actions.validite_longue_heures'), '120|kieron');
  await fichier(db, RETOUR);
  assert.equal(await lire('actions.validite_longue_heures'), '120|kieron');
});
