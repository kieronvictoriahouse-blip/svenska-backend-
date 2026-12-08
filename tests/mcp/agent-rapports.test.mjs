import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON, balayable } from './magasin-memoire.mjs';

/* Contre-audit Conversion L3-A : les rapports de l'agent et les libellés
   des signaux sont lus au niveau 1 ; sans la portée finance, aucun montant
   n'en sort (ni dans les textes, ni sous une clé financière). Montants
   fictifs. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');
const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });

function monde() {
  const m = magasinMemoire(); profils(m);
  const tables = {
    agent_rapports: [{
      jour: '2026-12-08', mode: 'production', envoye_le: '2026-12-08T05:30:00Z',
      contenu: {
        resume: 'Ventes de la veille : 1 250,00 € sur 14 commandes.',
        budget_restant_eur: 320,
        actions: [{ libelle: 'Tournée de réassort à 750 € proposée', fait: true }],
        priorites: ['Relancer 3 commandes en retard'],
        // Formulation stockée jusqu'au 8/12 (direction.ts exécuté par l'agent, sans la finance).
        signaux: [{ libelle: '2 anomalie(s) Supply ouverte(s) — détail réservé à la portée finance (écran Supply → Anomalies).' }],
      },
    }],
    agent_signaux: [{ type: 'tresorerie', gravite: 1, libelle: 'Trésorerie prudente sous 500 €', source: 'S07', vu_premiere: '2026-12-07', vu_derniere: '2026-12-08' }],
  };
  const requete = (lignes) => { const ch = { select: () => ch, order: () => ch, limit: () => ch, is: () => ch, then: (ok, ko) => Promise.resolve({ data: lignes.map(x => structuredClone(x)), error: null }).then(ok, ko) }; return ch; };
  return { m, db: { from: () => null, schema: (s) => ({ from: (t) => (s === 'mcp' ? requete(tables[t] || []) : null) }) } };
}
const acteur = (m, domaines) => ({ userId: KIERON, libelle: 'Kieron', emailMasque: null, clientId: 'c-k', assistant: 'claude', niveau: 1, domaines: new Set(domaines), outilsInterdits: new Set(), natureJeton: 'acces' });
async function appel(w, a) {
  const env = { acteur: a, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: w.m, config: C, reglages: await w.m.reglages(), pont: null, maintenant: new Date('2026-12-08T08:00:00Z'), db: w.db } };
  return (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'agent_rapports', arguments: {} } }, env)).result;
}

test('agent_rapports sans la portée finance : montants masqués dans le rapport et les signaux, texte gardé', async () => {
  const w = monde();
  const r = await appel(w, acteur(w.m, ['direction']));
  assert.equal(r.isError, false, r.content[0].text);
  const json = JSON.stringify(r.structuredContent);
  assert.doesNotMatch(balayable(json), /1 250|750|320|500 €/, json);
  const rap = r.structuredContent.donnees.rapports[0].contenu;
  assert.match(rap.resume, /Ventes de la veille : \[montant\] sur 14 commandes/);
  assert.equal(rap.priorites[0], 'Relancer 3 commandes en retard');
  assert.match(r.structuredContent.donnees.signaux_suivis[0].libelle, /\[montant\]/);
  // Point 4 (8/12) : sans la portée finance, rien ne change (ni avertissement finance, ni réécriture).
  assert.equal(r.structuredContent.avertissements, undefined);
  assert.match(rap.signaux[0].libelle, /détail réservé à la portée finance/);
});

test('point 4 : lecteur avec la finance prévenu que le rapport est rédigé sans elle, renvoi neutre vers finance_anomalies', async () => {
  const w = monde();
  const r = await appel(w, acteur(w.m, ['direction', 'finance']));
  const sc = r.structuredContent;
  assert.deepEqual(sc.avertissements, ['Rapports rédigés par l’agent serveur, qui n’a jamais la portée finance : anomalies et montants financiers n’y sont que comptés ou résumés. Cette connexion a la portée finance : détail par finance_anomalies, finance_faits et finance_rentabilite.']);
  assert.equal(sc.donnees.rapports[0].contenu.signaux[0].libelle, '2 anomalie(s) Supply ouverte(s) — détail : outil finance_anomalies ou écran Supply → Anomalies.');
  assert.doesNotMatch(JSON.stringify(sc), /réservé à la portée finance/);
  assert.equal(sc.donnees.rapports[0].contenu.budget_restant_eur, 320);
});

test('point 4 : initialize dit à l’assistant ses droits effectifs (finance ou non), sans rien ouvrir', async () => {
  const w = monde();
  const init = async (a) => (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } },
    { acteur: a, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: {} })).result.instructions;
  const avec = await init({ ...acteur(w.m, ['direction', 'finance']), niveau: 3 });
  assert.match(avec, /^Serveur de pilotage de Swedish Cravings/);
  assert.match(avec, /Accès de cette connexion : niveau 3, avec la portée finance\. Coûts, marges, trésorerie, dettes et budgets sont fournis en clair/);
  assert.match(avec, /ne s’applique pas à cette connexion/);
  const sans = await init(acteur(w.m, ['direction']));
  assert.match(sans, /Accès de cette connexion : niveau 1, sans la portée finance\. Coûts, marges, trésorerie et montants financiers ne sont pas fournis/);
  assert.doesNotMatch(sans, /avec la portée finance|fournis en clair/);
});
test('agent_rapports avec la portée finance : montants visibles', async () => {
  const w = monde();
  const r = await appel(w, acteur(w.m, ['direction', 'finance']));
  assert.equal(r.isError, false, r.content[0].text);
  const json = JSON.stringify(r.structuredContent);
  assert.match(json, /1 250,00 €/);
  assert.match(json, /500 €/);
});
