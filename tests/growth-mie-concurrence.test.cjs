const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./growth/charger-ts.cjs');

/* MIE M3 : import CSV des relevés concurrents, détecteurs D4, D7, D8.
   Données fictives uniquement ; aucun site concurrent n'est consulté. */

const C = chargerTs('src/lib/growth/marche/concurrence.ts', { '@/lib/supabase': { supabaseAdmin: {} } });
const AUJ = '2026-12-07';

const CSV = [
  'concurrent;date;type;produit;gtin;prix_eur;prix_barre_eur;disponible;nouveaute;conservation_mois;produit_sec;seuil_livraison_eur;frais_livraison_eur;url',
  'nordic_temptations;05/12/2026;produit;Kalles Kaviar 300 g;7310130001234;7,50;;oui;non;;;;;https://exemple.test/kaviar',
  'sweets_by_svea;2026-12-04;promotion;Kalles Kaviar 300 g;;6,90;7,90;oui;;;;;;',
  'sweets_by_svea;2026-12-04;livraison;Livraison France;;;;;;;;49;6,90;',
  'willys;2026-12-01;produit;"Marabou Daim; édition hiver";;3,20;;oui;oui;12;oui;;;',
].join('\r\n');

test('CSV : lecture, séparateur, dates, décimales, booléens, empreinte', () => {
  const r = C.lireCsvConcurrence('﻿' + CSV, AUJ);
  assert.equal(r.observations.length, 4);
  assert.deepEqual(r.concurrents, ['nordic_temptations', 'sweets_by_svea', 'willys']);
  const [a, b, l, w] = r.observations;
  assert.equal(a.observe_le, '2026-12-05');
  assert.equal(a.prix_eur, 7.5);
  assert.equal(a.disponible, true);
  assert.equal(a.gtin, '7310130001234');
  assert.equal(a.sujet_cle, b.sujet_cle, 'même produit, même clé');
  assert.equal(b.type, 'promotion');
  assert.equal(b.prix_barre_eur, 7.9);
  assert.equal(l.sujet_cle, null, 'livraison sans sujet');
  assert.equal(l.seuil_livraison_eur, 49);
  assert.equal(l.frais_livraison_eur, 6.9);
  assert.equal(w.libelle, 'Marabou Daim; édition hiver', 'guillemets et séparateur dans une cellule');
  assert.equal(w.nouveaute, true);
  assert.equal(w.conservation_mois, 12);
  assert.match(r.empreinte, /^[0-9a-f]{64}$/);
  assert.equal(C.lireCsvConcurrence(CSV.replace(/\r\n/g, '\n'), AUJ).empreinte, r.empreinte, 'fins de ligne neutres');
  const virgules = 'concurrent,date,type,produit,prix\nonfos,2026-12-01,produit,Daim,"2,50"';
  assert.equal(C.lireCsvConcurrence(virgules, AUJ).observations[0].prix_eur, 2.5);
});

test('CSV : refus explicites, tout ou rien', () => {
  const e = (lignes, motif) => assert.throws(() => C.lireCsvConcurrence(lignes.join('\n'), AUJ), motif);
  const h = 'concurrent;date;type;produit;prix_eur;disponible;url;gtin';
  e([h], /Fichier vide/);
  e(['concurrent;date;produit', 'x;2026-12-01;Daim'], /Colonne manquante : type/);
  e([h, 'x;2026-12-08;produit;Daim;1;oui;;'], /futur/);
  e([h, 'x;31/02/2026;produit;Daim;1;oui;;'], /date illisible/);
  e([h, 'x;2026-12-01;stock;Daim;1;oui;;'], /type inconnu/);
  e([h, 'x;2026-12-01;produit;Daim;-2;oui;;'], /prix illisible/);
  e([h, 'x;2026-12-01;produit;Daim;1;peut-être;;'], /oui ou non/);
  e([h, 'x;2026-12-01;produit;Daim;1;oui;http://x.test;'], /URL invalide/);
  e([h, 'x;2026-12-01;produit;Daim;1;oui;;12AB'], /GTIN invalide/);
  e([h, 'X.Y;2026-12-01;produit;Daim;1;oui;;'], /code concurrent invalide/);
  e([h, 'x;2026-12-01;produit;Daim;1;oui;;', 'x;2026-12-01;produit;daim;2;oui;;'], /même concurrent/);
  e(['concurrent;date;type;produit;prix_eur;prix_barre_eur', 'x;2026-12-01;produit;Daim;5;4'], /prix barré inférieur/);
  assert.throws(() => C.lireCsvConcurrence('a'.repeat(1_000_001), AUJ), /trop lourd/);
});

const P = (id, nom, price, cost) => ({ id, name_fr: nom, name_sv: nom, name_en: nom, manufacturer: null, tags: [], is_active: true, stock: 10, track_stock: true, price, cost_price: cost, slug: id });
const R = (cle, catalog_match, product_id = null, produit_nom = null) => [cle, { cle, type: 'produit', catalog_match, product_id, produit_nom, score: 1, resolu_par: 'regle' }];
const O = (code, role, sujet, x = {}) => ({
  competitor_code: code, competitor_nom: code.toUpperCase(), role, pays: role === 'enseigne_suedoise' ? 'SE' : 'FR', valide: true, actif: true,
  observe_le: '2026-12-01', type: 'produit', sujet_cle: sujet, libelle: sujet, gtin: null, prix_eur: 5, prix_barre_eur: null, disponible: true,
  nouveaute: false, conservation_mois: null, produit_sec: null, seuil_livraison_eur: null, frais_livraison_eur: null, url: null, ...x,
});
const entree = (observations, resolutions, produits = [], reglages = C.REGLAGES_CONCURRENCE_DEFAUT) =>
  ({ jour: AUJ, observations, produits, resolutions: new Map(resolutions), reglages, verifieLe: '2026-12-07T05:30:00.000Z' });

test('D4 : présent chez 2 concurrents validés, absent ici ; seuils et exclusions', () => {
  const obs = [O('a', 'concurrent', 'kalle kaviar', { prix_eur: 7 }), O('b', 'reference_prix', 'kalle kaviar', { prix_eur: 6 }), O('c', 'concurrent', 'kalle kaviar', { disponible: false })];
  const out = C.detecterConcurrence(entree(obs, [R('kalle kaviar', 'non')]));
  assert.equal(out.length, 1);
  const o = out[0];
  assert.equal(o.type, 'mie.ecart_concurrence');
  assert.equal(o.dedupe_key, 'mie:concurrence kalle kaviar', 'clé distincte des opportunités M1 du même sujet');
  assert.equal(o.signals.sujet_cle, 'kalle kaviar');
  assert.equal(o.signals.concurrence.concurrents, 2, 'un concurrent en rupture ne compte pas');
  assert.equal(o.signals.concurrence.prix_median_eur, 6.5);
  assert.equal(o.confidence, 0.6);
  assert.equal(o.risk, 'R1');
  assert.equal(o.value_90d_eur, 0, 'aucune valeur inventée');
  assert.equal(C.detecterConcurrence(entree(obs.slice(0, 1), [R('kalle kaviar', 'non')])).length, 0, 'un seul concurrent : sous le seuil');
  assert.equal(C.detecterConcurrence(entree(obs, [R('kalle kaviar', 'oui', 'p1', 'Kalles')])).length, 0, 'déjà au catalogue');
  const nonValide = obs.map(x => ({ ...x, valide: false }));
  assert.equal(C.detecterConcurrence(entree(nonValide, [R('kalle kaviar', 'non')])).length, 0, 'concurrents non validés ignorés');
  const vieux = obs.map(x => ({ ...x, observe_le: '2026-08-01' }));
  assert.equal(C.detecterConcurrence(entree(vieux, [R('kalle kaviar', 'non')])).length, 0, 'relevés de plus de 90 jours ignorés');
  assert.equal(C.detecterConcurrence(entree(obs, [R('kalle kaviar', 'exclu')])).length, 0);
});

test('D7 : nouveauté suédoise, absente ici et chez les concurrents, conservation suffisante', () => {
  const nouv = O('willys', 'enseigne_suedoise', 'daim hiver', { nouveaute: true, conservation_mois: 12, produit_sec: true, prix_eur: 3.2 });
  let out = C.detecterConcurrence(entree([nouv], [R('daim hiver', 'non')]));
  assert.equal(out.length, 1);
  assert.equal(out[0].type, 'mie.nouveaute_suede');
  assert.equal(out[0].dedupe_key, 'mie:nouveaute daim hiver');
  assert.match(out[0].signals.action_recommandee, /essai/);
  assert.equal(out[0].confidence, 0.4);
  out = C.detecterConcurrence(entree([nouv, O('a', 'concurrent', 'daim hiver')], [R('daim hiver', 'non')]));
  assert.ok(!out.some(o => o.type === 'mie.nouveaute_suede'), 'déjà vendue en France');
  assert.equal(C.detecterConcurrence(entree([{ ...nouv, conservation_mois: 3 }], [R('daim hiver', 'non')])).length, 0, 'conservation trop courte');
  assert.equal(C.detecterConcurrence(entree([{ ...nouv, produit_sec: false }], [R('daim hiver', 'non')])).length, 0, 'produit frais');
  assert.equal(C.detecterConcurrence(entree([{ ...nouv, observe_le: '2026-09-01' }], [R('daim hiver', 'non')])).length, 0, 'nouveauté de plus de 60 jours');
  const inconnue = C.detecterConcurrence(entree([{ ...nouv, conservation_mois: null, produit_sec: null }], [R('daim hiver', 'non')]));
  assert.match(inconnue[0].signals.action_recommandee, /Durée de conservation à vérifier/);
});

test('D4 et D7 : un code-barres du catalogue vaut « déjà référencé », même sous un autre nom', () => {
  // Contre-revue Growth du 7/12 : « Kalles Kaviar original » n'était pas reconnu comme « Kalles Kaviar 300 g ».
  const obs = [O('a', 'concurrent', 'kalle kaviar original', { gtin: '7310130001234' }), O('b', 'concurrent', 'kalle kaviar original')];
  const res = [R('kalle kaviar original', 'partiel')];
  assert.equal(C.detecterConcurrence(entree(obs, res)).length, 1, 'sans EAN du catalogue : écart signalé');
  const avecEan = e => ({ ...entree(obs, res), eansCatalogue: C.eansDuCatalogue([{ ean: e }, { ean: null }, { ean: 'abc' }]) });
  assert.equal(C.detecterConcurrence(avecEan('7310130001234')).length, 0, 'même EAN-13');
  assert.equal(C.detecterConcurrence(avecEan('07310130001234')).length, 0, 'GTIN-14 du même article (zéro de tête)');
  assert.equal(C.detecterConcurrence(avecEan('7310130009999')).length, 1, 'autre article : écart maintenu');
  const nouv = O('willys', 'enseigne_suedoise', 'daim hiver', { nouveaute: true, conservation_mois: 12, produit_sec: true, gtin: '7622300000017' });
  const d7 = { ...entree([nouv], [R('daim hiver', 'non')]), eansCatalogue: C.eansDuCatalogue([{ ean: ' 7622300000017 ' }]) };
  assert.equal(C.detecterConcurrence(d7).length, 0, 'nouveauté déjà au catalogue');
  assert.equal(C.normaliserGtin('00000000'), null, 'que des zéros');
  assert.equal(C.normaliserGtin('1234'), null, 'trop court');
  assert.equal(C.normaliserGtin('00012345678905'), '12345678905');
});

test('D8 retiré : les écarts de prix relèvent de la veille (positionnement), jamais en double', () => {
  // Les cas de l'ancien D8 (médian, x,90, plancher de marge, seuil, coût inconnu,
  // promotion du jour) sont repris dans tests/growth-mie-veille.test.cjs.
  const obs = [O('a', 'concurrent', 'daim', { prix_eur: 5.2 }), O('b', 'concurrent', 'daim', { prix_eur: 5.6 }), O('c', 'reference_prix', 'daim', { prix_eur: 5.4 })];
  const out = C.detecterConcurrence(entree(obs, [R('daim', 'oui', 'p1', 'Daim')], [P('p1', 'Daim', 6.9, 3)]));
  assert.ok(!out.some(o => o.type === 'mie.ecart_prix'), 'aucune proposition de prix ici');
});

test('outils : médiane, arrondi x,90, réglages bornés', () => {
  assert.equal(C.mediane([3, 1, 2]), 2);
  assert.equal(C.mediane([4, 1, 2, 3]), 2.5);
  assert.equal(C.mediane([]), null);
  assert.equal(C.versX90(5.4), 4.9);
  assert.equal(C.versX90(5.9), 5.9);
  assert.equal(C.versX90(5.95), 5.9);
  assert.deepEqual(C.reglagesConcurrence({}), C.REGLAGES_CONCURRENCE_DEFAUT);
  assert.equal(C.reglagesConcurrence({ 'mie.d4_concurrents_min': 0 }).d4Min, 2, 'hors bornes : défaut');
  assert.equal(C.reglagesConcurrence({ 'mie.d7_conservation_min_mois': '9' }).d7ConservationMin, 9);
  assert.equal(C.reglagesConcurrence({ 'mie.d8_ecart_pct': '20' }).d8EcartPct, undefined, 'réglage D8 lu par la veille');
});

/* Import par l'API : base simulée (Proxy), aucune base réelle. */
function fausseBase(repondre) {
  const requetes = [];
  const from = (table) => {
    const q = { table, ops: [] };
    requetes.push(q);
    const p = new Proxy({}, {
      get(_, k) {
        if (k === 'then') return (ok, ko) => Promise.resolve(repondre(q)).then(ok, ko);
        return (...args) => { q.ops.push([k, args]); return p; };
      },
    });
    return p;
  };
  return { requetes, doublures: { '@/lib/supabase': { supabaseAdmin: { schema: () => ({ from, rpc: () => from('rpc') }), from } } } };
}
const a = (q, op) => q.ops.some(([k]) => k === op);
const CONNUS = [{ code: 'nordic_temptations', role: 'concurrent' }, { code: 'sweets_by_svea', role: 'concurrent' }, { code: 'willys', role: 'enseigne_suedoise' }];

function scenario({ deja = false, connus = CONNUS, upsertEchoue = false } = {}) {
  const b = fausseBase((q) => {
    if (q.table === 'competitor_imports' && a(q, 'insert')) return { data: { id: 'imp-1' }, error: null };
    if (q.table === 'competitor_imports' && a(q, 'delete')) return { data: null, error: null };
    if (q.table === 'competitor_imports') return { data: deja ? [{ id: 'imp-0' }] : [], error: null };
    if (q.table === 'competitors') return { data: connus, error: null };
    if (q.table === 'competitor_observations' && upsertEchoue) return { data: null, error: { message: 'panne simulée' } };
    return { data: [], error: null };
  });
  return { b, api: chargerTs('src/lib/growth/marche/api.ts', b.doublures) };
}

test('import API : idempotent, refuse un concurrent inconnu, se rattrape après une panne', async () => {
  const ok = scenario();
  const r = await ok.api.importerConcurrence('sc', CSV, 'releves.csv', 'admin-test', AUJ);
  assert.deepEqual(r, { ok: true, deja: false, lignes: 4, concurrents: ['nordic_temptations', 'sweets_by_svea', 'willys'] });
  const up = ok.b.requetes.filter(q => q.table === 'competitor_observations');
  assert.equal(up.length, 1);
  const [lignes, options] = up[0].ops.find(([k]) => k === 'upsert')[1];
  assert.equal(options.onConflict, 'boutique_id,competitor_code,observe_le,type,sujet_cle_k');
  assert.ok(lignes.every(l => l.origine === 'csv' && l.import_id === 'imp-1' && l.boutique_id === 'sc'));
  const sources = ok.b.requetes.filter(q => q.table === 'source_status').length;
  assert.equal(sources, 2, 'concurrents et nouveautés suédoises marquées à jour');

  const deja = scenario({ deja: true });
  assert.deepEqual(await deja.api.importerConcurrence('sc', CSV, null, 'admin-test', AUJ), { ok: true, deja: true, lignes: 0, concurrents: ['nordic_temptations', 'sweets_by_svea', 'willys'] });
  assert.ok(!deja.b.requetes.some(q => q.table === 'competitor_observations'), 'fichier déjà importé : aucune écriture');

  const inconnu = scenario({ connus: CONNUS.slice(1) });
  const ri = await inconnu.api.importerConcurrence('sc', CSV, null, 'admin-test', AUJ);
  assert.equal(ri.ok, false);
  assert.match(ri.erreur, /nordic_temptations/);
  assert.ok(!inconnu.b.requetes.some(q => a(q, 'insert') || a(q, 'upsert')), 'refusé avant toute écriture');

  const panne = scenario({ upsertEchoue: true });
  await assert.rejects(panne.api.importerConcurrence('sc', CSV, null, 'admin-test', AUJ), /panne simulée/);
  const retrait = panne.b.requetes.find(q => q.table === 'competitor_imports' && a(q, 'delete'));
  assert.ok(retrait, 'empreinte retirée : le même fichier pourra être réimporté');
  assert.deepEqual(retrait.ops.find(([k]) => k === 'eq')[1], ['id', 'imp-1']);
  assert.ok(!panne.b.requetes.some(q => q.table === 'source_status'), 'source non marquée à jour après une panne');

  const mauvais = await ok.api.importerConcurrence('sc', 'pas un csv', null, 'admin-test', AUJ);
  assert.equal(mauvais.ok, false, 'fichier illisible : erreur lisible, pas d’exception');
});

test('validation d’un concurrent : code contrôlé, auteur et date enregistrés', async () => {
  const { b, api } = scenario();
  assert.deepEqual(await api.validerConcurrent('sc', "x'; drop", true, 'admin-test'), { ok: false, erreur: 'Code invalide' });
  assert.equal(b.requetes.length, 0);
  const apiVide = chargerTs('src/lib/growth/marche/api.ts', fausseBase(() => ({ data: [], error: null })).doublures);
  const vide = await apiVide.validerConcurrent('sc', 'absent', true, 'admin-test');
  assert.deepEqual(vide, { ok: false, erreur: 'Concurrent inconnu' });
  const c = fausseBase(() => ({ data: [{ code: 'onfos', valide: true }], error: null }));
  const api2 = chargerTs('src/lib/growth/marche/api.ts', c.doublures);
  assert.deepEqual(await api2.validerConcurrent('sc', 'onfos', true, 'admin-test'), { ok: true, code: 'onfos', valide: true });
  const maj = c.requetes.find(q => q.table === 'competitors').ops.find(([k]) => k === 'update')[1][0];
  assert.equal(maj.valide_par, 'admin-test');
  assert.ok(maj.valide_le);
  const avant = c.requetes.length;
  await api2.validerConcurrent('sc', 'onfos', false, 'admin-test');
  const majs = c.requetes.slice(avant).filter(q => q.table === 'competitors').map(q => q.ops.find(([k]) => k === 'update')?.[1][0]).filter(Boolean);
  const auto = majs.find(m => 'collecte' in m);
  assert.deepEqual(auto && [auto.collecte, auto.collecte_auto_statut], ['manuel', 'non_evaluee'], 'dévalider retire d’abord la collecte automatique');
  const retrait = majs.find(m => 'valide' in m);
  assert.deepEqual([retrait.valide, retrait.valide_par, retrait.valide_le], [false, null, null]);
  assert.ok(majs.indexOf(auto) < majs.indexOf(retrait), 'collecte automatique retirée avant la dévalidation');
});