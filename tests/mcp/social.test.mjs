import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON } from './magasin-memoire.mjs';

/* Lot 7 : publications sociales préparées, jamais publiées. Aucune route
   d'écriture : la proposition va dans mcp.propositions, le titulaire publie. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');
const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const P1 = 'f2200000-0000-4000-8000-000000000001';
const P2 = 'f2200000-0000-4000-8000-000000000002';

function requete(lignes) {
  const filtres = [];
  const ch = { select: () => ch, in: (k, vs) => { filtres.push(r => vs.includes(r[k])); return ch; },
    then: (ok, ko) => Promise.resolve({ data: lignes().filter(x => filtres.every(f => f(x))), error: null }).then(ok, ko) };
  return ch;
}
function monde() {
  const m = magasinMemoire(); profils(m);
  const tables = {
    promo_codes: [{ code: 'FIKA10', is_active: true, valid_from: '2026-12-01', valid_until: '2026-12-31' }, { code: 'VIEUX', is_active: true, valid_from: '2026-01-01', valid_until: '2026-02-01' },
      { code: 'ETEINT', is_active: false, valid_from: null, valid_until: null }, { code: 'BIENTOT', is_active: true, valid_from: '2026-12-20', valid_until: null },
      { code: 'EPUISE', is_active: true, valid_from: null, valid_until: null, max_uses: 10, used_count: 10 }],
    products: [{ id: P1, name_fr: 'Kanelbulle', is_active: true }, { id: P2, name_fr: 'Daim', is_active: false }],
  };
  const pont = { appeler: async () => { throw new Error('aucune route ne doit être appelée'); } };
  return { m, tables, pont, db: { from: (t) => requete(() => tables[t] || []) } };
}
const acteur = (m, niveau) => ({ userId: KIERON, libelle: 'Kieron', emailMasque: null, clientId: 'c-k', assistant: 'claude', niveau, domaines: new Set(m.t.profils.get(KIERON).domaines), outilsInterdits: new Set(), natureJeton: 'acces' });
async function appel(w, a, args, maintenant = new Date('2026-12-08T08:00:00Z')) {
  const env = { acteur: a, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: w.m, config: C, reglages: await w.m.reglages(), pont: w.pont, maintenant, db: w.db } };
  return (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'social_preparer_publication', arguments: args } }, env)).result;
}
const base = { plateforme: 'instagram', texte: 'La fika du dimanche : kanelbulle et café. Avec le code FIKA10 ce mois-ci.', visuel: 'Kanelbulle sur une assiette en bois, lumière d’hiver', produits: [P1], date_souhaitee: '2026-12-13', hashtags: ['fika', 'kanelbulle'] };

test('publication préparée : rangée dans les propositions, rien n’est publié', async () => {
  const w = monde();
  const r = await appel(w, acteur(w.m, 2), base);
  assert.equal(r.isError, false, r.content[0].text);
  assert.equal(r.structuredContent.donnees.statut, 'préparée, non publiée');
  const p = Array.from(w.m.t.propositions.values())[0];
  assert.equal(p.type, 'publication_sociale');
  assert.deepEqual(p.contenu.produits, [{ id: P1, nom: 'Kanelbulle' }]);
  assert.deepEqual(p.contenu.codes_cites, ['FIKA10']);
  assert.match(p.titre, /^Instagram — 2026-12-13 — /);
});

test('refus : code inventé ou expiré, produit retiré, donnée personnelle, date passée, niveau 1', async () => {
  for (const [args, motif] of [
    [{ ...base, texte: 'Profitez du code NOEL50 !' }, /NOEL50/],
    [{ ...base, texte: 'Profitez du code VIEUX ce soir !' }, /VIEUX/],
    [{ ...base, produits: [P2] }, /retiré de la vente/],
    [{ ...base, texte: 'Écrivez-nous à contact@exemple.fr pour commander' }, /adresse e-mail/],
    [{ ...base, date_souhaitee: '2026-12-01' }, /passée/],
  ]) {
    const w = monde();
    const r = await appel(w, acteur(w.m, 2), args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(r.content[0].text, motif);
    assert.equal(w.m.t.propositions.size, 0);
  }
  const w = monde();
  assert.equal((await appel(w, acteur(w.m, 1), base)).isError, true);
});

// ─── Contre-audit Conversion : chaque contrôle tenu par un test ─────
test('refus : visuel ou hashtag porteur d’une donnée personnelle ; code éteint, pas encore valable, épuisé ; code écrit en minuscules lu quand même', async () => {
  for (const [args, motif] of [
    [{ ...base, visuel: 'Photo envoyée par le 06 12 34 56 78' }, /numéro de téléphone/],
    [{ ...base, hashtags: ['fika', '0612345678'] }, /numéro de téléphone/],
    [{ ...base, texte: 'Profitez du code ETEINT ce week-end !' }, /ETEINT/],
    [{ ...base, texte: 'Profitez du code BIENTOT ce week-end !' }, /BIENTOT/],
    [{ ...base, texte: 'Profitez du code EPUISE ce week-end !' }, /EPUISE/],
    [{ ...base, texte: 'Profitez du code noel50 ce week-end !' }, /NOEL50/],
  ]) {
    const w = monde();
    const r = await appel(w, acteur(w.m, 2), args);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(r.content[0].text, motif);
    assert.equal(w.m.t.propositions.size, 0);
  }
  const w = monde();
  const r = await appel(w, acteur(w.m, 2), { ...base, texte: 'La fika du dimanche, avec le code fika10 ce mois-ci.' });
  assert.equal(r.isError, false, r.content[0].text);
  assert.deepEqual(r.structuredContent.donnees.codes_cites, ['FIKA10']);
});

const sansDate = (({ date_souhaitee: _d, ...reste }) => reste)(base);
test('jour de Paris : le 9 à 0 h 30, une date au 8 est passée ; le 1er janvier à 0 h 30, un code valable jusqu’au 31 décembre ne l’est plus', async () => {
  let w = monde();
  let r = await appel(w, acteur(w.m, 2), { ...base, date_souhaitee: '2026-12-08' }, new Date('2026-12-08T23:30:00Z'));
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /passée/);
  w = monde();
  r = await appel(w, acteur(w.m, 2), sansDate, new Date('2026-12-31T23:30:00Z'));
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /FIKA10/);
  w = monde();
  r = await appel(w, acteur(w.m, 2), sansDate, new Date('2026-12-31T22:30:00Z'));
  assert.equal(r.isError, false, r.content[0].text);
});

test('plafond : 10 publications préparées par jour, la 11e refusée', async () => {
  const w = monde();
  for (let i = 0; i < 10; i++) assert.equal((await appel(w, acteur(w.m, 2), { ...base, texte: `${base.texte} (${i})` })).isError, false, String(i));
  const r = await appel(w, acteur(w.m, 2), base);
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /10 publications/);
  assert.equal(w.m.t.propositions.size, 10);
});