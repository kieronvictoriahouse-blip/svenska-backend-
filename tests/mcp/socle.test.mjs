import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

/* Socle MCP : validation des schémas, registre des outils, protocole
   JSON-RPC (découverte filtrée par droits, refus, arrêt, plafond). Aucune
   base, aucun réseau. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const schema = charger('src/lib/mcp/schema.ts');
const proto = charger('src/lib/mcp/protocole.ts');
const registre = charger('src/lib/mcp/outils/index.ts');
const conf = charger('src/lib/mcp/config.ts');

const acteur = (niveau, domaines = registre.OUTILS.map(o => o.domaine), interdits = []) => ({
  userId: 'u1', libelle: 'Test', emailMasque: null, clientId: 'c1', assistant: 'claude', niveau,
  domaines: new Set(domaines), outilsInterdits: new Set(interdits), natureJeton: 'acces',
});

function env(a, extra = {}) {
  return {
    acteur: a, outils: registre.OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000,
    contexte: { magasin: null, config: { actif: true, origine: 'https://x.test', ressource: 'https://x.test/api/mcp', originesNavigateur: [] }, reglages: {}, pont: null, maintenant: new Date(), db: null },
    ...extra,
  };
}

test('schéma : types, bornes, objets fermés, clés interdites, caractères de contrôle', () => {
  const s = schema.S.objet({ n: schema.S.entier('n', 1, 10), t: schema.S.texte('t', 5), d: schema.S.date('d'), u: schema.S.uuid('u'), l: schema.S.liste('l', schema.S.texte('x', 3), 2) }, ['n']);
  assert.deepEqual(schema.valider(s, { n: 3 }), []);
  assert.ok(schema.valider(s, {}).some(e => e.includes('obligatoire')));
  assert.ok(schema.valider(s, { n: 0 }).some(e => e.includes('minimum')));
  assert.ok(schema.valider(s, { n: 1.5 }).some(e => e.includes('type number')));
  assert.ok(schema.valider(s, { n: 1, x: 1 }).some(e => e.includes('propriété inconnue')));
  assert.ok(schema.valider(s, { n: 1, t: 'abcdef' }).some(e => e.includes('au plus')));
  assert.ok(schema.valider(s, { n: 1, t: 'a\u0007' }).some(e => e.includes('contrôle')));
  assert.ok(schema.valider(s, { n: 1, d: '2026-13-45' }).some(e => e.includes('date')));
  assert.ok(schema.valider(s, { n: 1, u: 'pas-un-uuid' }).some(e => e.includes('UUID')));
  assert.ok(schema.valider(s, { n: 1, l: ['a', 'b', 'c'] }).some(e => e.includes('au plus')));
  assert.ok(schema.valider(s, JSON.parse('{"n":1,"__proto__":{"x":1}}')).some(e => e.includes('interdite')));
  assert.ok(schema.schemaFerme({ type: 'object', properties: { a: { type: 'string' } } }).length >= 2);
});

test('registre : 70 outils valides, noms uniques, lecture seule cohérente avec le niveau', () => {
  assert.deepEqual(registre.verifierRegistre(), []);
  assert.ok(registre.OUTILS.length >= 60);
  for (const o of registre.OUTILS) {
    assert.match(o.nom, /^[a-z][a-z0-9_]{2,63}$/);
    if (o.niveau >= 3) assert.equal(o.lectureSeule, false, o.nom);
    // Aucun outil n'expose une exécution SQL ou shell, ni un secret.
    assert.doesNotMatch(o.nom + ' ' + o.description, /\b(sql_brut|execute_sql|shell|exec_command|service_role|api_key)\b/i, o.nom);
  }
  // Toute écriture réelle passe par « preparer » puis « confirmer » (deux étapes) ;
  // « proposer » n'écrit qu'une proposition dans le schéma mcp.
  for (const o of registre.OUTILS.filter(x => x.niveau >= 3)) {
    assert.ok(/preparer|confirmer|proposer/.test(o.nom), o.nom);
  }
});

test('protocole : initialize négocie la version, rien d’autre n’est annoncé', async () => {
  const r = await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, env(acteur(1)));
  assert.equal(r.result.protocolVersion, '2025-06-18');
  assert.deepEqual(Object.keys(r.result.capabilities), ['tools']);
  const r2 = await proto.traiterMessage({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, env(acteur(1)));
  assert.equal(r2.result.protocolVersion, conf.VERSIONS_PROTOCOLE[0]);
  assert.equal(await proto.traiterMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, env(acteur(1))), null);
  const r3 = await proto.traiterMessage({ jsonrpc: '2.0', id: 3, method: 'resources/list' }, env(acteur(1)));
  assert.equal(r3.error.code, -32601);
  const r4 = await proto.traiterMessage({ jsonrpc: '1.0', id: 4, method: 'ping' }, env(acteur(1)));
  assert.equal(r4.error.code, -32600);
});

test('tools/list : filtré par niveau, domaine, outil interdit, outil désactivé, arrêt', async () => {
  const liste = async (a, extra) => (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, env(a, extra))).result.tools.map(t => t.name);
  const n1 = await liste(acteur(1));
  const n4 = await liste(acteur(4));
  assert.ok(n1.length < n4.length);
  assert.ok(n1.every(n => registre.OUTILS_PAR_NOM.get(n).niveau === 1));
  const victoria = await liste(acteur(2, ['commandes', 'catalogue']));
  assert.ok(victoria.every(n => ['commandes', 'catalogue'].includes(registre.OUTILS_PAR_NOM.get(n).domaine)));
  assert.ok(!victoria.includes('finance_resultat') && !victoria.some(n => n.startsWith('finance_')));
  const sans = await liste(acteur(4, undefined, ['produits_rechercher']));
  assert.ok(!sans.includes('produits_rechercher'));
  assert.ok(!(await liste(acteur(4), { desactives: new Set(['produits_rechercher']) })).includes('produits_rechercher'));
  assert.deepEqual(await liste(acteur(4), { arret: true }), []);
  const desc = (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, env(acteur(4)))).result.tools;
  for (const t of desc) {
    assert.equal(t.inputSchema.additionalProperties, false, t.name);
    assert.ok(t.outputSchema && t.annotations);
    const o = registre.OUTILS_PAR_NOM.get(t.name);
    assert.equal(t.annotations.readOnlyHint, o.lectureSeule);
  }
});

test('tools/call : refus de droits, arguments invalides, outil inconnu, arrêt — journalisés', async () => {
  const traces = [];
  const apres = async i => { traces.push(i); };
  const appel = (a, name, args, extra = {}) => proto.traiterMessage({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name, arguments: args } }, env(a, { apres, ...extra }));
  const outilN3 = registre.OUTILS.find(o => o.niveau === 3);
  let r = await appel(acteur(2), outilN3.nom, {});
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /Accès refusé/);
  r = await appel(acteur(4), 'produits_rechercher', { inconnu: 1 });
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /propriété inconnue/);
  r = await appel(acteur(4), 'pas_un_outil', {});
  assert.equal(r.error.code, -32602);
  r = await appel(acteur(4), 'produits_rechercher', {}, { arret: true });
  assert.equal(r.error.code, -32000);
  assert.deepEqual(traces.map(t => t.resultat), ['refuse', 'invalide', 'invalide', 'arret']);
});

test('tools/call : exécution enveloppée, erreur interne non divulguée, plafond de taille', async () => {
  const faux = (executer) => ({ nom: 'faux_outil', titre: 'F', description: 'd', domaine: 'direction', niveau: 1, entree: schema.S.objet({}), lectureSeule: true, executer });
  let r = await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'faux_outil', arguments: {} } },
    env(acteur(1, ['direction']), { outils: [faux(async () => ({ donnees: { x: 1 }, statut_donnees: 'estime', sources: ['test'] }))] }));
  assert.equal(r.result.isError, false);
  assert.equal(r.result.structuredContent.statut_donnees, 'estime');
  assert.equal(r.result.structuredContent.contrat, conf.VERSION_CONTRAT);
  r = await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'faux_outil', arguments: {} } },
    env(acteur(1, ['direction']), { outils: [faux(async () => { throw new Error('connexion postgres://secret@hote refusée'); })] }));
  assert.equal(r.result.isError, true);
  assert.doesNotMatch(r.result.content[0].text, /postgres|secret/);
  const gros = Array.from({ length: 5000 }, (_, i) => ({ i, texte: 'x'.repeat(40) }));
  r = await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'faux_outil', arguments: {} } },
    env(acteur(1, ['direction']), { limiteOctets: 8000, outils: [faux(async () => ({ donnees: { lignes: gros }, statut_donnees: 'reel', sources: [] }))] }));
  assert.ok(r.result.content[0].text.length <= 8000);
  assert.equal(r.result.structuredContent.tronque, true);
});

test('config : éteint sans MCP_ACTIF ni origine HTTPS canonique', () => {
  assert.equal(conf.configMcp({}).actif, false);
  assert.equal(conf.configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'http://exemple.fr' }).actif, false);
  assert.equal(conf.configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://exemple.fr/chemin' }).actif, false);
  const c = conf.configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://exemple.fr/' });
  assert.equal(c.actif, true);
  assert.equal(c.ressource, 'https://exemple.fr/api/mcp');
  assert.equal(conf.niveauDePortee('mcp:lecture mcp:execution'), 3);
  assert.equal(conf.niveauDePortee('admin'), 0);
});
