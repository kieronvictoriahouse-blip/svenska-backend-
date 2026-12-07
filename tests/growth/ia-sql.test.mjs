import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { base, racine } from './base-pglite.mjs';

/* Passerelle IA, côté base (migration 113) : chaque règle de budget et
   d'autonomie tenue en SQL, journal figé, droits, retour arrière. */

let db = await base();
// 106 (Supply) enregistre le moteur SUP désactivé au niveau 1 : la passerelle refuse alors ses appels
// (moteur_inactif, puis niveau_insuffisant). Les tests d'enveloppes le supposent en service au niveau 2.
await db.query(`UPDATE growth.engines SET enabled = true, level = 2, max_level = greatest(max_level, 2) WHERE boutique_id = 'sc' AND code = 'SUP'`);
const q = async (sql, params) => (await db.query(sql, params)).rows;
const un = async (sql, params) => (await q(sql, params))[0];
const reglage = (key, value) => db.query(
  `INSERT INTO growth.settings (boutique_id, key, value, version, updated_by)
   SELECT 'sc', $1, $2::jsonb, coalesce(max(version), 0) + 1, 'test' FROM growth.settings WHERE boutique_id = 'sc' AND key = $1`,
  [key, JSON.stringify(value)]);
const reserver = async (engine, estimate, model = 'claude-haiku-5-5', task = 'blg.plan') =>
  (await un(`SELECT growth.ia_reserver('sc', $1, $2, $3, 500, 1000, $4) AS r`, [engine, task, model, estimate])).r;
const regler = async (id, cout, statut = 'ok') =>
  (await un(`SELECT growth.ia_regler($1, $2, 100, 200, $3, 1500) AS r`, [id, statut, cout])).r;
const niveau = (code, n) => db.query(`UPDATE growth.engines SET level = $2, max_level = greatest(max_level, $2) WHERE boutique_id = 'sc' AND code = $1`, [code, n]);

test('par défaut : enveloppes du titulaire posées, passerelle inactive, Opus non autorisé', async () => {
  const env = Object.fromEntries((await q(`SELECT machine, plafond_usd::float AS p FROM growth.ia_enveloppes WHERE boutique_id = 'sc'`)).map(x => [x.machine, x.p]));
  assert.deepEqual(env, { total: 10, growth: 7, conversion: 1, supply: 2 });
  const r = await reserver('BLG', 0.01);
  assert.equal(r.ok, false);
  assert.equal(r.motif, 'passerelle_inactive');
  const l = await un(`SELECT status, reason, cost_usd::float AS c FROM growth.ai_usage WHERE id = $1`, [r.id]);
  assert.deepEqual(l, { status: 'refusé', reason: 'passerelle_inactive', c: 0 });
});

test('autonomie : moteur Growth au niveau 1 refusé, inconnu refusé, arrêt manuel, Opus sur accord seulement', async () => {
  await reglage('ia.actif', true);
  assert.equal((await reserver('BLG', 0.01)).motif, 'niveau_insuffisant', 'les moteurs naissent au niveau 1');
  assert.equal((await reserver('XYZ', 0.01)).motif, 'moteur_inconnu');
  await niveau('BLG', 2);
  await db.query(`UPDATE growth.engines SET enabled = false WHERE boutique_id = 'sc' AND code = 'BLG'`);
  assert.equal((await reserver('BLG', 0.01)).motif, 'moteur_inactif');
  await db.query(`UPDATE growth.engines SET enabled = true WHERE boutique_id = 'sc' AND code = 'BLG'`);
  assert.equal((await reserver('BLG', 0.01, 'claude-opus-5-5')).motif, 'opus_non_autorise');
  for (const scope of ['global', 'engine:BLG', 'action_type:ia', 'action_type:ia.blg.plan']) {
    await db.query(`INSERT INTO growth.kill_switches (boutique_id, scope, active, reason) VALUES ('sc', $1, true, 'test')
                    ON CONFLICT (boutique_id, scope) DO UPDATE SET active = true, reason = 'test'`, [scope]);
    assert.equal((await reserver('BLG', 0.01)).motif, 'arret', scope);
    await db.query(`UPDATE growth.kill_switches SET active = false WHERE boutique_id = 'sc' AND scope = $1`, [scope]);
  }
  await reglage('ia.opus_autorise', true);
  const r = await reserver('BLG', 0.01, 'claude-opus-5-5');
  assert.equal(r.ok, true);
  await regler(r.id, 0.004);
  await reglage('ia.opus_autorise', false);
  assert.equal((await reserver('BLG', 0.01, 'claude-sonnet-5-5')).ok, true, 'Sonnet passe sans accord particulier');
});

test('enveloppes : machine et total, réel + engagé, arrêt dur, alertes 80 % et 100 %', async () => {
  await db.query(`DELETE FROM growth.alerts WHERE source = 'ia'`);
  // Repartir d'un mois propre : tout ce qui précède est réglé à 0 (les réservations en cours comptent).
  for (const { id } of await q(`SELECT id FROM growth.ai_usage WHERE status = 'en_cours'`)) await regler(id, 0, 'erreur');
  const a = await reserver('BLG', 5.6);
  assert.equal(a.ok, true);
  const mois = (await un(`SELECT to_char(growth.ia_mois(now()), 'YYYY-MM') AS m`)).m;
  const ouvertes = async () => (await q(`SELECT dedupe_key FROM growth.alerts WHERE source = 'ia' AND resolved_at IS NULL ORDER BY 1`)).map(x => x.dedupe_key);
  assert.deepEqual(await ouvertes(), [`ia.budget.alerte:growth:${mois}`], '5,604 $ engagés sur 7 $ : 80 % atteints (l’engagé compte)');
  assert.equal((await reserver('BLG', 1.5)).motif, 'budget_insuffisant', 'reste ≈ 1,40 $');
  await regler(a.id, 6.9);
  const b = await reserver('BLG', 0.09);
  assert.equal(b.ok, true, 'reste 0,096 $ ≥ 0,09 $');
  assert.equal((await reserver('BLG', 0.01)).motif, 'budget_insuffisant');
  await regler(b.id, 0.1);
  assert.equal((await reserver('BLG', 0.000001)).motif, 'plafond_atteint');
  assert.ok((await ouvertes()).includes(`ia.budget.arret:growth:${mois}`), 'alerte critique à 100 %');
  // Le total borne aussi : Supply a 2 $ mais le total n'a plus que ≈ 2,996 $ … puis moins.
  await db.query(`UPDATE growth.ia_enveloppes SET plafond_usd = 7.2 WHERE boutique_id = 'sc' AND machine = 'total'`);
  assert.equal((await reserver('SUP', 0.5)).motif, 'budget_insuffisant', 'total : 7,2 − 7,004 < 0,5 alors que Supply a 2 $');
  assert.equal((await reserver('SUP', 0.1, 'claude-haiku-5-5', 'sup.synthese')).ok, true, 'Supply n’a pas besoin d’un moteur Growth');
  await db.query(`UPDATE growth.ia_enveloppes SET plafond_usd = 0 WHERE boutique_id = 'sc' AND machine = 'conversion'`);
  assert.equal((await reserver('MIE', 0.01)).motif, 'niveau_insuffisant', 'moteur enregistré : la règle d’autonomie vaut aussi pour lui');
  await niveau('MIE', 2);
  assert.equal((await reserver('MIE', 0.01)).motif, 'plafond_nul', 'MIE compte sur l’enveloppe Conversion');
  assert.equal((await reserver('CNV', 0.01, 'claude-haiku-5-5', 'cnv.x')).motif, 'plafond_nul', 'moteur Conversion non enregistré : enveloppe Conversion');
  const bilan = (await un(`SELECT growth.ia_bilan('sc') AS b`)).b;
  assert.equal(Number(bilan.growth.reel_usd), 7.004);
  assert.equal(Number(bilan.supply.engage_usd), 0.1);
  assert.equal(Number(bilan.total.plafond_usd), 7.2);
});

test('réservation abandonnée : comptée au maximum estimé après 15 minutes, jamais à zéro', async () => {
  await db.query(`UPDATE growth.ia_enveloppes SET plafond_usd = 0 WHERE boutique_id = 'sc' AND machine = 'total'`);
  assert.equal((await reserver('SUP', 0.01, 'claude-haiku-5-5', 'sup.synthese')).motif, 'plafond_nul', 'total à 0 : tout s’arrête, même avec une enveloppe machine');
  await db.query(`UPDATE growth.ia_enveloppes SET plafond_usd = 10 WHERE boutique_id = 'sc' AND machine = 'total'`);
  await db.query(`UPDATE growth.ia_enveloppes SET plafond_usd = 2 WHERE boutique_id = 'sc' AND machine = 'supply'`);
  const { id } = await un(`INSERT INTO growth.ai_usage (boutique_id, machine, engine, task, model, status, max_tokens, estimate_usd, created_at)
                           VALUES ('sc', 'supply', 'SUP', 'sup.vieux', 'claude-haiku-5-5', 'en_cours', 1000, 0.3, now() - interval '20 minutes') RETURNING id`);
  await reserver('SUP', 0.01, 'claude-haiku-5-5', 'sup.synthese');
  assert.deepEqual(await un(`SELECT status, cost_usd::float AS c FROM growth.ai_usage WHERE id = $1`, [id]), { status: 'interrompu', c: 0.3 });
});

test('journal figé : ligne réglée intouchable, aucune suppression ni vidage, règlement unique', async () => {
  const { id } = await un(`SELECT id FROM growth.ai_usage WHERE status = 'ok' LIMIT 1`);
  await assert.rejects(db.query(`UPDATE growth.ai_usage SET cost_usd = 0 WHERE id = $1`, [id]), /déjà réglée/);
  await assert.rejects(db.query(`DELETE FROM growth.ai_usage WHERE id = $1`, [id]), /aucune suppression/);
  await assert.rejects(db.query(`TRUNCATE growth.ai_usage`), /aucune suppression/);
  assert.equal((await regler(id, 1)).motif, 'deja_reglee');
  const r = await reserver('SUP', 0.01, 'claude-haiku-5-5', 'sup.synthese');
  await assert.rejects(db.query(`UPDATE growth.ai_usage SET estimate_usd = 0.000001 WHERE id = $1`, [r.id]), /ne se réécrit pas/);
  await assert.rejects(db.query(`SELECT growth.ia_regler($1, 'refusé', 0, 0, 0, 0)`, [r.id]), /Statut de règlement invalide/);
  await regler(r.id, 0.002);
});

test('contraintes : plafond borné à 50 $, plafond non nul seulement approuvé, appel sans max_tokens impossible', async () => {
  await assert.rejects(db.query(`UPDATE growth.ia_enveloppes SET plafond_usd = 1000 WHERE machine = 'growth'`), /check/i);
  await assert.rejects(db.query(`UPDATE growth.ia_enveloppes SET approuve_par = NULL WHERE machine = 'growth'`), /check/i);
  assert.equal((await un(`SELECT growth.ia_reserver('sc', 'SUP', 'sup.x', 'claude-haiku-5-5', 10, NULL, 0.01) AS r`)).r.motif, 'max_tokens_absent');
  assert.equal((await un(`SELECT growth.ia_reserver('sc', 'SUP', 'sup.x', 'claude-haiku-5-5', 10, 100, 0) AS r`)).r.motif, 'estimation_absente');
  assert.equal((await un(`SELECT growth.ia_reserver('sc', 'SUP', 'sup.x', 'Claude Haiku!', 10, 100, 0.01) AS r`)).r.motif, 'modele_invalide');
  await assert.rejects(db.query(`INSERT INTO growth.ai_usage (boutique_id, machine, engine, task, model, status, estimate_usd)
                                 VALUES ('sc', 'growth', 'BLG', 'x', 'claude-haiku-5-5', 'en_cours', 0.1)`), /check/i);
});

test('cadence : au plus ia.appels_max_heure appels réels par tâche et par heure ; les refus ne comptent pas', async () => {
  await reglage('ia.appels_max_heure', 2);
  const a = await reserver('SUP', 0.001, 'claude-haiku-5-5', 'sup.cadence');
  const b = await reserver('SUP', 0.001, 'claude-haiku-5-5', 'sup.cadence');
  assert.equal(a.ok && b.ok, true);
  await regler(a.id, 0.0005);
  const c = await reserver('SUP', 0.001, 'claude-haiku-5-5', 'sup.cadence');
  assert.equal(c.motif, 'cadence_depassee', 'réglé ou en cours : compté');
  assert.equal((await reserver('SUP', 0.001, 'claude-haiku-5-5', 'sup.cadence')).motif, 'cadence_depassee', 'le refus précédent ne compte pas, la limite tient');
  assert.equal((await reserver('SUP', 0.001, 'claude-haiku-5-5', 'sup.autre')).ok, true, 'par tâche');
  await regler(b.id, 0.0005);
  await reglage('ia.appels_max_heure', 30);
});

test('cache : lu seulement passerelle active et sans arrêt, compté, périmé ignoré puis purgé, 90 jours au plus', async () => {
  const cle = 'a'.repeat(64);
  const ecrire = (k, jours) => db.query(`SELECT growth.ia_cache_ecrire('sc', $1, 'BLG', 'blg.plan', 'claude-haiku-5-5', '{"points": ["x"]}'::jsonb, NULL, $2)`, [k, jours]);
  const lire = async (k) => (await un(`SELECT growth.ia_cache_lire('sc', $1, 'BLG', 'blg.plan') AS s`, [k])).s;
  await ecrire(cle, 7);
  assert.deepEqual(await lire(cle), { points: ['x'] });
  assert.equal(Number((await un(`SELECT lectures FROM growth.ia_cache WHERE cle = $1`, [cle])).lectures), 1);
  for (const scope of ['global', 'engine:BLG', 'action_type:ia', 'action_type:ia.blg.plan']) {
    await db.query(`INSERT INTO growth.kill_switches (boutique_id, scope, active, reason) VALUES ('sc', $1, true, 'test')
                    ON CONFLICT (boutique_id, scope) DO UPDATE SET active = true`, [scope]);
    assert.equal(await lire(cle), null, `arrêt ${scope} : rien n'est servi`);
    await db.query(`UPDATE growth.kill_switches SET active = false WHERE boutique_id = 'sc' AND scope = $1`, [scope]);
  }
  await reglage('ia.actif', false);
  assert.equal(await lire(cle), null, 'passerelle inactive : rien n’est servi');
  await reglage('ia.actif', true);
  // Moteur sans droit à l'IA : rien servi, même gardé par un autre moteur (contre-audit Conversion).
  const lirePour = async (engine) => (await un(`SELECT growth.ia_cache_lire('sc', $1, $2, 'x.plan') AS s`, [cle, engine])).s;
  await niveau('RET', 1);
  assert.equal(await lirePour('RET'), null, 'moteur au niveau 1');
  assert.equal((await un(`SELECT growth.ia_motif_moteur('sc', 'RET', 'x') AS m`)).m, 'niveau_insuffisant');
  await niveau('RET', 2);
  await db.query(`UPDATE growth.engines SET enabled = false WHERE boutique_id = 'sc' AND code = 'RET'`);
  assert.equal(await lirePour('RET'), null, 'moteur coupé');
  assert.equal((await un(`SELECT growth.ia_motif_moteur('sc', 'RET', 'x') AS m`)).m, 'moteur_inactif');
  await db.query(`UPDATE growth.engines SET enabled = true WHERE boutique_id = 'sc' AND code = 'RET'`);
  assert.deepEqual(await lirePour('RET'), { points: ['x'] }, 'actif au niveau 2 : servi');
  assert.equal(await lirePour('ZZZ'), null, 'moteur Growth inconnu');
  assert.equal((await un(`SELECT growth.ia_motif_moteur('sc', 'BLG', 'blg.plan') AS m`)).m, null);
  await db.query(`UPDATE growth.ia_cache SET cree_le = now() - interval '10 days', expire_le = now() - interval '1 day' WHERE cle = $1`, [cle]);
  assert.equal(await lire(cle), null, 'périmé');
  await ecrire('b'.repeat(64), 0);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.ia_cache`)).n), 0, 'périmé purgé ; 0 jour : rien d’écrit');
  await ecrire(cle, 365);
  assert.equal((await un(`SELECT expire_le <= cree_le + interval '90 days' AS ok FROM growth.ia_cache WHERE cle = $1`, [cle])).ok, true);
  await assert.rejects(ecrire('PAS UNE EMPREINTE', 7), /check/i);
});

test('droits : anon et authenticated ne lisent ni n’appellent rien', async () => {
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`);
    try {
      await assert.rejects(db.query(`SELECT * FROM growth.ia_cache`), /permission denied/);
      await assert.rejects(db.query(`SELECT growth.ia_cache_lire('sc', 'x', 'BLG', 'x')`), /permission denied/);
      await assert.rejects(db.query(`SELECT * FROM growth.ai_usage`), /permission denied/);
      await assert.rejects(db.query(`SELECT * FROM growth.ia_enveloppes`), /permission denied/);
      await assert.rejects(db.query(`SELECT growth.ia_reserver('sc', 'BLG', 'x', 'm', 1, 1, 1)`), /permission denied/);
      await assert.rejects(db.query(`SELECT growth.ia_bilan('sc')`), /permission denied/);
    } finally {
      await db.exec('RESET ROLE');
    }
  }
});

test('retour arrière : refusé s’il y a eu des appels réels ; sur une base neuve, propre et rejouable', async () => {
  const bas = await readFile(resolve(racine, 'supabase/rollback/113_growth_ia_down.sql'), 'utf8');
  const haut = await readFile(resolve(racine, 'supabase/migrations/113_growth_ia.sql'), 'utf8');
  await assert.rejects(db.exec(bas), /appels réels/);
  await db.close();
  db = await base();
  await db.exec(haut);
  await db.query(`SELECT growth.ia_refuser('sc', 'BLG', 'blg.plan', 'cle_absente')`);
  await db.exec(bas);
  assert.equal((await un(`SELECT to_regclass('growth.ai_usage') AS t`)).t, null);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.settings WHERE key LIKE 'ia.%'`)).n), 0);
  await db.exec(haut);
  await db.exec(haut);
  assert.equal(Number((await un(`SELECT count(*) AS n FROM growth.ia_enveloppes`)).n), 4);
  await db.close();
});
