import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { base, fichier, migrations, racine, valeur } from './base-pglite.mjs';

/* Migration 119 (MIE, mission du 7/12) dans un PostgreSQL éphémère (PGlite),
   sans réseau : concurrents proposés (jamais validés ni autorisés), fiches
   déjà complétées non réécrites, assortiments, frais de livraison, contrat
   SEO v1 pour Growth, retour arrière puis réapplication. Données fictives. */

const VUES = ['v_concurrence_assortiment_v1', 'v_concurrence_livraison_v1', 'v_opportunites_seo_v1'];
const NOUVEAUX = ['bonbons_suedois_fr', 'candymix', 'candyrock', 'capalus', 'coop_se', 'espace_bonbon', 'hemkop', 'ica', 'karamell',
  'mathem', 'nordic_candy', 'scandikitchen', 'scandmarkt', 'svenska_affaren', 'swedish_food_shop'];
const COLS_SEO = ['opportunite_id', 'version_contrat', 'boutique_id', 'type', 'sujet', 'produit_id', 'page_cible', 'score', 'preuve',
  'saison_debut', 'saison_fin', 'detecte_le', 'regle_version'];
const MIGRATION = resolve(migrations, '119_growth_mie_concurrents_seo.sql');
const colonnes = async (db, vue) => (await db.query(`SELECT * FROM growth.${vue} LIMIT 0`)).fields.map(f => f.name);

test('MIE 119 : concurrents à valider, assortiments, livraison, contrat SEO, retour arrière', async t => {
  const db = await base();
  t.after(() => db.close());

  await t.test('aucun droit pour anon ni authenticated ; vues en security_invoker', async () => {
    for (const v of VUES) {
      for (const role of ['anon', 'authenticated']) {
        assert.equal((await valeur(db, `SELECT has_table_privilege($1, $2, 'SELECT') AS ok`, [role, 'growth.' + v])).ok, false, `${role} lit ${v}`);
      }
      assert.equal((await valeur(db, `SELECT has_table_privilege('service_role', $1, 'SELECT') AS ok`, ['growth.' + v])).ok, true);
      const opt = await valeur(db, `SELECT reloptions FROM pg_class WHERE oid = $1::regclass`, ['growth.' + v]);
      assert.ok(opt.reloptions.includes('security_invoker=true'), v + ' en security_invoker');
    }
  });

  await t.test('concurrents proposés : rien de validé ni d’autorisé, catégories bornées', async () => {
    const n = (await db.query(`SELECT code, valide, collecte, collecte_auto_statut, origine, categories, livre_en_france, cgu_verdict
                                 FROM growth.competitors WHERE code = ANY($1) ORDER BY code`, [NOUVEAUX])).rows;
    assert.deepEqual(n.map(x => x.code), NOUVEAUX);
    assert.ok(n.every(x => !x.valide && x.collecte === 'manuel' && x.collecte_auto_statut !== 'autorisee' && x.origine === 'liste'));
    assert.ok(n.every(x => x.categories.length > 0 && x.livre_en_france !== null), 'catégories et livraison renseignées');
    assert.ok(n.every(x => x.cgu_verdict !== 'auto_possible'), 'aucun verdict « auto_possible » posé sans lecture des conditions');
    const anciens = (await db.query(`SELECT code, categories, livre_en_france FROM growth.competitors WHERE code IN ('onfos', 'willys') ORDER BY code`)).rows;
    assert.deepEqual(anciens, [
      { code: 'onfos', categories: ['bonbons', 'chocolat', 'biscuits', 'pain_croquant', 'epicerie_salee', 'cafe_the', 'boissons'], livre_en_france: 'oui' },
      { code: 'willys', categories: ['grande_distribution'], livre_en_france: 'non' },
    ]);
    await assert.rejects(db.query(`UPDATE growth.competitors SET categories = ARRAY['alcool'] WHERE code = 'onfos'`), /check/i, 'catégorie hors liste');
    await assert.rejects(db.query(`UPDATE growth.competitors SET livre_en_france = 'peut-etre' WHERE code = 'onfos'`), /check/i);
    await assert.rejects(db.query(`UPDATE growth.competitors SET collecte_auto_statut = 'autorisee' WHERE code = 'karamell'`), /check/i,
      'autorisation impossible sans validation, verdict et signature');
  });

  await t.test('rejouable sans réécrire le titulaire', async () => {
    await db.query(`UPDATE growth.competitors SET categories = ARRAY['boissons'], livre_en_france = 'non' WHERE code = 'onfos'`);
    await db.query(`UPDATE growth.competitors SET positionnement = 'Relu par le titulaire', valide = true, valide_par = 'admin-test', valide_le = now() WHERE code = 'candymix'`);
    const avant = (await valeur(db, `SELECT count(*)::int AS n FROM growth.competitors`)).n;
    await fichier(db, MIGRATION);
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.competitors`)).n, avant);
    assert.deepEqual(await valeur(db, `SELECT categories, livre_en_france FROM growth.competitors WHERE code = 'onfos'`), { categories: ['boissons'], livre_en_france: 'non' });
    assert.deepEqual(await valeur(db, `SELECT positionnement, valide FROM growth.competitors WHERE code = 'candymix'`), { positionnement: 'Relu par le titulaire', valide: true });
  });

  const produit = async (nom, slug, actif = true) => (await valeur(db,
    `INSERT INTO public.products (name_sv, name_fr, name_en, price, slug, is_active) VALUES ($1, $1, $1, 4.9, $2, $3) RETURNING id`, [nom, slug, actif])).id;
  const PA = await produit('Bubs Cool Cola', 'bubs-cool-cola-1a2b3c4d');
  const PB = await produit('Ancien nom', 'Ancien Slug');
  const PC = await produit('Masqué', 'masque-9f8e7d6c', false);

  await t.test('assortiment : dernier relevé par produit sur 90 jours', async () => {
    const obs = `INSERT INTO growth.competitor_observations (competitor_code, observe_le, type, sujet_cle, libelle, prix_eur, prix_barre_eur, disponible, nouveaute, product_id, origine)
                 VALUES ('candyrock', current_date - $1::int, 'produit', $2, $2, $3, $4, $5, $6, $7, 'manuel')`;
    await db.query(obs, [3, 'bubs cool cola', 2.9, null, true, false, PA]);
    await db.query(obs, [10, 'bubs cool cola', 2.5, null, false, false, PA]);           // plus ancien : remplacé
    await db.query(obs, [2, 'polly blaa', 3.5, 4.2, false, true, null]);               // absent ici, nouveauté, promo, rupture
    await db.query(obs, [120, 'ahlgrens bilar', 2.0, null, true, false, null]);         // hors fenêtre
    const a = await valeur(db, `SELECT references_90j, en_commun, absents_ici, nouveautes, en_rupture, en_promotion, derniere_observation = current_date - 2 AS recent, version_contrat
                                  FROM growth.v_concurrence_assortiment_v1 WHERE competitor_code = 'candyrock'`);
    assert.deepEqual(a, { references_90j: 2, en_commun: 1, absents_ici: 1, nouveautes: 1, en_rupture: 1, en_promotion: 1, recent: true, version_contrat: 1 });
    const vide = await valeur(db, `SELECT references_90j, derniere_observation FROM growth.v_concurrence_assortiment_v1 WHERE competitor_code = 'mathem'`);
    assert.deepEqual(vide, { references_90j: 0, derniere_observation: null }, 'concurrent sans relevé : présent, à zéro');
  });

  await t.test('livraison : le relevé le plus récent l’emporte, « livraison » à égalité de jour', async () => {
    // FICTIF : frais et seuils inventés pour le test, jamais relevés chez ces enseignes.
    const obs = `INSERT INTO growth.competitor_observations (competitor_code, observe_le, type, sujet_cle, libelle, frais_livraison_eur, seuil_livraison_eur, origine)
                 VALUES ($1, current_date - $2::int, $3, $4, 'relevé', $5, $6, 'manuel')`;
    await db.query(obs, ['capalus', 9, 'livraison', null, 6.9, 59]);
    await db.query(obs, ['capalus', 4, 'produit', 'daim', 7.5, null]);
    await db.query(obs, ['scandmarkt', 5, 'produit', 'marabou', 8.0, null]);
    await db.query(obs, ['scandmarkt', 5, 'livraison', null, 9.9, 80]);
    const l = (await db.query(`SELECT competitor_code, frais_livraison_eur::text AS f, seuil_livraison_eur::text AS s, livre_en_france
                                 FROM growth.v_concurrence_livraison_v1 WHERE competitor_code IN ('capalus', 'scandmarkt', 'ica') ORDER BY competitor_code`)).rows;
    assert.deepEqual(l, [
      { competitor_code: 'capalus', f: '7.50', s: null, livre_en_france: 'a_confirmer' },
      { competitor_code: 'ica', f: null, s: null, livre_en_france: 'non' },
      { competitor_code: 'scandmarkt', f: '9.90', s: '80.00', livre_en_france: 'a_confirmer' },
    ]);
  });

  await t.test('contrat SEO v1 : colonnes, types, page cible, score, saison, une ligne par (type, sujet, produit)', async () => {
    assert.deepEqual(await colonnes(db, 'v_opportunites_seo_v1'), COLS_SEO, 'colonnes du contrat');
    const opp = `INSERT INTO growth.opportunities (engine, type, subject_type, subject_ref, dedupe_key, title, signals, confidence, status, detected_at)
                 VALUES ($1, $2, 'query', $3, $3, 'titre', $4::jsonb, $5, $6, $7::timestamptz)`;
    const s = (o) => JSON.stringify({ cle: o.cle, sujet: o.sujet, sources: ['gsc'], detecteurs: ['SEO'], ...o });
    await db.query(opp, ['MIE', 'mie.seo_position', 'mie:bubs cool cola', s({ cle: 'bubs cool cola', sujet: 'bubs cool cola',
      catalogue: { product_id: PA }, demande: { centile: 0.734, par_source: { gsc: { total_91j: 640, position_moyenne: 11.2 } } },
      periode: { jusqu_au: '2026-12-06', fenetre_jours: 91 }, verifie_le: '2026-12-07T05:31:00.000Z' }), 0.6, 'new', '2026-12-07T05:31:00Z']);
    await db.query(opp, ['MIE', 'mie.progression', 'mie:ancien', s({ cle: 'ancien', sujet: 'ancien nom', catalogue: { product_id: PB },
      demande: { centile: 'n/a' }, verifie_le: 'pas une date' }), 0.4, 'queued', '2026-12-05T10:00:00Z']);
    await db.query(opp, ['MIE', 'mie.recherche_sans_produit', 'mie:polly', s({ cle: 'polly', sujet: 'polly blaa', catalogue: { product_id: null },
      demande: { centile: 1.7 } }), 0.4, 'new', '2026-12-06T10:00:00Z']);
    await db.query(opp, ['MIE', 'mie.saison', 'mie:saison lucia 2026', s({ cle: 'saison lucia 2026', sujet: 'Sainte-Lucie', detecteurs: ['D3'],
      demande: { niveau: 'fort', coefficient_au_pic: 2.4 }, saison: { date_debut: '2026-12-13', date_pic: '2026-12-13', date_preparation: '2026-11-29', angles: ['lussekatter'] } }), 0.8, 'new', '2026-12-01T00:00:00Z']);
    await db.query(opp, ['MIE', 'mie.contenu', 'mie:masque', s({ cle: 'masque', sujet: 'masqué', catalogue: { product_id: PC } }), 0.5, 'new', '2026-12-02T00:00:00Z']);
    // Doublon (même type, sujet, produit) sous une autre clé : seul le plus récent sort.
    await db.query(opp, ['MIE', 'mie.recherche_sans_produit', 'mie:polly bis', s({ cle: 'polly bis', sujet: 'polly blaa', catalogue: {},
      demande: { centile: 0.2 }, verifie_le: '2026-12-07T06:00:00Z' }), 0.4, 'new', '2026-12-07T06:00:00Z']);
    // Exclus : marketing, autre moteur, fermée, sans clé.
    await db.query(opp, ['MIE', 'mie.avantage_prix', 'mie:avantage', s({ cle: 'avantage', sujet: 'daim' }), 0.5, 'new', '2026-12-07T00:00:00Z']);
    await db.query(opp, ['PIE', 'mie.seo_position', 'pie:x', s({ cle: 'x', sujet: 'x' }), 0.5, 'new', '2026-12-07T00:00:00Z']);
    await db.query(opp, ['MIE', 'mie.contenu', 'mie:ferme', s({ cle: 'ferme', sujet: 'fermé' }), 0.5, 'dismissed', '2026-12-07T00:00:00Z']);
    await db.query(opp, ['MIE', 'mie.contenu', 'mie:sanscle', JSON.stringify({ sujet: 'sans clé' }), 0.5, 'new', '2026-12-07T00:00:00Z']);

    const r = (await db.query(`SELECT type, sujet, produit_id, page_cible, score, saison_debut::text AS deb, saison_fin::text AS fin,
                                      detecte_le, regle_version, version_contrat, preuve
                                 FROM growth.v_opportunites_seo_v1 ORDER BY type, sujet`)).rows;
    assert.deepEqual(r.map(x => [x.type, x.sujet]), [
      ['contenu_culturel', 'masqué'], ['page_a_ameliorer', 'bubs cool cola'], ['recherche_sans_produit', 'polly blaa'],
      ['saison_a_venir', 'Sainte-Lucie'], ['sujet_en_hausse', 'ancien nom'],
    ]);
    const par = Object.fromEntries(r.map(x => [x.type, x]));
    assert.equal(par.page_a_ameliorer.produit_id, PA);
    assert.equal(par.page_a_ameliorer.page_cible, '/produit/bubs-cool-cola-1a2b3c4d');
    assert.equal(par.page_a_ameliorer.score, 73);
    assert.deepEqual(par.page_a_ameliorer.preuve.chiffres, { gsc: { total_91j: 640, position_moyenne: 11.2 } });
    assert.deepEqual(par.page_a_ameliorer.preuve.periode, { jusqu_au: '2026-12-06', fenetre_jours: 91 });
    assert.equal(par.page_a_ameliorer.detecte_le.toISOString(), '2026-12-07T05:31:00.000Z');
    assert.equal(par.sujet_en_hausse.page_cible, null, 'slug non figé : pas de page devinée');
    assert.equal(par.sujet_en_hausse.score, 40, 'centile illisible : confiance');
    assert.equal(par.sujet_en_hausse.detecte_le.toISOString(), '2026-12-05T10:00:00.000Z', 'date illisible : date de détection');
    assert.equal(par.contenu_culturel.page_cible, null, 'produit masqué : aucune page');
    assert.equal(par.recherche_sans_produit.produit_id, null);
    assert.equal(par.recherche_sans_produit.score, 20, 'le plus récent des doublons');
    assert.deepEqual([par.saison_a_venir.deb, par.saison_a_venir.fin, par.saison_a_venir.score], ['2026-12-13', '2026-12-13', 80]);
    assert.deepEqual(par.saison_a_venir.preuve.saison, { date_preparation: '2026-11-29', date_pic: '2026-12-13', angles: ['lussekatter'] });
    assert.ok(r.every(x => x.regle_version === 'mie-seo-1' && x.version_contrat === 1));
    const enCentile = await valeur(db, `SELECT score FROM growth.v_opportunites_seo_v1 WHERE sujet = 'polly blaa'`);
    assert.ok(enCentile.score >= 0 && enCentile.score <= 100);
  });

  await t.test('retour arrière puis réapplication', async () => {
    await fichier(db, resolve(racine, 'supabase/rollback/119_growth_mie_concurrents_seo_down.sql'));
    for (const v of VUES) assert.equal((await valeur(db, `SELECT to_regclass($1) AS r`, ['growth.' + v])).r, null, v + ' supprimée');
    const col = await valeur(db, `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'growth' AND table_name = 'competitors' AND column_name IN ('categories', 'livre_en_france')`);
    assert.equal(col.n, 0);
    const restes = (await db.query(`SELECT code FROM growth.competitors WHERE code = ANY($1) ORDER BY code`, [NOUVEAUX])).rows.map(x => x.code);
    assert.deepEqual(restes, ['candymix', 'candyrock', 'capalus', 'scandmarkt'], 'validé ou déjà relevé : conservé');
    assert.ok((await valeur(db, `SELECT count(*)::int AS n FROM growth.competitor_observations WHERE competitor_code = 'candyrock'`)).n > 0, 'relevés conservés');
    await fichier(db, MIGRATION);
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.competitors WHERE code = ANY($1)`, [NOUVEAUX])).n, NOUVEAUX.length, 'réappliquée');
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.v_opportunites_seo_v1`)).n, 5);
  });

  // Contre-audit Supply du 07/12/2026 : le retour arrière ne retire que ce
  // que 119 a posé et que personne n'a touché depuis.
  await t.test('retour arrière : fiche du titulaire et fiche relue conservées', async () => {
    const DOWN = resolve(racine, 'supabase/rollback/119_growth_mie_concurrents_seo_down.sql');
    await fichier(db, DOWN);
    // Avant 119, le titulaire ajoute un domaine découvert (deciderCandidat) au même code.
    await db.query(`INSERT INTO growth.competitors (boutique_id, code, nom, url, pays, role, domaine, origine, positionnement, cgu_verdict, valide)
                    VALUES ('sc', 'karamell', 'karamell.fr', 'https://karamell.fr', 'FR', 'concurrent', 'karamell.fr', 'decouverte',
                            'Repéré sur Google Shopping (rapport de visibilité concurrentielle).', 'a_relire', false)`);
    await fichier(db, MIGRATION);
    assert.deepEqual(await valeur(db, `SELECT nom, origine FROM growth.competitors WHERE code = 'karamell'`), { nom: 'karamell.fr', origine: 'decouverte' },
      '119 ne réécrit pas la fiche du titulaire');
    // Le titulaire relit les conditions d'une proposition sans la valider (enregistrerVerdict avance updated_at).
    await db.query(`UPDATE growth.competitors SET cgu_verdict = 'manuel_seul', cgu_note = 'Relu', cgu_relu_le = current_date,
                           updated_at = created_at + interval '1 second' WHERE code = 'coop_se'`);
    await fichier(db, DOWN);
    const restes = (await db.query(`SELECT code FROM growth.competitors WHERE code = ANY($1) ORDER BY code`, [NOUVEAUX])).rows.map(x => x.code);
    assert.deepEqual(restes, ['candymix', 'candyrock', 'capalus', 'coop_se', 'karamell', 'scandmarkt'], 'découverte et fiche relue : conservées');
    assert.equal((await valeur(db, `SELECT origine FROM growth.competitors WHERE code = 'karamell'`)).origine, 'decouverte');
    assert.equal((await valeur(db, `SELECT cgu_verdict FROM growth.competitors WHERE code = 'coop_se'`)).cgu_verdict, 'manuel_seul');
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.competitors WHERE code = 'hemkop'`)).n, 0, 'proposition intacte : retirée');
    await fichier(db, MIGRATION);
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM growth.competitors WHERE code = ANY($1)`, [NOUVEAUX])).n, NOUVEAUX.length, 'réappliquée');
    assert.equal((await valeur(db, `SELECT origine FROM growth.competitors WHERE code = 'karamell'`)).origine, 'decouverte', 'toujours au titulaire');
  });
});
