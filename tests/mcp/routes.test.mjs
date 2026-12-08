import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { magasinMemoire, profils, KIERON } from './magasin-memoire.mjs';

/* Routes du back-office appelées par le MCP (condition C4 généralisée) :
   - la liste complète des routes importées, avec leur méthode, est figée ici :
     toute nouvelle route ou méthode doit passer par ce test (donc par un contre-audit) ;
   - une méthode d'écriture (POST, PUT, PATCH, DELETE) n'est appelée que dans
     l'exécuteur d'une action en deux temps (declarerTypeAction), jamais par un
     outil directement ;
   - les preuves d'anomalies et les lignes bancaires brutes ne sortent jamais
     (consigne du titulaire relayée par Supply). */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const { racine } = require('../growth/charger-ts.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');

const DOSSIER = path.join(racine, 'src', 'lib', 'mcp');
function sourcesMcp() {
  const out = [];
  const parcourir = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) parcourir(p); else if (p.endsWith('.ts')) out.push(p); } };
  parcourir(DOSSIER);
  return out;
}
function imports(src) {
  const r = [];
  const re = /import\s*\{([^}]*)\}\s*from\s*'(@\/app\/api\/[^']+)'/g;
  let m;
  while ((m = re.exec(src))) {
    for (const brut of m[1].split(',').map(s => s.trim()).filter(Boolean)) {
      const [methode, alias] = brut.split(/\s+as\s+/);
      r.push({ methode, alias: alias || methode, route: m[2].replace(/^@\/app\/api\//, '').replace(/\/route$/, '') });
    }
  }
  return r;
}
/** Zones [début, fin] des appels declarerTypeAction({ … }) d'un fichier. */
function zonesActions(src) {
  const zones = [];
  let i = src.indexOf('declarerTypeAction(');
  while (i >= 0) {
    let p = i + 'declarerTypeAction'.length, prof = 0;
    for (; p < src.length; p++) {
      if (src[p] === '(') prof++;
      else if (src[p] === ')') { prof--; if (prof === 0) break; }
    }
    zones.push([i, p]);
    i = src.indexOf('declarerTypeAction(', p);
  }
  return zones;
}

test('routes importées par le MCP : liste et méthodes figées', () => {
  const vu = [];
  for (const f of sourcesMcp()) for (const x of imports(readFileSync(f, 'utf8'))) vu.push(`${x.methode} ${x.route}`);
  assert.deepEqual(vu.sort(), [
    'GET admin/conversion-drapeaux',
    'GET admin/conversion-intelligence',
    'GET admin/paniers',
    'GET admin/paniers-en-cours',
    'GET email',
    'GET growth/acquisition',
    'GET growth/actions',
    'GET growth/actions/[id]',
    'GET growth/etat',
    'GET growth/journal',
    'GET growth/marche',
    'GET growth/marche/veille',
    'GET growth/redaction',
    'GET growth/redaction/[id]',
    'GET growth/redaction/[id]',
    'GET orders/[id]',
    'GET orders/[id]',
    'GET products/[id]',
    'GET supply/achats',
    'GET supply/direction',
    'GET supply/opportunites',
    'GET supply/opportunites',
    'GET supply/prix',
    'GET supply/rentabilite',
    'GET supply/transport',
    'GET supply/transport',             // point 3, Supply F3 : date de début de tournée d'un voyage (lecture seule)
    'PATCH growth/redaction/[id]',
    'PATCH growth/redaction/[id]',
    'POST admin/conversion-drapeaux',   // point 3 (8/12) : interrupteur commercial, double clé entière
    'POST email',
    'POST growth/actions/[id]',
    'POST inbox/send',
    'POST marketing',
    'POST orders/[id]/refund',
    'POST pages',
    'POST products',
    'POST stock/movement',
    'POST supply/achats',
    'POST supply/opportunites',
    'POST supply/parametres',           // point 3 (8/12) : réglages Supply, liste fermée, portée finance
    'PUT contacts/[id]',                // point 3 (8/12) : fiche fournisseur, liste blanche de champs
    'PUT marketing',
    'PUT products/[id]',
    'PUT products/[id]',
  ]);
});

test('une route d’écriture n’est appelée que dans l’exécuteur d’une action confirmée', () => {
  let ecritures = 0;
  for (const f of sourcesMcp()) {
    const src = readFileSync(f, 'utf8');
    const nom = path.relative(racine, f);
    const zones = zonesActions(src);
    for (const x of imports(src).filter(i => i.methode !== 'GET')) {
      const re = new RegExp(`\\b${x.alias}\\b`, 'g');
      let m, usages = 0;
      const dansAction = (i) => zones.some(([a, b]) => i > a && i < b);
      while ((m = re.exec(src))) {
        if (src.lastIndexOf('import', m.index) > src.lastIndexOf('\n', m.index)) continue; // ligne d'import
        usages++;
        if (dansAction(m.index)) continue;
        // Toléré dans une fonction-relais de premier niveau… si elle-même n'est appelée que par des exécuteurs.
        const debut = src.lastIndexOf('\nasync function ', m.index) >= 0 ? src.lastIndexOf('\nasync function ', m.index) : src.lastIndexOf('\nfunction ', m.index);
        const relais = debut >= 0 ? /function\s+(\w+)\s*\(/.exec(src.slice(debut, debut + 80))?.[1] : null;
        assert.ok(relais, `${nom} : ${x.methode} ${x.route} (${x.alias}) utilisé hors d’un exécuteur d’action`);
        const reRelais = new RegExp(`\\b${relais}\\s*\\(`, 'g');
        let n, appels = 0;
        while ((n = reRelais.exec(src))) {
          if (/function\s+$/.test(src.slice(Math.max(0, n.index - 12), n.index))) continue; // la définition
          appels++;
          assert.ok(dansAction(n.index), `${nom} : ${relais}() (relais de ${x.methode} ${x.route}) appelé hors d’un exécuteur d’action`);
        }
        assert.ok(appels > 0, `${nom} : relais ${relais} jamais appelé`);
      }
      assert.ok(usages > 0, `${nom} : ${x.alias} importé mais jamais utilisé`);
      ecritures++;
    }
  }
  assert.equal(ecritures, 18);
});

test('anomalies Supply : jamais la colonne preuve, jamais de lignes bancaires brutes', () => {
  for (const f of sourcesMcp()) {
    const src = readFileSync(f, 'utf8');
    const nom = path.relative(racine, f);
    assert.ok(!/api\/supply\/(anomalies|banque)/.test(src), `${nom} : route anomalies ou banque importée`);
    assert.ok(!/\blireBanque\b|from\('banque_lignes'\)/.test(src), `${nom} : lignes bancaires lues`);
    const re = /from\('anomalies'\)\.select\('([^']*)'/g;
    let m;
    while ((m = re.exec(src))) {
      assert.ok(!/\*|preuve/.test(m[1]), `${nom} : anomalies lues avec « ${m[1]} »`);
    }
  }
});

test('finance_anomalies : la preuve ne sort pas, même si la base la renvoie', async () => {
  const selects = [];
  const anomalie = { id: 'a1', cle: 'banque:REF-SECRETE', type: 'paiement_sans_facture', gravite: 'haute', objet: 'Paiement fournisseur', montant_minor: 1234, devise: 'EUR', etat: 'ouverte', explication: null, vue_premiere: '2026-12-01', vue_derniere: '2026-12-06', preuve: { libelle: 'LIBELLE-BANCAIRE-BRUT', piece: 'PIECE-42' } };
  const chaine = () => {
    const r = new Proxy(function () {}, {
      get(_c, p) {
        if (p === 'then') return (ok) => ok({ data: [anomalie], error: null, count: 1 });
        if (p === 'select') return (cols) => { selects.push(cols); return r; };
        return () => r;
      },
      apply() { return r; },
    });
    return r;
  };
  const db = { from: chaine, schema: () => ({ from: chaine }) };
  const m = magasinMemoire(); profils(m);
  const acteur = { userId: KIERON, libelle: 'Kieron', emailMasque: null, clientId: 'c1', assistant: 'claude', niveau: 1, domaines: new Set(['finance']), outilsInterdits: new Set(), natureJeton: 'acces' };
  const e = { acteur, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 200000, contexte: { magasin: m, config: configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' }), reglages: await m.reglages(), pont: null, maintenant: new Date('2026-12-07T10:00:00Z'), db } };
  const r = (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'finance_anomalies', arguments: {} } }, e)).result;
  assert.equal(r.isError, false, r.content[0].text);
  const texte = r.content.map(c => c.text).join('\n');
  for (const s of ['LIBELLE-BANCAIRE-BRUT', 'PIECE-42', 'REF-SECRETE', 'preuve"']) assert.ok(!texte.includes(s), s);
  assert.ok(selects.every(c => !/preuve|\*/.test(c)), selects.join(' | '));
  assert.deepEqual(r.structuredContent.donnees.anomalies[0].montant_eur, 12.34);
});
