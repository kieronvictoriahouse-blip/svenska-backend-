const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs } = require('./growth/charger-ts.cjs');

/* Double clé du Conversion Engine : clé technique (environnement) +
   interrupteur commercial journalisé. Base simulée, environnements fictifs. */

const JETON = 'j'.repeat(40);
const ENV_GO = { CONVERSION_GROWTH_READ_TOKEN: JETON };

function base({ lignes = [], erreurLecture = false, panne = false } = {}) {
  const ecrits = [];
  const from = (table) => {
    if (panne) throw new Error('base injoignable');
    const q = { table, filtres: [] };
    const chaine = {
      select() { return chaine; }, eq(c, v) { q.filtres.push([c, v]); return chaine; }, order() { return chaine; }, limit() { return chaine; },
      upsert(ligne, opts) { ecrits.push({ table, ligne, opts }); q.upsert = ligne; return chaine; },
      single() { return Promise.resolve({ data: q.upsert, error: null }); },
      then(ok, ko) {
        const data = table === 'conversion_interrupteurs' ? lignes : [];
        return Promise.resolve(erreurLecture ? { data: null, error: { message: 'relation absente' } } : { data, error: null }).then(ok, ko);
      },
    };
    return chaine;
  };
  return { ecrits, doublures: { '@/lib/supabase': { supabaseAdmin: { from } }, '@/lib/boutique': { BOUTIQUE_DEFAUT: 'sc' } } };
}
const charger = (b) => chargerTs('src/lib/conversion/interrupteurs.ts', b.doublures);
const ligne = (code, actif = true, decision = actif ? 'go' : null) => ({ code, actif, motif: 'Recette faite, accord titulaire', decision, modifie_par: 'admin', modifie_le: '2026-12-07T16:00:00Z' });

test('drapeauActif : les deux clés, sinon éteint', async () => {
  const allume = base({ lignes: [ligne('lecture_growth'), ligne('offres'), ligne('achat_direct', true, 'go_conditions'), ligne('racheter')] });
  const I = charger(allume);
  assert.equal(await I.drapeauActif('lecture_growth', { env: ENV_GO }), true, 'GO + variable + interrupteur');
  assert.equal(await I.drapeauActif('lecture_growth', { env: {} }), false, 'sans clé technique');
  assert.equal(await I.drapeauActif('lecture_growth', { env: { CONVERSION_GROWTH_READ_TOKEN: 'court' } }), false, 'clé technique trop courte');
  assert.equal(await I.drapeauActif('offres', { env: { CONVERSION_CATALOGUE_OFFRES: '{}', CONVERSION_PILOTE_OFFRES: '{}', CONVERSION_AFFECTATION_CLE: 'k' } }), false, 'NO-GO : jamais actif, même avec les deux clés');
  assert.equal(await I.drapeauActif('achat_direct', { env: {} }), true, 'vitrine : la clé technique (SD_SITE) est lue par la vitrine');
  assert.equal(await I.drapeauActif('racheter', { env: {} }), false, 'vitrine NO-GO');
  assert.equal(await I.drapeauActif('recette', { env: { CONVERSION_RECIPE_MODE: '1' } }), false, 'interdit');
  assert.equal(await I.drapeauActif('inconnu', { env: ENV_GO }), false);
  assert.equal(await charger(base({ lignes: [ligne('lecture_growth', false)] })).drapeauActif('lecture_growth', { env: ENV_GO }), false, 'interrupteur éteint');
  assert.equal(await charger(base()).drapeauActif('lecture_growth', { env: ENV_GO }), false, 'ligne absente');
  assert.equal(await charger(base({ lignes: [ligne('lecture_growth')], erreurLecture: true })).drapeauActif('lecture_growth', { env: ENV_GO }), false, 'table absente ou erreur');
  assert.equal(await charger(base({ panne: true })).drapeauActif('lecture_growth', { env: ENV_GO }), false, 'base injoignable');
});

test('décision gardée à l’allumage ; fonction déjà en service jamais coupée (contre-audit Supply)', async () => {
  // Allumé sous une autre décision (GO sous conditions, ou avant un NO-GO puis un nouveau GO) : sans effet.
  const autre = charger(base({ lignes: [ligne('lecture_growth', true, 'go_conditions'), ligne('achat_direct', true, 'go')] }));
  assert.equal(await autre.drapeauActif('lecture_growth', { env: ENV_GO }), false, 'décision changée depuis l’allumage');
  assert.deepEqual(await autre.etatVitrine(), { achat_direct: false, racheter: false }, 'vitrine : même règle');
  assert.equal(await charger(base({ lignes: [{ ...ligne('lecture_growth'), decision: null }] })).drapeauActif('lecture_growth', { env: ENV_GO }), false, 'sans décision gardée');
  // Paniers conformes (en service) : aucun interrupteur, jamais coupé, même base injoignable.
  const I = charger(base({ panne: true }));
  assert.ok(!I.CODES_INTERRUPTEUR.includes('paniers_conformes'));
  assert.equal(await I.drapeauActif('paniers_conformes', { env: {} }), true);
  const r = await charger(base()).basculer('paniers_conformes', false, null, 'id-admin', { env: {} });
  assert.deepEqual(r, { ok: false, erreur: 'Fonction inconnue' });
});

test('basculer : allumer exige GO, la clé technique et un motif ; éteindre, jamais refusé', async () => {
  const b = base();
  const I = charger(b);
  let r = await I.basculer('offres', true, 'Je veux tester les offres maintenant', 'admin', { env: {} });
  assert.equal(r.ok, false);
  assert.match(r.erreur, /NO-GO/);
  r = await I.basculer('recette', true, 'Motif assez long pour passer', 'admin', { env: {} });
  assert.equal(r.ok, false, 'recette : aucun interrupteur');
  r = await I.basculer('lecture_growth', true, 'Branchement de la lecture Growth', 'admin', { env: {} });
  assert.match(r.erreur, /Clé technique absente/);
  r = await I.basculer('lecture_growth', true, 'court', 'admin', { env: ENV_GO });
  assert.match(r.erreur, /Motif écrit requis/);
  r = await I.basculer('lecture_growth', true, 'Branchement   de la lecture\nGrowth', '', { env: ENV_GO });
  assert.match(r.erreur, /Auteur requis/);
  assert.equal(b.ecrits.length, 0, 'aucun refus n’écrit en base');
  r = await I.basculer('lecture_growth', true, 'Branchement   de la lecture\nGrowth', 'id-admin', { env: ENV_GO, maintenant: new Date('2026-12-07T16:00:00Z') });
  assert.equal(r.ok, true);
  assert.deepEqual(b.ecrits[0].ligne, { boutique_id: 'sc', code: 'lecture_growth', actif: true, motif: 'Branchement de la lecture Growth', decision: 'go', modifie_par: 'id-admin', modifie_le: '2026-12-07T16:00:00.000Z' });
  assert.equal(b.ecrits[0].opts.onConflict, 'boutique_id,code');
  r = await I.basculer('offres', false, null, 'admin', { env: {} });
  assert.equal(r.ok, true, 'éteindre une fonction NO-GO est toujours possible, sans motif');
  assert.equal(b.ecrits.at(-1).ligne.decision, null, 'éteint : aucune décision gardée');
  r = await I.basculer('achat_direct', true, 'Recette fr/en/sv faite, accord du titulaire', 'admin', { env: {} });
  assert.equal(r.ok, true, 'achat direct : GO sous conditions, clé technique côté vitrine');
  assert.equal(b.ecrits.at(-1).ligne.decision, 'go_conditions');
});

test('route publique de la vitrine : booléens des seules fonctions de vitrine', async () => {
  const I = charger(base({ lignes: [ligne('achat_direct', true, 'go_conditions'), ligne('racheter'), ligne('lecture_growth')] }));
  assert.deepEqual(await I.etatVitrine(), { achat_direct: true, racheter: false });
  assert.deepEqual(await charger(base({ erreurLecture: true })).etatVitrine(), { achat_direct: false, racheter: false });
  const b = base({ lignes: [ligne('achat_direct', true, 'go_conditions')] });
  const route = chargerTs('src/app/api/conversion/drapeaux/route.ts', { ...b.doublures });
  const res = await route.GET();
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  const corps = await res.json();
  assert.equal(corps.version, 1);
  assert.equal(typeof corps.fonctions.achat_direct, 'boolean');
  assert.ok(!JSON.stringify(corps).includes('admin'), 'ni auteur ni motif dans la route publique');
});

test('route admin : POST journalisé au nom de l’administrateur, refus en 400', async () => {
  const b = base();
  let admin = null;
  const route = chargerTs('src/app/api/admin/conversion-drapeaux/route.ts', { ...b.doublures, '@/lib/auth': { requireAuth: async () => admin } });
  const req = (corps) => ({ json: async () => corps });
  assert.equal((await route.POST(req({ code: 'offres', actif: false }))).status, 401);
  admin = { id: 'u1', email: 'titulaire@example.com' };
  assert.equal((await route.POST(req({ code: 'offres' }))).status, 400);
  assert.equal((await route.POST({ json: async () => { throw new Error('x'); } })).status, 400);
  const refus = await route.POST(req({ code: 'offres', actif: true, motif: 'Tester les offres sur la boutique' }));
  assert.equal(refus.status, 400);
  const ok = await route.POST(req({ code: 'offres', actif: false }));
  assert.equal(ok.status, 200);
  assert.equal(b.ecrits.at(-1).ligne.modifie_par, 'u1', 'identifiant du compte, jamais l’e-mail (journal ineffaçable)');
  const get = await route.GET(req(null));
  const corps = await get.json();
  assert.equal(corps.moi, 'u1');
  assert.ok(!JSON.stringify(corps).includes('titulaire@example.com'), 'aucune adresse e-mail renvoyée');
  assert.equal(corps.interrupteurs.find((i) => i.code === 'achat_direct').vitrine, true);
});

test('registre ↔ migration : mêmes codes d’interrupteur', () => {
  const I = charger(base());
  const sql = fs.readFileSync(path.join(__dirname, '..', 'supabase/migrations/20261207170000_conversion_interrupteurs.sql'), 'utf8');
  const liste = sql.match(/code\s+text\s+NOT NULL CHECK \(code IN \(([^)]*)\)\)/)[1].match(/'([a-z_]+)'/g).map(s => s.slice(1, -1));
  assert.deepEqual([...liste].sort(), [...I.CODES_INTERRUPTEUR].sort());
});

test('statique : aucun appel existant n’est basculé sur la double clé dans ce lot', () => {
  const racine = path.join(__dirname, '..', 'src');
  const trouves = [];
  const parcourir = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach(e => {
    const p = path.join(d, e.name);
    if (e.isDirectory()) parcourir(p); else if (/\.(ts|tsx)$/.test(e.name) && /drapeauActif\(/.test(fs.readFileSync(p, 'utf8'))) trouves.push(path.relative(racine, p).replace(/\\/g, '/'));
  });
  parcourir(racine);
  assert.deepEqual(trouves, ['lib/conversion/interrupteurs.ts'], 'le passage à drapeauActif se fait fonction par fonction, avec sa recette');
});
