import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { base, fichier, migrations, racine, revenirA, valeur } from './base-pglite.mjs';

/* Migration 116 (MIE M2, saisons) rejouée après 107 dans un PostgreSQL
   éphémère (PGlite), sans réseau : calendrier, profils, droits, contrat
   M7 étendu au type « saison », rejouabilité et retour arrière vers la
   vue de 107. Données fictives ; les fêtes viennent du calendrier calculé. */

const require = createRequire(import.meta.url);
const { chargerTs } = require('./charger-ts.cjs');
const cal = chargerTs('src/lib/growth/marche/calendrier.ts');
const TABLES = ['calendar_events', 'seasonal_profiles'];

test('MIE M2 : calendrier, profils, contrat M7 saison, retour arrière', async t => {
  const db = await base();
  t.after(() => db.close());
  await revenirA(db, 116);
  // revenirA ne rejoue que les retours arrière numérotés : la migration datée
  // de la synthèse MIE (tâche mie.synthese, postérieure à 116) se retire ici.
  await fichier(db, resolve(racine, 'supabase/rollback/20261207220000_conversion_mie_synthese_down.sql'));

  await t.test('aucun droit pour anon ni authenticated, RLS, contrat M7 protégé', async () => {
    for (const objet of [...TABLES, 'v_opportunites_appro_v1']) {
      for (const role of ['anon', 'authenticated']) {
        for (const droit of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
          const r = await valeur(db, `SELECT has_table_privilege($1, $2, $3) AS ok`, [role, 'growth.' + objet, droit]);
          assert.equal(r.ok, false, `${role} a ${droit} sur growth.${objet}`);
        }
      }
      const s = await valeur(db, `SELECT has_table_privilege('service_role', $1, 'SELECT') AS ok`, ['growth.' + objet]);
      assert.equal(s.ok, true);
    }
    for (const tb of TABLES) {
      const r = await valeur(db, `SELECT relrowsecurity AS rls FROM pg_class WHERE oid = $1::regclass`, ['growth.' + tb]);
      assert.equal(r.rls, true, 'RLS sur ' + tb);
    }
    const opt = await valeur(db, `SELECT reloptions FROM pg_class WHERE oid = 'growth.v_opportunites_appro_v1'::regclass`);
    assert.ok(opt.reloptions.includes('security_invoker=true'));
  });

  await t.test('sources, tâches et réglages ; migration rejouable', async () => {
    const src = (await db.query(`SELECT source, configured FROM growth.source_status WHERE source IN ('wikipedia_vues', 'calendrier') ORDER BY source`)).rows;
    assert.deepEqual(src, [{ source: 'calendrier', configured: false }, { source: 'wikipedia_vues', configured: false }]);
    const jobs = (await db.query(`SELECT code, cadence, priority FROM growth.jobs WHERE code IN ('mie.calendrier', 'mie.wikipedia', 'mie.detection') ORDER BY priority`)).rows;
    assert.deepEqual(jobs.map(j => j.code), ['mie.calendrier', 'mie.wikipedia', 'mie.detection'], 'Wikipedia avant la détection');
    const actives = await valeur(db, `SELECT count(*)::int AS n FROM growth.jobs WHERE engine = 'MIE' AND enabled`);
    assert.equal(actives.n, 0, 'tâches MIE créées désactivées');
    assert.equal(jobs[0].cadence, 'monthly:1');
    // Plage de l'orchestrateur réservée à la MIE : 340–399 (SUP 400–499 passe après).
    const hors = (await db.query(`SELECT code, priority FROM growth.jobs WHERE engine = 'MIE' AND priority NOT BETWEEN 340 AND 399`)).rows;
    assert.deepEqual(hors, [], 'toutes les tâches MIE dans 340–399');
    const sup = await valeur(db, `SELECT count(*)::int AS n FROM growth.jobs WHERE engine = 'MIE' AND priority >= 400`);
    assert.equal(sup.n, 0);
    const art = await valeur(db, `SELECT value FROM growth.settings WHERE key = 'mie.wikipedia_articles'`);
    assert.equal(art.value.kanelbulle, 'Kanelbulle');
    assert.equal(art.value.pepparkakor, 'Pain d\'épices');
    await fichier(db, resolve(migrations, '116_growth_saisons.sql'));
    const n = await valeur(db, `SELECT count(*)::int AS n FROM growth.jobs WHERE code = 'mie.wikipedia'`);
    assert.equal(n.n, 1, 'aucun doublon au second passage');
  });

  await t.test('calendrier calculé : toutes les fêtes passent les contraintes', async () => {
    const evts = [...cal.evenementsAnnee(2026), ...cal.evenementsAnnee(2027)];
    for (const e of evts) {
      await db.query(`INSERT INTO growth.calendar_events (code, year, date_debut, date_pic, name_fr, name_sv, name_en, marche, lead_days, sujets, products_tags, content_angles)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb)`,
        [e.code, e.year, e.date_debut, e.date_pic, e.name_fr, e.name_sv, e.name_en, e.marche, e.lead_days, e.sujets, e.products_tags, JSON.stringify(e.content_angles)]);
    }
    const c = await valeur(db, `SELECT count(*)::int AS n FROM growth.calendar_events`);
    assert.equal(c.n, evts.length);
    await assert.rejects(db.query(`INSERT INTO growth.calendar_events (code, year, date_debut, date_pic, name_fr, marche, lead_days) VALUES ('lucia', 2026, '2026-11-29', '2026-12-13', 'Doublon', 'SE', 35)`), /unique|duplicate/i);
    await assert.rejects(db.query(`INSERT INTO growth.calendar_events (code, year, date_debut, date_pic, name_fr, marche, lead_days) VALUES ('x', 2028, '2028-12-14', '2028-12-13', 'x', 'SE', 5)`), /check/i, 'début après le pic');
    await assert.rejects(db.query(`INSERT INTO growth.calendar_events (code, year, date_debut, date_pic, name_fr, marche, lead_days) VALUES ('Lucia', 2028, '2028-12-01', '2028-12-13', 'x', 'SE', 5)`), /check/i, 'code non normalisé');
    await assert.rejects(db.query(`INSERT INTO growth.calendar_events (code, year, date_debut, date_pic, name_fr, marche, lead_days) VALUES ('x', 2028, '2028-12-01', '2028-12-13', 'x', 'DE', 5)`), /check/i, 'marché inconnu');
  });

  await t.test('profils : 52 coefficients exactement, une ligne par sujet', async () => {
    const c52 = Array.from({ length: 52 }, (_, i) => (i === 49 ? 3 : 1));
    const ins = `INSERT INTO growth.seasonal_profiles (sujet_cle, source, mesure, coefficients, annees_observees, semaines_observees, semaine_pic, coefficient_pic, confiance, sources_examinees)
                 VALUES ($1, 'wikipedia_vues', 'pages_vues', $2::numeric[], 3, 156, 50, 3, 'forte', '{wikipedia_vues}')`;
    await db.query(ins, ['lussekatt', c52]);
    await assert.rejects(db.query(ins, ['lussekatt', c52]), /duplicate|unique/i);
    await assert.rejects(db.query(ins, ['semla', c52.slice(1)]), /check/i, '51 coefficients refusés');
    await assert.rejects(db.query(ins, ['Semla', c52]), /check/i, 'clé non normalisée');
  });

  await t.test('contrat M7 : type saison, date limite de stock, produit par sujet_cle', async () => {
    const p = (await valeur(db, `INSERT INTO public.products (name_sv, name_fr, name_en, price) VALUES ('Daim', 'Daim', 'Daim', 4.4) RETURNING id`)).id;
    await db.query(`INSERT INTO growth.market_topics (cle, libelle, type, product_id, catalog_match) VALUES ('daim', 'Daim', 'produit', $1, 'oui')`, [p]);
    const base = { sources: ['calendrier'], intention: 'culturel', demande: { niveau: 'inconnu' }, rentabilite: { unites_90j: 0, marge_unitaire_eur: null, origine_marge: 'inconnue' }, action_recommandee: 'Préparer', verifie_le: '2026-12-07T05:30:00Z' };
    const ins = `INSERT INTO growth.opportunities (engine, type, subject_type, subject_ref, dedupe_key, title, signals, confidence, status)
                 VALUES ('MIE', 'mie.saison', $1, $2, $3, 'x', $4::jsonb, 0.4, 'new')`;
    await db.query(ins, ['event', 'lucia:2026', 'mie:saison lucia 2026', JSON.stringify({ ...base, cle: 'saison lucia 2026', sujet: 'Sainte-Lucie',
      saison: { code: 'lucia', annee: 2026, date_pic: '2026-12-13', date_limite_stock: '2026-11-26', derniere_tournee: '2026-11-05' } })]);
    await db.query(ins, ['product', p, 'mie:saison daim', JSON.stringify({ ...base, cle: 'saison daim', sujet_cle: 'daim', sujet: 'Daim',
      saison: { date_pic: '2027-01-18', date_limite_stock: '2027-01-15' } })]);
    const v = (await db.query(`SELECT opportunite_id, type, sujet, product_id, date_limite_stock::text, saison_pic::text, version_contrat FROM growth.v_opportunites_appro_v1 WHERE type = 'saison' ORDER BY saison_pic`)).rows;
    assert.equal(v.length, 2);
    assert.deepEqual(v[0], { opportunite_id: (await valeur(db, `SELECT md5('mie:saison lucia 2026')::uuid AS id`)).id, type: 'saison', sujet: 'Sainte-Lucie',
      product_id: null, date_limite_stock: '2026-11-26', saison_pic: '2026-12-13', version_contrat: 1 });
    assert.equal(v[1].product_id, p, 'produit lu par sujet_cle');
    assert.equal(v[1].date_limite_stock, '2027-01-15');
    const cols = (await db.query(`SELECT * FROM growth.v_opportunites_appro_v1 LIMIT 1`)).fields.map(f => f.name);
    assert.deepEqual(cols, ['opportunite_id', 'opportunite_cle', 'version_contrat', 'boutique_id', 'type', 'sujet', 'product_id', 'gtin',
      'correspondance_catalogue', 'demande_niveau', 'volume_unites_90j', 'volume_bas', 'volume_haut', 'volume_unite', 'confiance', 'sources',
      'intention', 'marge_unitaire_estimee_eur', 'origine_marge', 'action_recommandee', 'verifie_le', 'expire_le', 'date_limite_stock', 'saison_pic'],
      'colonnes du contrat v1 inchangées');
  });

  await t.test('retour arrière vers 107 puis réapplication', async () => {
    await fichier(db, resolve(racine, 'supabase/rollback/116_growth_saisons_down.sql'));
    for (const tb of TABLES) {
      const r = await valeur(db, `SELECT to_regclass($1) AS r`, ['growth.' + tb]);
      assert.equal(r.r, null, tb + ' supprimée');
    }
    const v = await valeur(db, `SELECT count(*)::int AS n FROM growth.v_opportunites_appro_v1`);
    assert.equal(v.n, 0, 'vue de 107 : le type saison n’y est plus');
    const j = (await db.query(`SELECT code FROM growth.jobs WHERE code LIKE 'mie.%' ORDER BY code`)).rows.map(r => r.code);
    assert.deepEqual(j, ['mie.collecte', 'mie.detection', 'mie.trends_api'], 'tâches de 107 conservées');
    const opp = await valeur(db, `SELECT count(*)::int AS n FROM growth.opportunities WHERE type = 'mie.saison'`);
    assert.equal(opp.n, 2, 'historique de la file conservé');
    const priv = await valeur(db, `SELECT has_table_privilege('anon', 'growth.v_opportunites_appro_v1', 'SELECT') AS ok`);
    assert.equal(priv.ok, false);
    await fichier(db, resolve(migrations, '116_growth_saisons.sql'));
    const r = await valeur(db, `SELECT count(*)::int AS n FROM growth.v_opportunites_appro_v1 WHERE type = 'saison'`);
    assert.equal(r.n, 2, 'réappliquée');
  });
});
