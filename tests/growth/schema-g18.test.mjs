import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { base, fichier, migrations, racine, revenirA, valeur } from './base-pglite.mjs';

/* Migration 118 (MIE, veille concurrentielle) dans un PostgreSQL éphémère
   (PGlite), sans réseau : droits, verdicts posés une fois, garde-fou de
   collecte automatique, pages suivies, candidats, prix au kilo, événements
   (fenêtres SQL), économie par produit (avec et sans la vue Supply),
   contrats M7 et marketing, positions, rapports, retour arrière vers 117
   et réapplication. Données fictives (prix et commandes inventés). */

const TABLES = ['competitor_cibles', 'competitor_candidates', 'concurrence_positions', 'rapports_concurrence'];
const VUES = ['v_concurrence_derniere', 'v_concurrence_evenements_v1', 'v_opportunites_appro_v1', 'v_opportunites_marketing_v1'];
const REGLAGES = {
  'mie.veille_jours': 30, 'mie.veille_variation_pct': 3, 'mie.veille_pages_max_jour': 30, 'mie.veille_budget_s': 60,
  'mie.veille_hausse_ecart_pct': 10, 'mie.veille_hausse_max_pct': 8, 'mie.veille_sous_mediane_pct': 3, 'mie.veille_rupture_min': 2,
  'mie.veille_c06_lignes_min': 5, 'mie.veille_categories_google': [422], 'mie.taux_sek_eur': 0.0926,
};
const COLS_117 = ['boutique_id', 'competitor_code', 'competitor_nom', 'role', 'pays', 'valide', 'actif', 'observe_le', 'type', 'sujet_cle', 'libelle',
  'gtin', 'prix_eur', 'prix_barre_eur', 'disponible', 'nouveaute', 'conservation_mois', 'produit_sec', 'seuil_livraison_eur', 'frais_livraison_eur', 'url', 'origine'];
const COLS_M7 = ['opportunite_id', 'opportunite_cle', 'version_contrat', 'boutique_id', 'type', 'sujet', 'product_id', 'gtin',
  'correspondance_catalogue', 'demande_niveau', 'volume_unites_90j', 'volume_bas', 'volume_haut', 'volume_unite', 'confiance', 'sources',
  'intention', 'marge_unitaire_estimee_eur', 'origine_marge', 'action_recommandee', 'verifie_le', 'expire_le', 'date_limite_stock', 'saison_pic'];
const OBS = `INSERT INTO growth.competitor_observations (competitor_code, observe_le, type, sujet_cle, libelle, prix_eur, prix_barre_eur, disponible, origine)
             VALUES ($1, $2, $3, $4, $4, $5, $6, $7, 'manuel')`;
const VALIDER = `UPDATE growth.competitors SET valide = true, valide_par = 'admin-test', valide_le = now() WHERE code = $1`;
const AUTORISER = `UPDATE growth.competitors SET collecte_auto_statut = 'autorisee', auto_autorise_par = $2, auto_autorise_le = $3 WHERE code = $1`;
const colonnes = async (db, vue) => (await db.query(`SELECT * FROM growth.${vue} LIMIT 0`)).fields.map(f => f.name);

test('MIE veille concurrentielle : schéma, garde-fous, événements, contrats, retour arrière', async t => {
  const db = await base();
  t.after(() => db.close());
  await revenirA(db, 118);
  // revenirA ne rejoue que les retours arrière numérotés : la migration datée
  // de la synthèse MIE (tâche mie.synthese, postérieure à 118) se retire ici.
  await fichier(db, resolve(racine, 'supabase/rollback/20261207220000_conversion_mie_synthese_down.sql'));
  const produit = async (nom, prix) => (await valeur(db, `INSERT INTO public.products (name_sv, name_fr, name_en, price) VALUES ($1, $1, $1, $2) RETURNING id`, [nom, prix])).id;
  const PA = await produit('Daim 460 g', 6.9);
  const PB = await produit('Kexchoklad', 4.9);

  await t.test('aucun droit pour anon ni authenticated, RLS, vues et fonction protégées', async () => {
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
    for (const tb of TABLES) {
      const r = await valeur(db, `SELECT relrowsecurity AS rls FROM pg_class WHERE oid = $1::regclass`, ['growth.' + tb]);
      assert.equal(r.rls, true, 'RLS sur ' + tb);
    }
    for (const v of VUES) {
      const opt = await valeur(db, `SELECT reloptions FROM pg_class WHERE oid = $1::regclass`, ['growth.' + v]);
      assert.ok(opt.reloptions.includes('security_invoker=true'), v + ' en security_invoker');
    }
    const f = 'growth.mie_veille_economie_v1(text, integer)';
    for (const role of ['anon', 'authenticated']) {
      assert.equal((await valeur(db, `SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [role, f])).ok, false, role + ' exécute la fonction');
    }
    assert.equal((await valeur(db, `SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS ok`, [f])).ok, true);
  });

  await t.test('verdicts, sources, réglages, tâches ; rejouable sans réécrire le titulaire', async () => {
    const c = (await db.query(`SELECT code, domaine, cgu_verdict, valide, collecte, collecte_auto_statut FROM growth.competitors ORDER BY code`)).rows;
    assert.deepEqual(c.map(x => [x.code, x.domaine, x.cgu_verdict]), [
      ['amazon_fr', 'amazon.fr', 'manuel_seul'], ['google_shopping', null, 'auto_possible'], ['ikea_fr', 'ikea.com', 'manuel_seul'],
      ['nordic_temptations', 'nordictemptations.com', 'interdit'], ['onfos', 'onfos.de', 'auto_possible'],
      ['sweets_by_svea', 'sweetsbysvea.com', 'manuel_seul'], ['willys', 'willys.se', 'a_relire'],
    ]);
    assert.ok(c.every(x => !x.valide && x.collecte === 'manuel' && x.collecte_auto_statut !== 'autorisee'), 'rien de validé ni d’autorisé d’office');
    const src = (await db.query(`SELECT source, configured, freshness_days FROM growth.source_status WHERE source IN ('veille_sites', 'merchant_concurrence') ORDER BY source`)).rows;
    assert.deepEqual(src, [{ source: 'merchant_concurrence', configured: false, freshness_days: 7 }, { source: 'veille_sites', configured: false, freshness_days: 3 }]);
    const reg = (await db.query(`SELECT key, value FROM growth.settings WHERE key = ANY($1) ORDER BY key`, [Object.keys(REGLAGES)])).rows;
    assert.deepEqual(Object.fromEntries(reg.map(r => [r.key, r.value])), REGLAGES);
    const jobs = (await db.query(`SELECT code, engine, cadence, priority FROM growth.jobs WHERE code LIKE 'mie.veille%' ORDER BY code`)).rows;
    assert.deepEqual(jobs, [{ code: 'mie.veille', engine: 'MIE', cadence: 'daily', priority: 390 }, { code: 'mie.veille_rapport', engine: 'MIE', cadence: 'weekly:1', priority: 396 }]);
    // Le titulaire obtient un accord écrit et relit le verdict : un second passage ne le réécrit pas.
    await db.query(`UPDATE growth.competitors SET cgu_verdict = 'auto_possible', cgu_note = 'Accord écrit reçu (fictif)', cgu_relu_le = '2026-12-10' WHERE code = 'sweets_by_svea'`);
    await fichier(db, resolve(migrations, '118_growth_veille_concurrentielle.sql'));
    const s = await valeur(db, `SELECT cgu_verdict, cgu_note FROM growth.competitors WHERE code = 'sweets_by_svea'`);
    assert.deepEqual(s, { cgu_verdict: 'auto_possible', cgu_note: 'Accord écrit reçu (fictif)' });
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.competitors`)).n, 7, 'aucun doublon');
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.jobs WHERE code LIKE 'mie.veille%'`)).n, 2);
    await db.query(`UPDATE growth.competitors SET cgu_verdict = 'manuel_seul', cgu_relu_le = '2026-12-06' WHERE code = 'sweets_by_svea'`);
  });

  await t.test('collecte automatique : validée, conditions compatibles, autorisation signée et datée', async () => {
    await assert.rejects(db.query(AUTORISER, ['onfos', 'admin-test', '2026-12-07T09:00:00Z']), /check/i, 'concurrent non validé');
    await db.query(VALIDER, ['onfos']);
    await assert.rejects(db.query(AUTORISER, ['onfos', null, '2026-12-07T09:00:00Z']), /check/i, 'autorisation sans auteur');
    await assert.rejects(db.query(AUTORISER, ['onfos', 'admin-test', null]), /check/i, 'autorisation sans date');
    await db.query(AUTORISER, ['onfos', 'admin-test', '2026-12-07T09:00:00Z']);
    await db.query(`UPDATE growth.competitors SET collecte = 'auto' WHERE code = 'onfos'`);
    await assert.rejects(db.query(`UPDATE growth.competitors SET valide = false, valide_par = null, valide_le = null WHERE code = 'onfos'`), /check/i,
      'dévalider exige de retirer l’autorisation d’abord');
    await assert.rejects(db.query(`UPDATE growth.competitors SET cgu_verdict = 'interdit' WHERE code = 'onfos'`), /check/i,
      'verdict durci : l’autorisation doit tomber avant');
    for (const code of ['sweets_by_svea', 'nordic_temptations', 'willys']) {
      await db.query(VALIDER, [code]);
      await assert.rejects(db.query(AUTORISER, [code, 'admin-test', '2026-12-07T09:00:00Z']), /check/i, code + ' : conditions incompatibles');
    }
    await assert.rejects(db.query(`UPDATE growth.competitors SET delai_entre_pages_s = 2 WHERE code = 'onfos'`), /check/i, 'moins de 5 s entre deux pages');
    await assert.rejects(db.query(`UPDATE growth.competitors SET domaine = 'Onfos.DE' WHERE code = 'willys'`), /check/i, 'domaine non normalisé');
    await assert.rejects(db.query(`UPDATE growth.competitors SET domaine = 'https://onfos.de' WHERE code = 'willys'`), /check/i);
    await assert.rejects(db.query(`UPDATE growth.competitors SET domaine = 'onfos.de' WHERE code = 'willys'`), /unique|duplicate/i, 'un domaine, un concurrent');
  });

  await t.test('pages suivies, candidats, relevés : contraintes et prix au kilo calculé par la base', async () => {
    const cible = `INSERT INTO growth.competitor_cibles (competitor_code, url, product_id, sujet_cle, ajoute_par) VALUES ($1, $2, $3, $4, 'admin-test')`;
    await db.query(cible, ['onfos', 'https://onfos.de/p/daim', PA, null]);
    await assert.rejects(db.query(cible, ['onfos', 'https://onfos.de/p/daim', null, null]), /unique|duplicate/i);
    await assert.rejects(db.query(cible, ['onfos', 'http://onfos.de/p/x', null, null]), /check/i, 'https seulement');
    await assert.rejects(db.query(cible, ['onfos', 'https://onfos.de', null, null]), /check/i, 'une page, pas un site');
    await assert.rejects(db.query(cible, ['inconnu', 'https://x.example/p', null, null]), /foreign key|violates/i);
    await assert.rejects(db.query(cible, ['onfos', 'https://onfos.de/p/y', null, 'Daim']), /check/i, 'sujet non normalisé');
    await assert.rejects(db.query(`UPDATE growth.competitor_cibles SET dernier_statut = 'contourne' WHERE url = 'https://onfos.de/p/daim'`), /check/i);
    await db.query(`INSERT INTO growth.competitors (code, nom, pays, role) VALUES ('ephemere', 'Éphémère', 'FR', 'concurrent')`);
    await db.query(cible, ['ephemere', 'https://ephemere.example/p', null, null]);
    await db.query(`DELETE FROM growth.competitors WHERE code = 'ephemere'`);
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.competitor_cibles WHERE competitor_code = 'ephemere'`)).n, 0, 'pages retirées avec le concurrent');

    const cand = `INSERT INTO growth.competitor_candidates (domaine, source, premiere_vue, derniere_vue, statut, decide_par, decide_le) VALUES ($1, $2, $3, $4, $5, $6, $7)`;
    await db.query(cand, ['exemple-bonbons.fr', 'merchant_visibilite', '2026-11-30', '2026-12-07', 'nouveau', null, null]);
    await assert.rejects(db.query(cand, ['a.example', 'merchant_visibilite', '2026-11-30', '2026-12-07', 'ajoute', null, null]), /check/i, 'décision sans auteur');
    await assert.rejects(db.query(cand, ['b.example', 'merchant_visibilite', '2026-12-07', '2026-11-30', 'nouveau', null, null]), /check/i, 'dates inversées');
    await assert.rejects(db.query(cand, ['pas un domaine', 'merchant_visibilite', '2026-11-30', '2026-12-07', 'nouveau', null, null]), /check/i);
    await assert.rejects(db.query(cand, ['c.example', 'scraping', '2026-11-30', '2026-12-07', 'nouveau', null, null]), /check/i);

    const obs = `INSERT INTO growth.competitor_observations (competitor_code, observe_le, type, sujet_cle, libelle, prix_eur, origine, product_id, quantite_nette, unite_nette)
                 VALUES ($1, '2026-12-01', 'produit', $2, $2, $3, $4, $5, $6, $7)`;
    await db.query(obs, ['google_shopping', 'daim', 4.6, 'merchant', PA, 460, 'g']);
    const kg = await valeur(db, `SELECT prix_par_kg_l::text AS k FROM growth.competitor_observations WHERE competitor_code = 'google_shopping'`);
    assert.equal(kg.k, '10.00', '4,60 € les 460 g');
    await assert.rejects(db.query(obs, ['onfos', 'kex', 2, 'auto', null, 240, null]), /check/i, 'quantité sans unité');
    await assert.rejects(db.query(obs, ['onfos', 'kex', 2, 'auto', null, 0.24, 'kg']), /check/i, 'unités : g ou ml');
    await assert.rejects(db.query(obs, ['onfos', 'kex', 2, 'scraping', null, null, null]), /check/i, 'origine inconnue');
    await assert.rejects(db.query(`INSERT INTO growth.competitor_observations (competitor_code, observe_le, type, sujet_cle, libelle, prix_eur, origine, prix_par_kg_l)
                                   VALUES ('onfos', '2026-12-01', 'produit', 'kex', 'kex', 2, 'auto', 1)`), /non-DEFAULT|generated/i, 'prix au kilo jamais saisi');
    const cols = await colonnes(db, 'v_concurrence_derniere');
    assert.deepEqual(cols, [...COLS_117, 'product_id', 'quantite_nette', 'unite_nette', 'prix_par_kg_l'], 'colonnes de 117 d’abord, nouvelles à la fin');
  });

  await t.test('événements : nouvelle référence, prix, promotions, ruptures ; réglage versionné', async () => {
    await db.query(`INSERT INTO growth.competitors (code, nom, pays, role) VALUES ('evt', 'Concurrent test', 'FR', 'concurrent')`);
    const r = (code, jour, type, sujet, prix, barre = null, dispo = true) => db.query(OBS, [code, jour, type, sujet, prix, barre, dispo]);
    await r('evt', '2026-11-01', 'produit', 'daim', 5.0);
    await r('evt', '2026-11-01', 'produit', 'kex', 3.0);
    await r('evt', '2026-11-08', 'produit', 'daim', 5.2);
    await r('evt', '2026-11-08', 'produit', 'kex', 3.05);
    await r('evt', '2026-11-15', 'produit', 'daim', 5.2);
    await r('evt', '2026-11-15', 'promotion', 'daim', 4.0, 5.2);
    await r('evt', '2026-11-15', 'produit', 'marabou', 2.5);
    await r('evt', '2026-11-18', 'promotion', 'daim', 4.0, 5.2);
    await r('evt', '2026-11-22', 'produit', 'daim', 5.2);
    await r('evt', '2026-11-29', 'produit', 'daim', 5.2, null, false);
    await r('evt', '2026-12-06', 'produit', 'daim', 5.2, null, true);
    await r('evt', '2026-12-06', 'produit', 'kex', 3.4, 3.9);
    const lire = async () => (await db.query(`SELECT sujet_cle, observe_le::text AS d, evenement, prix_avant::text AS av, prix_apres::text AS ap, variation_pct::text AS v
                                               FROM growth.v_concurrence_evenements_v1 WHERE competitor_code = 'evt' ORDER BY sujet_cle, observe_le, evenement`)).rows;
    assert.deepEqual(await lire(), [
      { sujet_cle: 'daim', d: '2026-11-08', evenement: 'changement_prix', av: '5.00', ap: '5.20', v: '4.0' },
      { sujet_cle: 'daim', d: '2026-11-15', evenement: 'debut_promotion', av: '5.20', ap: '4.00', v: '-23.1' },
      { sujet_cle: 'daim', d: '2026-11-22', evenement: 'fin_promotion', av: '4.00', ap: '5.20', v: '30.0' },
      { sujet_cle: 'daim', d: '2026-11-29', evenement: 'rupture', av: '5.20', ap: '5.20', v: '0.0' },
      { sujet_cle: 'daim', d: '2026-12-06', evenement: 'retour_stock', av: '5.20', ap: '5.20', v: '0.0' },
      { sujet_cle: 'kex', d: '2026-12-06', evenement: 'debut_promotion', av: '3.05', ap: '3.40', v: '11.5' },
      { sujet_cle: 'marabou', d: '2026-11-15', evenement: 'nouvelle_reference', av: null, ap: '2.50', v: null },
    ], 'premier relevé muet ; promotion du jour prioritaire ; promotion poursuivie le 18 muette ; prix barré = promotion ; kex +1,7 % sous le seuil');
    // Réglage versionné (ecrireReglage ajoute une version) : la dernière s'applique, sans erreur.
    await db.query(`INSERT INTO growth.settings (key, value, version, updated_by) VALUES ('mie.veille_variation_pct', '5', 2, 'admin-test')`);
    assert.ok(!(await lire()).some(e => e.evenement === 'changement_prix'), 'seuil relevé à 5 % : +4 % n’est plus signalé');
    await db.query(`INSERT INTO growth.settings (key, value, version, updated_by) VALUES ('mie.veille_variation_pct', '"abc"', 3, 'admin-test')`);
    assert.ok((await lire()).some(e => e.evenement === 'changement_prix'), 'valeur illisible : 3 % par défaut');
    await db.query(`DELETE FROM growth.settings WHERE key = 'mie.veille_variation_pct' AND version > 1`);
  });

  await t.test('économie par produit : unités web payées, puis contribution réelle si la vue Supply existe', async () => {
    const ins = `INSERT INTO public.orders (order_number, status, lines, is_test, exclude_from_stats, notes, created_at)
                 VALUES ($1, $2, $3::jsonb, false, false, $4, now() - ($5 || ' days')::interval)`;
    await db.query(ins, ['E-1', 'paid', JSON.stringify([{ product_id: PA, qty: 2, price: 6.9 }, { product_id: 'box-maison', qty: 1, price: 9 }]), null, '10']);
    await db.query(ins, ['E-2', 'delivered', JSON.stringify([{ product_id: PA, qty: 1, price: 6.9 }]), null, '30']);
    await db.query(ins, ['E-3', 'paid', JSON.stringify([{ product_id: PA, qty: 5, price: 6.9 }]), '[CAISSE] marché', '5']);
    await db.query(ins, ['E-4', 'cancelled', JSON.stringify([{ product_id: PA, qty: 7, price: 6.9 }]), null, '5']);
    await db.query(ins, ['E-5', 'paid', JSON.stringify([{ product_id: PA, qty: 9, price: 6.9 }]), null, '200']);
    const lire = async () => (await db.query(`SELECT product_id, unites::text AS u, lignes_c06 AS l, recette_minor::text AS r, contribution_minor::text AS c
                                               FROM growth.mie_veille_economie_v1('sc', 90) ORDER BY product_id`)).rows;
    assert.deepEqual(await lire(), [{ product_id: PA, u: '3', l: 0, r: '0', c: '0' }], 'web, payées, 90 jours ; caisse, annulée, ancienne et hors catalogue exclues');
    // Vue Supply simulée avec les colonnes du contrat v1 (supply.economie_lignes).
    // Si les migrations Supply (300+) sont chargées par la base, le vrai schéma est mis de côté le temps du test.
    const supplyReel = (await valeur(db, `SELECT to_regnamespace('supply') IS NOT NULL AS ok`)).ok;
    if (supplyReel) await db.exec(`ALTER SCHEMA supply RENAME TO supply_reel_test`);
    await db.exec(`CREATE SCHEMA supply;
      CREATE VIEW supply.v_product_economics_v1 AS
      SELECT * FROM (VALUES
        ('sc', '${PA}'::uuid, current_date - 5, 'web', 1380::bigint, 420::bigint, 'realized'),
        ('sc', '${PA}'::uuid, current_date - 6, 'web', 690::bigint, 200::bigint, 'estimated'),
        ('sc', '${PA}'::uuid, current_date - 6, 'market', 690::bigint, 210::bigint, 'realized'),
        ('sc', '${PB}'::uuid, current_date - 7, 'web', 490::bigint, 150::bigint, 'realized'),
        ('sc', '${PB}'::uuid, current_date - 200, 'web', 490::bigint, 150::bigint, 'realized')
      ) AS t(boutique_id, product_id, jour, canal, recette_minor, contribution_minor, etat);`);
    const attendu = [{ product_id: PA, u: '3', l: 1, r: '1380', c: '420' }, { product_id: PB, u: '0', l: 1, r: '490', c: '150' }]
      .sort((a, b) => a.product_id.localeCompare(b.product_id));
    assert.deepEqual(await lire(), attendu, 'lignes réalisées web seulement ; produit vendu sans commande web gardé');
    await db.exec(`DROP SCHEMA supply CASCADE`);
    assert.equal((await lire()).length, 1, 'retour au calcul sans Supply');
    if (supplyReel) await db.exec(`ALTER SCHEMA supply_reel_test RENAME TO supply`);
  });

  await t.test('contrats : rupture → M7 (Supply), arguments → marketing (Growth), prix nulle part', async () => {
    const commun = { intention: 'achat', demande: { niveau: 'inconnu' }, sources: ['veille_concurrentielle'], verifie_le: '2026-12-07T05:30:00Z',
      rentabilite: { unites_90j: 3, marge_unitaire_eur: 3.9, origine_marge: 'estimee_cout_achat' }, catalogue: { correspondance: 'oui', product_id: PA, produit: 'Daim 460 g' },
      concurrence: { base: 'prix_livre', position: 'plus_cher' } };
    const ins = `INSERT INTO growth.opportunities (engine, type, subject_type, subject_ref, dedupe_key, title, signals, confidence, risk, status)
                 VALUES ('MIE', $1, 'product', $2, $3, $4, $5::jsonb, 0.6, $6, $7)`;
    const opp = (type, cle, x = {}, status = 'new', risk = 'R1') => db.query(ins, [type, PA, 'mie:' + cle, 'Titre ' + cle, JSON.stringify({ ...commun, sujet: 'Daim 460 g', cle, sujet_cle: 'daim', ...x }), risk, status]);
    await opp('mie.rupture_concurrents', 'rupture daim', { action_recommandee: 'Sécuriser le stock' });
    await opp('mie.ecart_prix', 'prix daim', { prix: { actuel: 6.9, propose: 4.9 } }, 'new', 'R2');
    await opp('mie.exclusivite', 'exclusivite daim', { marketing: { argument: 'Disponible et expédié rapidement', canaux: ['google_shopping', 'newsletter'] } });
    await opp('mie.avantage_prix', 'avantage daim', { marketing: { argument: 'Prix livré inférieur', canaux: ['fiche_produit'] } });
    await opp('mie.promo_concurrente', 'promo onfos daim', { marketing: { argument: 'Surveiller', canaux: [] } });
    await opp('mie.avantage_prix', 'avantage ancien', { marketing: { argument: 'x', canaux: [] } }, 'dismissed');
    const m7 = (await db.query(`SELECT type, product_id, sujet, sources, version_contrat FROM growth.v_opportunites_appro_v1 WHERE sujet = 'Daim 460 g'`)).rows;
    assert.deepEqual(m7, [{ type: 'rupture_concurrents', product_id: PA, sujet: 'Daim 460 g', sources: ['veille_concurrentielle'], version_contrat: 1 }],
      'seule la rupture va à Supply ; produit lu dans le signal');
    assert.deepEqual(await colonnes(db, 'v_opportunites_appro_v1'), COLS_M7, 'colonnes du contrat M7 v1 inchangées');
    const mk = (await db.query(`SELECT type, product_id, titre, argument, canaux, risque, preuves FROM growth.v_opportunites_marketing_v1 ORDER BY type`)).rows;
    assert.deepEqual(mk.map(x => x.type), ['avantage_prix', 'exclusivite', 'promo_concurrente'], 'prix et propositions écartées absents');
    assert.deepEqual(mk[1].canaux, ['google_shopping', 'newsletter']);
    assert.equal(mk[1].product_id, PA);
    assert.deepEqual(mk[1].preuves, commun.concurrence);
    assert.deepEqual(mk[2].canaux, []);
    assert.deepEqual(await colonnes(db, 'v_opportunites_marketing_v1'), ['opportunite_id', 'opportunite_cle', 'version_contrat', 'boutique_id', 'type', 'sujet',
      'product_id', 'titre', 'argument', 'canaux', 'action_recommandee', 'valeur_90j_eur', 'confiance', 'risque', 'preuves', 'verifie_le', 'expire_le'], 'contrat marketing v1');
    const ids = (await db.query(`SELECT opportunite_id FROM growth.v_opportunites_marketing_v1`)).rows.map(r => r.opportunite_id);
    assert.equal(new Set(ids).size, ids.length, 'identifiants distincts par type');
    // Contre-revue Growth du 07/12 : une valeur non numérique ne casse plus le contrat Supply.
    await opp('mie.rupture_concurrents', 'rupture texte', { rentabilite: { unites_90j: '3 environ', marge_unitaire_eur: 'n/a', origine_marge: 'x' } });
    const t2 = (await db.query(`SELECT volume_unites_90j, marge_unitaire_estimee_eur FROM growth.v_opportunites_appro_v1 WHERE opportunite_cle = 'mie:rupture texte'`)).rows;
    assert.deepEqual(t2, [{ volume_unites_90j: null, marge_unitaire_estimee_eur: null }], 'vue lisible, valeur manquante');
    await db.query(`DELETE FROM growth.opportunities WHERE dedupe_key = 'mie:rupture texte'`);
  });

  await t.test('toutes les tâches MIE créées désactivées', async () => {
    const j = (await db.query(`SELECT code FROM growth.jobs WHERE engine = 'MIE' AND enabled ORDER BY code`)).rows;
    assert.deepEqual(j, [], 'aucune tâche MIE active avant un premier passage manuel vérifié');
    const n = await valeur(db, `SELECT count(*)::int AS n FROM growth.jobs WHERE engine = 'MIE'`);
    assert.equal(n.n, 7, 'collecte, trends_api, détection, calendrier, wikipedia, veille, rapport');
  });

  await t.test('positions et rapports : contraintes', async () => {
    const pos = `INSERT INTO growth.concurrence_positions (jour, product_id, notre_prix_eur, notre_livre_eur, en_stock, concurrents, concurrents_en_stock,
                   base_comparaison, position, marge_source, recommandation) VALUES ($1, $2, 6.9, 11.8, true, 2, 2, $3, $4, 'estimee_cout_achat', $5)`;
    await db.query(pos, ['2026-12-07', PA, 'prix_article', 'plus_cher', 'baisse_possible']);
    await db.query(pos, ['2026-12-07', PB, 'prix_au_kilo', 'dans_le_marche', 'maintenir']);
    await assert.rejects(db.query(pos, ['2026-12-07', PA, 'prix_livre', 'plus_cher', 'maintenir']), /unique|duplicate/i, 'une position par produit et par jour');
    await assert.rejects(db.query(pos, ['2026-12-08', PA, 'autre', 'plus_cher', 'maintenir']), /check/i);
    await assert.rejects(db.query(pos, ['2026-12-08', PA, 'prix_livre', 'plus_cher', 'aligner']), /check/i, 'aucune recommandation d’alignement');
    const rap = `INSERT INTO growth.rapports_concurrence (semaine, contenu, texte) VALUES ($1, $2::jsonb, $3)`;
    await db.query(rap, ['2026-11-30', '{"version":1}', '# Veille']);
    await assert.rejects(db.query(rap, ['2026-12-02', '{}', 'x']), /check/i, 'semaine commençant un lundi');
    await assert.rejects(db.query(rap, ['2026-12-07', '[]', 'x']), /check/i);
    await assert.rejects(db.query(rap, ['2026-12-07', '{}', 'x'.repeat(60_001)]), /check/i, 'texte borné');
    await db.query(`DELETE FROM public.products WHERE id = $1`, [PB]);
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.concurrence_positions WHERE product_id = $1`, [PB])).n, 0, 'positions retirées avec le produit');
  });

  await t.test('retour arrière vers 117 puis réapplication', async () => {
    await fichier(db, resolve(racine, 'supabase/rollback/118_growth_veille_concurrentielle_down.sql'));
    for (const objet of [...TABLES, 'v_concurrence_evenements_v1', 'v_opportunites_marketing_v1']) {
      assert.equal((await valeur(db, `SELECT to_regclass($1) AS r`, ['growth.' + objet])).r, null, objet + ' supprimé');
    }
    assert.equal((await valeur(db, `SELECT to_regprocedure('growth.mie_veille_economie_v1(text, integer)') AS f`)).f, null);
    assert.deepEqual(await colonnes(db, 'v_concurrence_derniere'), COLS_117, 'vue de 117');
    assert.deepEqual(await colonnes(db, 'v_opportunites_appro_v1'), COLS_M7);
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.v_opportunites_appro_v1 WHERE type = 'rupture_concurrents'`)).n, 0);
    const c = (await db.query(`SELECT code, collecte, collecte_auto_statut FROM growth.competitors WHERE code IN ('onfos', 'google_shopping', 'amazon_fr') ORDER BY code`)).rows;
    assert.deepEqual(c, [{ code: 'onfos', collecte: 'manuel', collecte_auto_statut: 'non_evaluee' }], 'collecte automatique retirée, lignes de 118 retirées');
    const col = await valeur(db, `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'growth' AND table_name = 'competitors' AND column_name IN ('domaine', 'cgu_verdict', 'auto_autorise_par')`);
    assert.equal(col.n, 0);
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.competitor_observations WHERE origine = 'merchant'`)).n, 0);
    assert.ok((await valeur(db, `SELECT count(*)::int AS n FROM growth.competitor_observations WHERE competitor_code = 'evt'`)).n > 0, 'relevés manuels conservés');
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.settings WHERE key = ANY($1)`, [Object.keys(REGLAGES)])).n, 0);
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.jobs WHERE code LIKE 'mie.veille%'`)).n, 0);
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.opportunities WHERE type LIKE 'mie.%'`)).n, 6, 'historique de la file conservé');
    await assert.rejects(db.query(`INSERT INTO growth.competitor_observations (competitor_code, observe_le, type, sujet_cle, libelle, origine) VALUES ('evt', '2026-12-01', 'produit', 'x', 'x', 'merchant')`), /check/i, 'origine de 117');
    await fichier(db, resolve(migrations, '118_growth_veille_concurrentielle.sql'));
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.v_opportunites_appro_v1 WHERE type = 'rupture_concurrents'`)).n, 1, 'réappliquée');
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.v_opportunites_marketing_v1`)).n, 3);
    const v = await valeur(db, `SELECT cgu_verdict, valide FROM growth.competitors WHERE code = 'onfos'`);
    assert.deepEqual(v, { cgu_verdict: 'auto_possible', valide: true }, 'verdict reposé ; validation de 117 conservée, autorisation à redonner');
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.competitors WHERE collecte_auto_statut = 'autorisee'`)).n, 0);
  });
});
