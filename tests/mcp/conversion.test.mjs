import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { magasinMemoire, profils, KIERON } from './magasin-memoire.mjs';

/* Outils Conversion (conditions C3 et C4 du contre-audit Conversion) :
   - C4 : quelles routes et quelles méthodes le MCP importe, figé ici ;
     aucune bascule, aucun mode recette, aucune route d'écriture Conversion ;
   - C3 : les paniers ne sortent que par une liste blanche de 7 clés. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const { racine } = require('../growth/charger-ts.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const { CLES_PANIERS } = charger('src/lib/mcp/outils/conversion.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');

const DOSSIER = path.join(racine, 'src', 'lib', 'mcp');
const sourcesMcp = () => {
  const out = [];
  const parcourir = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) parcourir(p); else if (p.endsWith('.ts')) out.push(p); } };
  parcourir(DOSSIER);
  return out;
};
const importsRoutes = (fichier) => {
  const src = readFileSync(fichier, 'utf8');
  const r = [];
  const re = /import\s*\{([^}]*)\}\s*from\s*'(@\/app\/api\/[^']+)'/g;
  let m;
  while ((m = re.exec(src))) for (const n of m[1].split(',').map(s => s.trim().split(/\s+as\s+/)[0]).filter(Boolean)) r.push(`${n} ${m[2]}`);
  return r.sort();
};

test('C4 : routes Conversion importées par le MCP, méthodes figées (lecture seule)', () => {
  assert.deepEqual(importsRoutes(path.join(DOSSIER, 'outils', 'conversion.ts')), [
    'GET @/app/api/admin/conversion-drapeaux/route',
    'GET @/app/api/admin/conversion-intelligence/route',
    'GET @/app/api/admin/paniers/route',
  ]);
  const src = readFileSync(path.join(DOSSIER, 'outils', 'conversion.ts'), 'utf8');
  assert.match(src, /from '@\/lib\/conversion\/garde-fou-rentabilite'/);
  assert.match(src, /from '@\/lib\/conversion\/garde-fou-sources'/);
});

test('C4 : aucun fichier MCP n’importe une bascule, un mode recette ou une route d’écriture Conversion', () => {
  for (const f of sourcesMcp()) {
    const src = readFileSync(f, 'utf8');
    const nom = path.relative(racine, f);
    for (const interdit of [/\bbasculer\b/, /simulation-pilote/, /pilote-offres-recette/, /CONVERSION_GROWTH_READ_TOKEN/]) assert.ok(!interdit.test(src), `${nom} : ${interdit}`);
    for (const imp of importsRoutes(f)) {
      // Seule exception (point 3 du titulaire, 8/12, route donnée par Conversion) : l'interrupteur commercial, écrit par
      // la route du back-office (double clé entière) depuis l'exécuteur d'une action confirmée de pilotage.ts.
      if (imp === 'POST @/app/api/admin/conversion-drapeaux/route' && path.basename(f) === 'pilotage.ts') continue;
      if (/conversion|paniers/.test(imp)) assert.ok(imp.startsWith('GET '), `${nom} : ${imp}`);
    }
  }
});

test('Titulaire 8/12 « aucune transmission aux moteurs IA » : aucun contenu de panier ne sort par le MCP', () => {
  // Ni outil « panier par panier », ni route ou table du détail des paniers (Paniers en cours, Paniers Live, live_carts).
  for (const o of OUTILS) assert.ok(!/paniers?_(detail|live|en_cours)/.test(o.nom), o.nom);
  for (const f of sourcesMcp()) {
    const src = readFileSync(f, 'utf8');
    const nom = path.relative(racine, f);
    for (const interdit of [/paniers-en-cours/, /paniers-live/, /paniers_operationnels/, /live_carts/, /sd_panier_op/]) assert.ok(!interdit.test(src), `${nom} : ${interdit}`);
  }
  // conversion_paniers : agrégats seulement, jamais la partie « direct » ni l'ancien détail « paniers » de la route.
  assert.ok(!CLES_PANIERS.includes('direct') && !CLES_PANIERS.includes('paniers'));
});

function env(pont, domaines) {
  const m = magasinMemoire(); profils(m);
  const acteur = { userId: KIERON, libelle: 'Kieron', emailMasque: null, clientId: 'c1', assistant: 'claude', niveau: 1, domaines: new Set(domaines), outilsInterdits: new Set(), natureJeton: 'acces' };
  return m.reglages().then(reglages => ({ acteur, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 200000, contexte: { magasin: m, config: configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' }), reglages, pont, maintenant: new Date('2026-12-07T10:00:00Z'), db: null } }));
}

test('C3 : conversion_paniers ne renvoie que les 7 clés d’agrégats, jamais un panier', async () => {
  assert.deepEqual([...CLES_PANIERS], ['genere_le', 'heures', 'seuil', 'maintenant', 'periode', 'historique', 'commandes']);
  const appels = [];
  const pont = {
    async appeler(_route, opts) {
      appels.push(opts);
      return { statut: 200, json: {
        genere_le: '2026-12-07T10:00:00Z', heures: 168, seuil: 3, maintenant: { ouverts: 4 }, periode: { demarres: 10 }, historique: [{ jour: '2026-12-06', paiements: 5 }], commandes: [{ jour: '2026-12-06', payees: 3 }],
        direct: [{ id: 'p1', produits: ['x'] }], paniers: [{ id: 'p2' }], nouveau_detail: [{ panier: 'p3', session: 's' }], visiteurs: [{ id: 'v' }],
      } };
    },
  };
  const e = await env(pont, ['conversion']);
  const r = (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'conversion_paniers', arguments: { jours: 7 } } }, e)).result;
  assert.equal(r.isError, false, r.content[0].text);
  assert.deepEqual(Object.keys(r.structuredContent.donnees).sort(), [...CLES_PANIERS].sort());
  assert.equal(appels.length, 1);
  assert.equal(appels[0].methode ?? 'GET', 'GET');
});

test('conversion_synthese : période du/au complète, « au » inclus → borne exclue du lendemain, pas de boutique', async () => {
  const appels = [];
  const e = await env({ async appeler(_r, opts) { appels.push(opts); return { statut: 200, json: { commandes: {} } }; } }, ['conversion']);
  const appel = async (args) => (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'conversion_synthese', arguments: args } }, e)).result;
  assert.ok((await appel({ du: '2026-11-01' })).isError);
  assert.ok((await appel({ au: '2026-11-30' })).isError);
  assert.ok((await appel({ boutique: 'autre' })).isError);
  assert.equal(appels.length, 0);
  assert.equal((await appel({ du: '2026-11-01', au: '2026-11-30' })).isError, false);
  assert.deepEqual(appels[0].query, { from: '2026-11-01', to: '2026-12-01' });
  assert.equal(appels[0].methode ?? 'GET', 'GET');
});

test('conversion_simuler_commande : portée finance exigée', async () => {
  const e = await env({ async appeler() { return { statut: 500, json: null }; } }, ['conversion']);
  const liste = (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, e)).result.tools.map(t => t.name);
  assert.ok(liste.includes('conversion_paniers'));
  assert.ok(!liste.includes('conversion_simuler_commande'));
  const r = (await proto.traiterMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'conversion_simuler_commande', arguments: {} } }, e)).result;
  assert.ok(r.isError && /financ/i.test(r.content[0].text));
});
