import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash, randomBytes } from 'node:crypto';
import { magasinMemoire, profils, KIERON } from './magasin-memoire.mjs';

/* Correctif opérationnel du 8/12 (point 1 du titulaire) : l'assistant était bloqué après quelques dizaines de
   requêtes. Seuls les appels d'outils comptent ; un refus ne consomme rien ; la journée suit l'heure de Paris ;
   le reste (initialize, tools/list, notifications, ping) n'a qu'un plafond large ; tout refus donne le délai
   exact avant le prochain appel. */
const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const oauth = charger('src/lib/mcp/oauth.ts');
const serveur = charger('src/lib/mcp/serveur.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');
const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });
const RETOUR = 'https://claude.ai/api/mcp/auth_callback';

async function jeton(m) {
  const cl = (await oauth.inscrireClient(m, { redirect_uris: [RETOUR], client_name: 'Claude' })).json;
  const v = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: cl.client_id, redirect_uri: RETOUR, code_challenge: createHash('sha256').update(v).digest('base64url'), code_challenge_method: 'S256', state: 'e', scope: 'mcp:lecture', resource: C.ressource });
  const d = await oauth.debuterAutorisation(m, q, C, async () => { throw new Error('hors réseau'); });
  const dec = await oauth.decider(m, d.demandeId, KIERON, true, 1, C, false);
  const code = new URL(dec.redirect).searchParams.get('code');
  const j = await oauth.echangerJeton(m, { grant_type: 'authorization_code', code, redirect_uri: RETOUR, code_verifier: v, client_id: cl.client_id, resource: C.ressource }, null, C);
  return { authorization: 'Bearer ' + j.json.access_token };
}
/** Magasin et serveur sur la même horloge figée (les fenêtres du magasin suivent l'horloge injectée). */
const banc = (reglages, iso) => {
  const t = new Date(iso);
  const m = magasinMemoire({ reglages, horloge: () => t }); profils(m);
  return { m, t, d: { magasin: m, config: C, outils: OUTILS, db: null, pontPour: () => ({ appeler: async () => ({ statut: 500, json: null }) }), maintenant: () => t } };
};
const requete = (corps, B) => new Request('https://admin.exemple.test/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json', ...B }, body: JSON.stringify(corps) });
const outil = (id) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'outil_inexistant', arguments: {} } });
const envoyer = async (b, B, corps) => serveur.traiterPost(requete(corps, B), b.d);

test('la poignée de main du client (initialize, tools/list, notifications, ping) n’entame pas le quota d’appels d’outils', async () => {
  const b = banc({ 'limite.appels_minute': 5, 'limite.appels_jour': 3 }, '2026-12-08T10:00:15.000Z');
  const B = await jeton(b.m);
  for (let i = 0; i < 30; i++) {   // 30 conversations ouvertes = 120 requêtes, juste le plafond par minute
    for (const corps of [{ jsonrpc: '2.0', id: i, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 100 + i, method: 'tools/list' }, { jsonrpc: '2.0', id: 200 + i, method: 'ping' }]) {
      const r = await envoyer(b, B, corps);
      assert.ok(r.status === 200 || r.status === 202, `${corps.method} : ${r.status}`);
    }
  }
  for (let i = 0; i < 3; i++) {
    const r = await (await envoyer(b, B, outil(i))).json();
    assert.equal(r.result?.structuredContent?.limite, undefined, `appel ${i} refusé à tort`);
  }
  const quatrieme = await (await envoyer(b, B, outil(9))).json();
  assert.equal(quatrieme.result.structuredContent.limite, '3 appels d’outils par jour');
});

test('limite par minute : résultat d’outil lisible, délai exact, heure de Paris, reste du jour, Retry-After', async () => {
  const b = banc({ 'limite.appels_minute': 2, 'limite.appels_jour': 300 }, '2026-12-08T10:00:15.000Z');
  const B = await jeton(b.m);
  await envoyer(b, B, outil(1));
  await envoyer(b, B, outil(2));
  for (let essai = 0; essai < 4; essai++) {   // le titulaire réessaie : chaque refus est identique, rien n'est consommé
    const r = await envoyer(b, B, outil(3));
    assert.equal(r.status, 200, 'pas de 429 brut sur un appel d’outil');
    assert.equal(r.headers.get('retry-after'), '45');
    const j = await r.json();
    assert.equal(j.id, 3);
    assert.equal(j.result.isError, true);
    assert.deepEqual(j.result.structuredContent, { limite: '2 appels d’outils par minute', prochaine_requete_dans_s: 45, prochaine_requete_le: '2026-12-08T10:01:00.000Z', reste_aujourdhui: 298 });
    assert.equal(j.result.content[0].text, 'Limite de 2 appels d’outils par minute atteinte. Prochain appel possible à 11:01:00 (heure de Paris), dans 45 s. Reste aujourd’hui : 298.');
  }
  assert.equal(b.m.t.journal.filter(l => l.resultat === 'limite' && l.outil === 'outil_inexistant').length, 4);
});

test('limite du jour : remise à zéro à minuit heure de Paris, refus sans consommation', async () => {
  const b = banc({ 'limite.appels_jour': 1 }, '2026-12-08T10:00:15.000Z');
  const B = await jeton(b.m);
  await envoyer(b, B, outil(1));
  for (let essai = 0; essai < 3; essai++) {
    const r = await envoyer(b, B, outil(2));
    assert.equal(r.headers.get('retry-after'), '46785');
    const j = await r.json();
    assert.deepEqual(j.result.structuredContent, { limite: '1 appels d’outils par jour', prochaine_requete_dans_s: 46_785, prochaine_requete_le: '2026-12-08T23:00:00.000Z' });
    assert.equal(j.result.content[0].text, 'Limite de 1 appels d’outils par jour atteinte. Prochain appel possible à 00:00:00 (heure de Paris), dans 13 h.');
  }
  const minutes = [...b.m.t.compteurs].filter(([k]) => k.startsWith('am:'));
  assert.deepEqual(minutes.map(([, n]) => n), [1], 'les refus du jour n’entament pas la minute');
});

test('rafale de requêtes hors outils : 429 JSON-RPC au-delà de 120 par minute, avec délai et Retry-After', async () => {
  const b = banc({}, '2026-12-08T10:00:50.000Z');
  const B = await jeton(b.m);
  let r;
  for (let i = 0; i < serveur.LIMITE_PROTOCOLE_MINUTE; i++) { r = await envoyer(b, B, { jsonrpc: '2.0', id: i, method: 'ping' }); assert.equal(r.status, 200); }
  r = await envoyer(b, B, { jsonrpc: '2.0', id: 999, method: 'ping' });
  assert.equal(r.status, 429);
  assert.equal(r.headers.get('retry-after'), '10');
  const j = await r.json();
  assert.equal(j.id, 999);
  assert.equal(j.error.data.prochaine_requete_dans_s, 10);
  assert.equal(j.error.message, 'Limite de 120 requêtes par minute atteinte. Prochain appel possible à 11:01:00 (heure de Paris), dans 10 s.');
  // Les appels d'outils ont leur propre compteur : la rafale ne les bloque pas.
  const o = await (await envoyer(b, B, outil(1000))).json();
  assert.equal(o.result?.structuredContent?.limite, undefined);
});

test('minuit à Paris, y compris les jours de changement d’heure', () => {
  const fin = (iso) => serveur.finJourParis(new Date(iso)).toISOString();
  assert.equal(fin('2026-12-08T10:00:15.000Z'), '2026-12-08T23:00:00.000Z');
  assert.equal(fin('2026-12-08T22:59:59.000Z'), '2026-12-08T23:00:00.000Z');
  assert.equal(fin('2026-12-08T23:00:00.000Z'), '2026-12-09T23:00:00.000Z');
  assert.equal(fin('2026-07-01T21:59:00.000Z'), '2026-07-01T22:00:00.000Z');
  assert.equal(fin('2026-07-01T22:00:00.000Z'), '2026-07-02T22:00:00.000Z');
  assert.equal(fin('2027-03-27T23:30:00.000Z'), '2027-03-28T22:00:00.000Z', 'passage à l’heure d’été : journée de 23 h');
  assert.equal(fin('2026-10-24T22:30:00.000Z'), '2026-10-25T23:00:00.000Z', 'passage à l’heure d’hiver : journée de 25 h');
  assert.equal(serveur.delaiAvantFin(new Date('2026-12-08T22:59:59.400Z'), 'jour'), 1);
  assert.equal(serveur.delaiAvantFin(new Date('2026-12-08T10:00:00.000Z'), 'minute'), 60);
  assert.equal(serveur.delaiAvantFin(new Date('2026-12-08T10:00:59.999Z'), 'minute'), 1);
});

test('valeurs de repli alignées sur les réglages posés : 30 par minute, 300 par jour, 120 hors outils', () => {
  assert.equal(serveur.LIMITE_MINUTE_DEFAUT, 30);
  assert.equal(serveur.LIMITE_JOUR_DEFAUT, 300);
  assert.equal(serveur.LIMITE_PROTOCOLE_MINUTE, 120);
  assert.equal(serveur.dureeLisible(59), '59 s');
  assert.equal(serveur.dureeLisible(61), '2 min');
  assert.equal(serveur.dureeLisible(3_600), '1 h');
  assert.equal(serveur.dureeLisible(3_660), '1 h 01');
});
