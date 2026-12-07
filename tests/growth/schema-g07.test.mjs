import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { base, fichier, migrations, racine, valeur } from './base-pglite.mjs';

/* Migration 107 (MIE, G07) rejouée sur le schéma historique réel, dans
   un PostgreSQL éphémère (PGlite), sans réseau : tables, droits,
   fonctions d'agrégation sans donnée personnelle, fenêtres de détection,
   vue de contrat M7, rejouabilité et retour arrière. Données fictives. */

const TABLES = ['market_topics', 'market_signal_points', 'trends_imports'];
const VUES = ['market_signals', 'v_opportunites_appro_v1'];
const FONCTIONS = [
  'mie_fenetres(text, date)', 'mie_gsc_semaines(text, date, date)', 'mie_suggestions_semaines(text, date, date)',
  'mie_alertes_semaines(text, date, date)', 'mie_paniers_semaines(text, date, date)',
];

test('MIE : schéma, droits, agrégats, fenêtres, contrat M7, retour arrière', async t => {
  const db = await base();
  t.after(() => db.close());

  await t.test('aucun droit pour anon ni authenticated, RLS partout', async () => {
    for (const objet of [...TABLES, ...VUES]) {
      for (const role of ['anon', 'authenticated']) {
        for (const droit of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
          const r = await valeur(db, `SELECT has_table_privilege($1, $2, $3) AS ok`, [role, 'growth.' + objet, droit]);
          assert.equal(r.ok, false, `${role} a ${droit} sur growth.${objet}`);
        }
      }
      const s = await valeur(db, `SELECT has_table_privilege('service_role', $1, 'SELECT') AS ok`, ['growth.' + objet]);
      assert.equal(s.ok, true, 'service_role lit growth.' + objet);
    }
    for (const t of TABLES) {
      const r = await valeur(db, `SELECT relrowsecurity AS rls FROM pg_class WHERE oid = $1::regclass`, ['growth.' + t]);
      assert.equal(r.rls, true, 'RLS sur ' + t);
    }
    for (const f of FONCTIONS) {
      for (const role of ['anon', 'authenticated', 'public']) {
        const r = await valeur(db, `SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [role, 'growth.' + f]);
        assert.equal(r.ok, false, `${role} exécute growth.${f}`);
      }
    }
    for (const v of VUES) {
      const opt = await valeur(db, `SELECT reloptions FROM pg_class WHERE oid = $1::regclass`, ['growth.' + v]);
      assert.ok((opt.reloptions || []).includes('security_invoker=true'), v + ' en security_invoker');
    }
  });

  await t.test('sources, tâches et réglages neutres, migration rejouable', async () => {
    const src = (await db.query(`SELECT source, configured FROM growth.source_status WHERE source IN ('mie_gsc','suggestions_clients','alertes_stock','paniers_agregats','trends_manuel','trends_api') ORDER BY source`)).rows;
    assert.equal(src.length, 6);
    assert.ok(src.every(s => s.configured === false));
    const jobs = (await db.query(`SELECT code, engine, cadence FROM growth.jobs WHERE code IN ('mie.collecte', 'mie.detection', 'mie.trends_api') ORDER BY code`)).rows;
    assert.deepEqual(jobs, [{ code: 'mie.collecte', engine: 'MIE', cadence: 'daily' }, { code: 'mie.detection', engine: 'MIE', cadence: 'weekly:1' }, { code: 'mie.trends_api', engine: 'MIE', cadence: 'weekly:1' }]);
    await fichier(db, resolve(migrations, '107_growth_marche.sql'));
    const n = await valeur(db, `SELECT count(*)::int AS n FROM growth.settings WHERE key = 'mie.d1_impressions_min'`);
    assert.equal(n.n, 1, 'réglage non doublé au second passage');
    const moteur = await valeur(db, `SELECT level, max_level FROM growth.engines WHERE code = 'MIE'`);
    assert.deepEqual(moteur, { level: 1, max_level: 2 }, 'MIE propose, n’exécute pas');
  });

  // Données fictives : deux produits, une suggestion, des alertes, des paniers, Search Console.
  const p1 = (await valeur(db, `INSERT INTO public.products (name_sv, name_fr, name_en, price) VALUES ('Kalles Kaviar', 'Kalles Kaviar', 'Kalles Kaviar', 6.9) RETURNING id`)).id;
  const p2 = (await valeur(db, `INSERT INTO public.products (name_sv, name_fr, name_en, price) VALUES ('Daim', 'Daim', 'Daim', 4.4) RETURNING id`)).id;

  await t.test('agrégats internes : semaines, filtres, aucune donnée personnelle', async () => {
    await db.query(`INSERT INTO growth.gsc_daily (date, page, query, country, device, clicks, impressions, position) VALUES
      ('2026-11-23', '/a', 'kanelbulle', 'fra', 'MOBILE', 1, 30, 10),
      ('2026-11-24', '/a', 'kanelbulle', 'fra', 'DESKTOP', 0, 10, 20),
      ('2026-11-24', '/a', 'kanelbulle', 'usa', 'DESKTOP', 5, 900, 1),
      ('2026-11-25', '/a', '(autres)', 'fra', 'MOBILE', 3, 400, 5),
      ('2026-11-30', '/a', 'kanelbulle', 'fra', 'MOBILE', 0, 5, NULL)`);
    const g = (await db.query(`SELECT semaine::text, requete, impressions::int, clics::int, position_moyenne::float AS position FROM growth.mie_gsc_semaines('sc', '2026-11-01', '2026-11-30') ORDER BY 1`)).rows;
    assert.deepEqual(g, [
      { semaine: '2026-11-23', requete: 'kanelbulle', impressions: 40, clics: 1, position: 12.5 },
      { semaine: '2026-11-30', requete: 'kanelbulle', impressions: 5, clics: 0, position: null },
    ], 'France seulement, « (autres) » écarté, position pondérée');

    await db.query(`INSERT INTO public.product_suggestions (customer_name, customer_email, product_name, lang, status, created_at)
      VALUES ('Client Fictif', 'fictif@example.test', '  Polkagris ', 'fr', 'new', '2026-11-24T10:00:00Z'),
             ('Autre', 'autre@example.test', 'polkagris', 'sv', 'new', '2026-11-25T10:00:00Z')`);
    const s = (await db.query(`SELECT * FROM growth.mie_suggestions_semaines('sc', '2026-11-01', '2026-11-30')`)).rows;
    assert.equal(s.length, 1);
    assert.deepEqual(Object.keys(s[0]).sort(), ['demandes', 'langue', 'produit', 'semaine'], 'ni nom ni adresse');
    assert.equal(s[0].produit, 'polkagris');
    assert.equal(Number(s[0].demandes), 2);
    assert.ok(!JSON.stringify(s).includes('example.test'));

    await db.query(`INSERT INTO public.stock_alerts (product_id, email, created_at) VALUES ($1, 'a@example.test', '2026-11-24T08:00:00Z'), ($1, 'b@example.test', '2026-11-26T08:00:00Z')`, [p1]);
    const a = (await db.query(`SELECT * FROM growth.mie_alertes_semaines('sc', '2026-11-01', '2026-11-30')`)).rows;
    assert.deepEqual(Object.keys(a[0]).sort(), ['demandes', 'product_id', 'semaine']);
    assert.equal(Number(a[0].demandes), 2);

    await db.query(`INSERT INTO public.paniers_agregats (heure, produit_id, ajouts, retraits, demarres) VALUES
      ('2026-11-24T10:00:00Z', $1, 3, 1, 0), ('2026-11-24T11:00:00Z', $1, 2, 0, 0), ('2026-11-24T11:00:00Z', '', 0, 0, 4)`, [p2]);
    const pa = (await db.query(`SELECT semaine::text, product_id, ajouts::int, retraits::int FROM growth.mie_paniers_semaines('sc', '2026-11-01', '2026-11-30')`)).rows;
    assert.deepEqual(pa, [{ semaine: '2026-11-23', product_id: p2, ajouts: 5, retraits: 1 }], 'la ligne des paniers démarrés est écartée');
  });

  await t.test('points : contraintes, fenêtres de détection, vue de synthèse', async () => {
    await assert.rejects(db.query(`INSERT INTO growth.market_signal_points (source, sujet_cle, sujet_brut, granularite, periode_debut, periode_fin, mesure, valeur)
      VALUES ('gsc', 'Kanelbulle', 'x', 'semaine', '2026-11-23', '2026-11-29', 'impressions', 1)`), /check/i, 'clé non normalisée refusée');
    await assert.rejects(db.query(`INSERT INTO growth.market_signal_points (source, sujet_cle, sujet_brut, granularite, periode_debut, periode_fin, mesure, valeur)
      VALUES ('gsc', 'kanelbulle', 'x', 'semaine', '2026-11-23', '2026-11-29', 'ventes', 1)`), /check/i, 'mesure inconnue refusée');
    const ins = `INSERT INTO growth.market_signal_points (source, sujet_cle, sujet_brut, granularite, periode_debut, periode_fin, mesure, valeur, intention)
                 VALUES ('gsc', 'kanelbulle', 'kanelbulle', 'semaine', $1::date, $1::date + 6, 'impressions', $2, 'popularite')`;
    // ref = 2026-11-29 : d4 = 4 dernières semaines, p4 = 4 précédentes, a4 = mêmes semaines un an plus tôt.
    for (const [d, v] of [['2026-11-23', 40], ['2026-11-16', 30], ['2026-11-09', 20], ['2026-11-02', 10],
      ['2026-10-26', 5], ['2026-10-19', 5], ['2026-10-12', 5], ['2026-10-05', 5], ['2025-11-24', 8], ['2025-11-03', 2]]) {
      await db.query(ins, [d, v]);
    }
    const f = await valeur(db, `SELECT * FROM growth.mie_fenetres('sc', '2026-11-29') WHERE sujet_cle = 'kanelbulle'`);
    assert.equal(Number(f.d4), 100);
    assert.equal(Number(f.p4), 20);
    assert.equal(Number(f.a4), 10);
    assert.equal(f.n_a4, 2);
    assert.equal(Number(f.s13), 120 + 0, 'les 91 derniers jours : 100 + 20');
    assert.equal(f.premiere.toISOString().slice(0, 10), '2025-11-03');
    const s = await valeur(db, `SELECT valeur::int AS v, periode_debut::text AS d FROM growth.market_signals WHERE sujet_cle = 'kanelbulle'`);
    assert.deepEqual(s, { v: 40, d: '2026-11-23' }, 'dernier point connu');
  });

  await t.test('contrat M7 : identifiant stable, colonnes figées, opportunités MIE ouvertes seulement', async () => {
    await db.query(`INSERT INTO growth.market_topics (cle, libelle, type, product_id, catalog_match) VALUES ('kalle kaviar', 'Kalles Kaviar', 'produit', $1, 'masque')`, [p1]);
    const signals = { cle: 'kalle kaviar', sujet: 'Kalles Kaviar', sources: ['alertes_stock', 'gsc'], intention: 'achat',
      demande: { niveau: 'fort' }, catalogue: { correspondance: 'masque' }, action_recommandee: 'Réapprovisionner',
      rentabilite: { unites_90j: 4, marge_unitaire_eur: 3, origine_marge: 'prix et coût de la fiche' }, verifie_le: '2026-12-07T05:30:00Z' };
    const ins = `INSERT INTO growth.opportunities (engine, type, subject_type, subject_ref, dedupe_key, title, signals, confidence, status)
                 VALUES ($1, $2, 'product', $3, $4, 'x', $5::jsonb, 0.6, $6)`;
    await db.query(ins, ['MIE', 'mie.reassort', p1, 'mie:kalle kaviar', JSON.stringify(signals), 'new']);
    await db.query(ins, ['MIE', 'mie.contenu', null, 'mie:semla', JSON.stringify({ ...signals, cle: 'semla' }), 'new']);
    await db.query(ins, ['PIE', 'pie.rupture', p1, 'pie:x', JSON.stringify(signals), 'new']);
    await db.query(ins, ['MIE', 'mie.progression', null, 'mie:daim', JSON.stringify({ ...signals, cle: 'daim' }), 'dismissed']);
    const v = (await db.query(`SELECT * FROM growth.v_opportunites_appro_v1`)).rows;
    assert.equal(v.length, 1, 'contenu, autres moteurs et opportunités fermées exclus');
    const o = v[0];
    assert.equal(o.opportunite_id, (await valeur(db, `SELECT md5('mie:kalle kaviar')::uuid AS id`)).id);
    assert.equal(o.version_contrat, 1);
    assert.equal(o.type, 'reassort');
    assert.equal(o.product_id, p1);
    assert.equal(Number(o.volume_unites_90j), 4);
    assert.equal(Number(o.volume_bas), 2);
    assert.equal(Number(o.volume_haut), 8);
    assert.deepEqual(o.sources, ['alertes_stock', 'gsc']);
    assert.equal(o.date_limite_stock, null);
    assert.deepEqual(Object.keys(o), ['opportunite_id', 'opportunite_cle', 'version_contrat', 'boutique_id', 'type', 'sujet', 'product_id', 'gtin',
      'correspondance_catalogue', 'demande_niveau', 'volume_unites_90j', 'volume_bas', 'volume_haut', 'volume_unite', 'confiance', 'sources',
      'intention', 'marge_unitaire_estimee_eur', 'origine_marge', 'action_recommandee', 'verifie_le', 'expire_le', 'date_limite_stock', 'saison_pic']);

    // Contre-revue Growth du 07/12 : une valeur non numérique ne casse plus toute la vue.
    await db.query(ins, ['MIE', 'mie.reassort', null, 'mie:valeur texte',
      JSON.stringify({ ...signals, cle: 'valeur texte', rentabilite: { unites_90j: 'beaucoup', marge_unitaire_eur: 'n/a' } }), 'new']);
    await db.query(ins, ['MIE', 'mie.reassort', null, 'mie:negatif',
      JSON.stringify({ ...signals, cle: 'negatif', rentabilite: { unites_90j: -2.5, marge_unitaire_eur: '1.25' } }), 'new']);
    const v2 = (await db.query(`SELECT opportunite_cle, volume_unites_90j, volume_bas, marge_unitaire_estimee_eur FROM growth.v_opportunites_appro_v1 ORDER BY opportunite_cle`)).rows;
    assert.equal(v2.length, 3, 'la vue reste lisible');
    const texte = v2.find(r => r.opportunite_cle === 'mie:valeur texte');
    assert.equal(texte.volume_unites_90j, null);
    assert.equal(texte.volume_bas, null);
    assert.equal(texte.marge_unitaire_estimee_eur, null, 'non numérique → manquant, jamais 0');
    const neg = v2.find(r => r.opportunite_cle === 'mie:negatif');
    assert.equal(Number(neg.volume_unites_90j), -2.5);
    assert.equal(Number(neg.marge_unitaire_estimee_eur), 1.25);
    await db.query(`DELETE FROM growth.opportunities WHERE dedupe_key IN ('mie:valeur texte', 'mie:negatif')`);
  });

  await t.test('tâches MIE créées désactivées (activation après un premier passage manuel)', async () => {
    const j = (await db.query(`SELECT code, enabled FROM growth.jobs WHERE code IN ('mie.collecte', 'mie.detection', 'mie.trends_api') ORDER BY code`)).rows;
    assert.deepEqual(j, [{ code: 'mie.collecte', enabled: false }, { code: 'mie.detection', enabled: false }, { code: 'mie.trends_api', enabled: false }]);
  });

  await t.test('retour arrière puis réapplication', async () => {
    await fichier(db, resolve(racine, 'supabase/rollback/107_growth_marche_down.sql'));
    for (const o of [...TABLES, ...VUES]) {
      const r = await valeur(db, `SELECT to_regclass($1) AS r`, ['growth.' + o]);
      assert.equal(r.r, null, o + ' supprimé');
    }
    const j = await valeur(db, `SELECT count(*)::int AS n FROM growth.jobs WHERE code IN ('mie.collecte', 'mie.detection', 'mie.trends_api')`);
    assert.equal(j.n, 0);
    const opp = await valeur(db, `SELECT count(*)::int AS n FROM growth.opportunities WHERE engine = 'MIE'`);
    assert.equal(opp.n, 3, 'l’historique de la file est conservé');
    const gsc = await valeur(db, `SELECT count(*)::int AS n FROM growth.gsc_daily`);
    assert.equal(gsc.n, 5, 'données sources intactes');
    await fichier(db, resolve(migrations, '107_growth_marche.sql'));
    const r = await valeur(db, `SELECT to_regclass('growth.market_signal_points') AS r`);
    assert.ok(r.r, 'réappliquée');
  });
});
