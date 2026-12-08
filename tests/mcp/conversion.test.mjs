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
const { CLES_PANIERS, CLES_PANIER_DETAIL } = charger('src/lib/mcp/outils/conversion.ts');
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
    'GET @/app/api/admin/paniers-en-cours/route',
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

test('conversion_paniers_detail (fiche du 8/12) : lignes anonymes par liste blanche, 50 paniers et 7 jours au plus, lecture seule', async () => {
  const outil = OUTILS.find(o => o.nom === 'conversion_paniers_detail');
  assert.ok(outil);
  assert.equal(outil.niveau, 1);
  assert.equal(outil.domaine, 'conversion');
  assert.equal(outil.lectureSeule, true);
  assert.ok(!outil.finance);
  assert.deepEqual([...CLES_PANIER_DETAIL], ['libelle', 'jour', 'numero', 'etape', 'cree_le', 'derniere_activite', 'nb_articles', 'total', 'articles', 'retires']);
  const panier = (n) => ({
    libelle: `Panier n° ${n} du 08/12`, jour: '2026-12-08', numero: n, etape: 'ouvert', cree_le: '2026-12-08T09:00:00.000Z', derniere_activite: '2026-12-08T09:05:00.000Z',
    nb_articles: 2, total: 9.8, articles: [{ nom: 'Kex', quantite: 2, prix_unitaire: 4.9, total_ligne: 9.8, photo: '/img/kex.jpg', id: 'p1' }],
    retires: [{ nom: 'Daim', quantite: 1, t: '2026-12-08T09:03:12Z' }],
    // Clés qu'une évolution de la route pourrait ajouter : elles ne doivent jamais sortir.
    panier_id: 'abcdef12-3456-4789-8abc-def012345678', base: 'sans_accord', ip: '203.0.113.9', email: 'x@example.com',
  });
  const appels = [];
  const reponse = { genere_le: '2026-12-08T10:00:00Z', periode: '7j', etape: 'tous', mode: 'tous', conservation_jours: 7,
    badge: { actifs: 1, valeur: 9.8 }, compteurs: { ouvert: 60, sommeil: 0, paiement: 0, vide: 0, converti: 0 }, total: 60,
    paniers: Array.from({ length: 60 }, (_, i) => panier(i + 1)), erreurs: [], secret_futur: 'x' };
  const e = await env({ async appeler(_route, opts) { appels.push(opts); return { statut: 200, json: reponse }; } }, ['conversion']);
  const appel = async (args) => (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'conversion_paniers_detail', arguments: args } }, e)).result;
  assert.ok((await appel({ limite: 51 })).isError, 'plus de 50 paniers refusé');
  assert.ok((await appel({ periode: '30j' })).isError, 'plus de 7 jours refusé');
  assert.ok((await appel({ boutique: 'autre' })).isError);
  assert.equal(appels.length, 0);
  const r = await appel({});
  assert.equal(r.isError, false, r.content[0].text);
  assert.deepEqual(appels[0].query, { periode: '7j', etape: 'tous', limite: 50 });
  assert.equal(appels[0].methode ?? 'GET', 'GET');
  assert.equal(appels[0].chemin, '/api/admin/paniers-en-cours');
  const d = r.structuredContent.donnees;
  assert.equal(d.paniers.length, 50);
  assert.equal(d.total, 60);
  for (const p of d.paniers) {
    assert.deepEqual(Object.keys(p).sort(), [...CLES_PANIER_DETAIL].sort());
    assert.deepEqual(Object.keys(p.articles[0]).sort(), ['nom', 'prix_unitaire', 'quantite', 'total_ligne']);
    assert.deepEqual(Object.keys(p.retires[0]).sort(), ['nom', 'quantite']);
  }
  const texte = JSON.stringify(r.structuredContent);
  for (const interdit of ['abcdef12', 'sans_accord', '203.0.113.9', 'example.com', 'secret_futur', 'photo', '09:03:12']) assert.ok(!texte.includes(interdit), interdit);
  assert.equal(r.structuredContent.statut_donnees, 'reel');
  assert.ok(r.structuredContent.avertissements.some(a => /60 paniers correspondent ; 50 renvoyés/.test(a)));
  // Voie fermée : « manquant » ; lecture incomplète avec des paniers : « mixte ».
  const ferme = await env({ async appeler() { return { statut: 200, json: { ...reponse, mode: 'off', paniers: [], total: 0 } }; } }, ['conversion']);
  assert.equal((await proto.traiterMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'conversion_paniers_detail', arguments: {} } }, ferme)).result.structuredContent.statut_donnees, 'manquant');
  const partiel = await env({ async appeler() { return { statut: 200, json: { ...reponse, erreurs: ['noms des produits illisibles'] } }; } }, ['conversion']);
  assert.equal((await proto.traiterMessage({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'conversion_paniers_detail', arguments: {} } }, partiel)).result.structuredContent.statut_donnees, 'mixte');
});
