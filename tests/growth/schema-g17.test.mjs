import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { base, fichier, migrations, racine, revenirA, valeur } from './base-pglite.mjs';

/* Migration 117 (MIE M3, concurrence) rejouée après 107 et 116 dans un
   PostgreSQL éphémère (PGlite), sans réseau : droits, liste proposée non
   validée, garde-fou de collecte automatique, historique des relevés,
   dernière observation, contrat M7 étendu, rejouabilité et retour arrière
   vers la vue de 116. Données fictives (prix inventés). */

const TABLES = ['competitors', 'competitor_imports', 'competitor_observations'];
const REGLAGES = ['mie.concurrence_jours', 'mie.d4_concurrents_min', 'mie.d7_conservation_min_mois', 'mie.d8_ecart_pct', 'mie.d8_marge_min_pct'];
const OBS = `INSERT INTO growth.competitor_observations (competitor_code, observe_le, type, sujet_cle, libelle, prix_eur, origine)
             VALUES ($1, $2, $3, $4, $5, $6, 'manuel')`;

test('MIE M3 : concurrents, relevés, contrat M7, retour arrière', async t => {
  const db = await base();
  t.after(() => db.close());
  await revenirA(db, 117);

  await t.test('aucun droit pour anon ni authenticated, RLS, vues protégées', async () => {
    for (const objet of [...TABLES, 'v_concurrence_derniere', 'v_opportunites_appro_v1']) {
      for (const role of ['anon', 'authenticated']) {
        for (const droit of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
          const r = await valeur(db, `SELECT has_table_privilege($1, $2, $3) AS ok`, [role, 'growth.' + objet, droit]);
          assert.equal(r.ok, false, `${role} a ${droit} sur growth.${objet}`);
        }
      }
      const s = await valeur(db, `SELECT has_table_privilege('service_role', $1, 'SELECT') AS ok`, ['growth.' + objet]);
      assert.equal(s.ok, true, 'service_role lit growth.' + objet);
    }
    for (const tb of TABLES) {
      const r = await valeur(db, `SELECT relrowsecurity AS rls FROM pg_class WHERE oid = $1::regclass`, ['growth.' + tb]);
      assert.equal(r.rls, true, 'RLS sur ' + tb);
    }
    for (const v of ['v_concurrence_derniere', 'v_opportunites_appro_v1']) {
      const opt = await valeur(db, `SELECT reloptions FROM pg_class WHERE oid = $1::regclass`, ['growth.' + v]);
      assert.ok(opt.reloptions.includes('security_invoker=true'), v + ' en security_invoker');
    }
  });

  await t.test('liste proposée non validée, collecte manuelle ; migration rejouable', async () => {
    const c = (await db.query(`SELECT code, role, valide, collecte, collecte_auto_statut FROM growth.competitors ORDER BY code`)).rows;
    assert.deepEqual(c.map(x => x.code), ['ikea_fr', 'nordic_temptations', 'onfos', 'sweets_by_svea', 'willys']);
    assert.ok(c.every(x => x.valide === false), 'aucun concurrent validé d’office');
    assert.ok(c.every(x => x.collecte === 'manuel'), 'aucune collecte automatique');
    assert.equal(c.find(x => x.code === 'nordic_temptations').collecte_auto_statut, 'interdite');
    assert.equal(c.find(x => x.code === 'willys').role, 'enseigne_suedoise');
    const src = (await db.query(`SELECT source, configured FROM growth.source_status WHERE source IN ('concurrents', 'nouveautes_suede') ORDER BY source`)).rows;
    assert.deepEqual(src, [{ source: 'concurrents', configured: false }, { source: 'nouveautes_suede', configured: false }]);
    const reg = (await db.query(`SELECT key, value FROM growth.settings WHERE key = ANY($1) ORDER BY key`, [REGLAGES])).rows;
    assert.deepEqual(Object.fromEntries(reg.map(r => [r.key, r.value])), {
      'mie.concurrence_jours': 90, 'mie.d4_concurrents_min': 2, 'mie.d7_conservation_min_mois': 6, 'mie.d8_ecart_pct': 15, 'mie.d8_marge_min_pct': 25,
    });
    await db.query(`UPDATE growth.competitors SET positionnement = 'note du titulaire' WHERE code = 'onfos'`);
    await fichier(db, resolve(migrations, '117_growth_concurrence.sql'));
    const n = await valeur(db, `SELECT count(*)::int AS n FROM growth.competitors`);
    assert.equal(n.n, 5, 'aucun doublon au second passage');
    const p = await valeur(db, `SELECT positionnement FROM growth.competitors WHERE code = 'onfos'`);
    assert.equal(p.positionnement, 'note du titulaire', 'une ligne modifiée n’est pas réécrite');
  });

  await t.test('garde-fous : collecte automatique, validation, relevés', async () => {
    await assert.rejects(db.query(`UPDATE growth.competitors SET collecte = 'auto' WHERE code = 'sweets_by_svea'`), /check/i,
      'collecte automatique sans site relu et autorisé');
    await assert.rejects(db.query(`UPDATE growth.competitors SET collecte = 'auto' WHERE code = 'nordic_temptations'`), /check/i,
      'collecte automatique sur un site interdit');
    await assert.rejects(db.query(`UPDATE growth.competitors SET valide = true WHERE code = 'onfos'`), /check/i, 'validation sans auteur ni date');
    await db.query(`UPDATE growth.competitors SET valide = true, valide_par = 'admin-test', valide_le = now() WHERE code IN ('sweets_by_svea', 'onfos')`);

    await db.query(OBS, ['sweets_by_svea', '2026-11-20', 'produit', 'daim', 'Daim 28 g', 1.2]);
    await assert.rejects(db.query(OBS, ['sweets_by_svea', '2026-11-20', 'produit', 'daim', 'Daim (doublon)', 1.3]), /unique|duplicate/i,
      'un relevé par concurrent, jour, type et sujet');
    await assert.rejects(db.query(OBS, ['inconnu', '2026-11-20', 'produit', 'daim', 'Daim', 1]), /foreign key|violates/i, 'concurrent inconnu');
    await assert.rejects(db.query(OBS, ['onfos', '2026-11-20', 'produit', null, 'Sans sujet', 1]), /check/i, 'produit sans sujet');
    await assert.rejects(db.query(OBS, ['onfos', '2026-11-20', 'produit', 'Daim', 'Daim', 1]), /check/i, 'sujet non normalisé');
    await assert.rejects(db.query(OBS, ['onfos', '2026-11-20', 'produit', 'daim', 'Daim', -1]), /check/i, 'prix négatif');
    await assert.rejects(db.query(`INSERT INTO growth.competitor_observations (competitor_code, observe_le, type, sujet_cle, libelle, origine)
      VALUES ('onfos', current_date + 5, 'produit', 'daim', 'Daim', 'manuel')`), /check/i, 'date dans le futur');
    await assert.rejects(db.query(`INSERT INTO growth.competitor_observations (competitor_code, observe_le, type, sujet_cle, libelle, url, origine)
      VALUES ('onfos', '2026-11-20', 'produit', 'daim', 'Daim', 'http://onfos.de/daim', 'manuel')`), /check/i, 'adresse non https');
    await assert.rejects(db.query(`INSERT INTO growth.competitor_observations (competitor_code, observe_le, type, sujet_cle, libelle, gtin, origine)
      VALUES ('onfos', '2026-11-20', 'produit', 'daim', 'Daim', '12AB', 'manuel')`), /check/i, 'GTIN invalide');

    const liv = `INSERT INTO growth.competitor_observations (competitor_code, observe_le, type, libelle, seuil_livraison_eur, frais_livraison_eur, origine)
                 VALUES ('onfos', '2026-11-20', 'livraison', 'Livraison France', $1, $2, 'csv')`;
    await db.query(liv, [79, 9.9]);
    await assert.rejects(db.query(liv, [59, 7.9]), /unique|duplicate/i, 'une ligne livraison par jour (sujet vide)');
    const k = await valeur(db, `SELECT sujet_cle, sujet_cle_k FROM growth.competitor_observations WHERE type = 'livraison'`);
    assert.deepEqual(k, { sujet_cle: null, sujet_cle_k: '' });
  });

  await t.test('historique conservé, la vue rend le dernier relevé', async () => {
    await db.query(OBS, ['sweets_by_svea', '2026-12-04', 'produit', 'daim', 'Daim 28 g', 1.4]);
    await db.query(OBS, ['sweets_by_svea', '2026-12-04', 'promotion', 'daim', 'Daim -20 %', 1.12]);
    await db.query(OBS, ['nordic_temptations', '2026-12-01', 'produit', 'daim', 'Daim', 1.5]);
    const h = (await db.query(`SELECT observe_le::text AS d, prix_eur::text AS p FROM growth.competitor_observations
                               WHERE competitor_code = 'sweets_by_svea' AND type = 'produit' AND sujet_cle = 'daim' ORDER BY observe_le`)).rows;
    assert.deepEqual(h, [{ d: '2026-11-20', p: '1.20' }, { d: '2026-12-04', p: '1.40' }], 'les deux jours restent');
    const v = (await db.query(`SELECT competitor_code, type, observe_le::text AS d, prix_eur::text AS p, valide
                               FROM growth.v_concurrence_derniere WHERE sujet_cle = 'daim' ORDER BY competitor_code, type`)).rows;
    assert.deepEqual(v, [
      { competitor_code: 'nordic_temptations', type: 'produit', d: '2026-12-01', p: '1.50', valide: false },
      { competitor_code: 'sweets_by_svea', type: 'produit', d: '2026-12-04', p: '1.40', valide: true },
      { competitor_code: 'sweets_by_svea', type: 'promotion', d: '2026-12-04', p: '1.12', valide: true },
    ], 'une ligne par concurrent, type et sujet ; le concurrent non validé est signalé, pas masqué');
    const liv = await valeur(db, `SELECT seuil_livraison_eur::text AS s FROM growth.v_concurrence_derniere WHERE competitor_code = 'onfos' AND type = 'livraison'`);
    assert.equal(liv.s, '79.00');
  });

  await t.test('imports : empreinte unique, lien retiré si l’import disparaît', async () => {
    const emp = 'a'.repeat(64);
    const id = (await valeur(db, `INSERT INTO growth.competitor_imports (empreinte, fichier, lignes, importe_par) VALUES ($1, 'releves.csv', 1, 'admin-test') RETURNING id`, [emp])).id;
    await assert.rejects(db.query(`INSERT INTO growth.competitor_imports (empreinte, lignes, importe_par) VALUES ($1, 1, 'admin-test')`, [emp]), /unique|duplicate/i);
    await assert.rejects(db.query(`INSERT INTO growth.competitor_imports (empreinte, lignes, importe_par) VALUES ('xyz', 1, 'admin-test')`), /check/i);
    await db.query(`INSERT INTO growth.competitor_observations (competitor_code, observe_le, type, sujet_cle, libelle, prix_eur, origine, import_id)
                    VALUES ('onfos', '2026-12-02', 'produit', 'kexchoklad', 'Kexchoklad', 1.9, 'csv', $1)`, [id]);
    await db.query(`DELETE FROM growth.competitor_imports WHERE id = $1`, [id]);
    const o = await valeur(db, `SELECT import_id FROM growth.competitor_observations WHERE sujet_cle = 'kexchoklad'`);
    assert.equal(o.import_id, null, 'le relevé reste, sans lien');
  });

  await t.test('contrat M7 : écart de concurrence et nouveauté suédoise, jamais le prix', async () => {
    const p = (await valeur(db, `INSERT INTO public.products (name_sv, name_fr, name_en, price) VALUES ('Daim', 'Daim', 'Daim', 6.9) RETURNING id`)).id;
    await db.query(`INSERT INTO growth.market_topics (cle, libelle, type, product_id, catalog_match) VALUES ('daim', 'Daim', 'produit', $1, 'oui')`, [p]);
    const commun = { intention: 'achat', demande: { niveau: 'inconnu' }, rentabilite: { unites_90j: 0, marge_unitaire_eur: null, origine_marge: 'inconnue' },
      action_recommandee: 'Étudier', verifie_le: '2026-12-07T05:30:00Z' };
    const ins = `INSERT INTO growth.opportunities (engine, type, subject_type, subject_ref, dedupe_key, title, signals, confidence, status)
                 VALUES ('MIE', $1, 'product', $2, $3, 'x', $4::jsonb, $5, 'new')`;
    await db.query(ins, ['mie.ecart_concurrence', 'ahlgrens bilar', 'mie:concurrence ahlgrens bilar',
      JSON.stringify({ ...commun, cle: 'concurrence ahlgrens bilar', sujet_cle: 'ahlgrens bilar', sujet: 'Ahlgrens bilar', sources: ['concurrents'],
        catalogue: { correspondance: 'non' } }), 0.6]);
    await db.query(ins, ['mie.nouveaute_suede', 'marabou mint', 'mie:nouveaute marabou mint',
      JSON.stringify({ ...commun, cle: 'nouveaute marabou mint', sujet_cle: 'marabou mint', sujet: 'Marabou Mint', sources: ['nouveautes_suede'],
        catalogue: { correspondance: 'non' } }), 0.4]);
    await db.query(ins, ['mie.ecart_prix', p, 'mie:prix daim',
      JSON.stringify({ ...commun, cle: 'prix daim', sujet_cle: 'daim', sujet: 'Daim', sources: ['concurrents'], catalogue: { correspondance: 'oui' } }), 0.8]);
    const v = (await db.query(`SELECT opportunite_id, type, sujet, product_id, correspondance_catalogue, sources, version_contrat
                               FROM growth.v_opportunites_appro_v1 ORDER BY type`)).rows;
    assert.deepEqual(v.map(x => x.type), ['ecart_concurrence', 'nouveaute_suede'], 'la proposition de prix reste hors du contrat appro');
    assert.equal(v[0].opportunite_id, (await valeur(db, `SELECT md5('mie:concurrence ahlgrens bilar')::uuid AS id`)).id);
    assert.deepEqual(v[0].sources, ['concurrents']);
    assert.equal(v[1].correspondance_catalogue, 'non');
    assert.equal(v[1].version_contrat, 1);
    const cols = (await db.query(`SELECT * FROM growth.v_opportunites_appro_v1 LIMIT 1`)).fields.map(f => f.name);
    assert.deepEqual(cols, ['opportunite_id', 'opportunite_cle', 'version_contrat', 'boutique_id', 'type', 'sujet', 'product_id', 'gtin',
      'correspondance_catalogue', 'demande_niveau', 'volume_unites_90j', 'volume_bas', 'volume_haut', 'volume_unite', 'confiance', 'sources',
      'intention', 'marge_unitaire_estimee_eur', 'origine_marge', 'action_recommandee', 'verifie_le', 'expire_le', 'date_limite_stock', 'saison_pic'],
      'colonnes du contrat v1 inchangées');
  });

  await t.test('retour arrière vers 116 puis réapplication', async () => {
    await fichier(db, resolve(racine, 'supabase/rollback/117_growth_concurrence_down.sql'));
    for (const objet of [...TABLES, 'v_concurrence_derniere']) {
      const r = await valeur(db, `SELECT to_regclass($1) AS r`, ['growth.' + objet]);
      assert.equal(r.r, null, objet + ' supprimé');
    }
    const v = await valeur(db, `SELECT count(*)::int AS n FROM growth.v_opportunites_appro_v1`);
    assert.equal(v.n, 0, 'vue de 116 : les types M3 n’y sont plus');
    const def = await valeur(db, `SELECT pg_get_viewdef('growth.v_opportunites_appro_v1'::regclass) AS d`);
    assert.match(def.d, /mie\.saison/, 'le type saison de 116 reste');
    const src = await valeur(db, `SELECT count(*)::int AS n FROM growth.source_status WHERE source IN ('concurrents', 'nouveautes_suede')`);
    assert.equal(src.n, 0);
    const reg = await valeur(db, `SELECT count(*)::int AS n FROM growth.settings WHERE key = ANY($1)`, [REGLAGES]);
    assert.equal(reg.n, 0);
    const opp = await valeur(db, `SELECT count(*)::int AS n FROM growth.opportunities WHERE type IN ('mie.ecart_concurrence', 'mie.nouveaute_suede', 'mie.ecart_prix')`);
    assert.equal(opp.n, 3, 'historique de la file conservé');
    const priv = await valeur(db, `SELECT has_table_privilege('anon', 'growth.v_opportunites_appro_v1', 'SELECT') AS ok`);
    assert.equal(priv.ok, false);
    const cal = await valeur(db, `SELECT to_regclass('growth.calendar_events') AS r`);
    assert.notEqual(cal.r, null, 'les tables de 116 restent');
    await fichier(db, resolve(migrations, '117_growth_concurrence.sql'));
    const r = await valeur(db, `SELECT count(*)::int AS n FROM growth.v_opportunites_appro_v1`);
    assert.equal(r.n, 2, 'réappliquée');
    const c = await valeur(db, `SELECT count(*)::int AS n FROM growth.competitors WHERE valide`);
    assert.equal(c.n, 0, 'après réapplication, la liste repart non validée');
  });
});
