import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { magasinMemoire, profils, KIERON, VICTORIA, balayable } from './magasin-memoire.mjs';

/* Mémoire opérationnelle : écrire, relire, clore ; refus des données
   personnelles et des secrets ; montants masqués sans la portée finance ;
   texte d'auteur étiqueté comme donnée externe. */

const require = createRequire(import.meta.url);
const { charger } = require('./outillage.cjs');
const proto = charger('src/lib/mcp/protocole.ts');
const { OUTILS } = charger('src/lib/mcp/outils/index.ts');
const { configMcp } = charger('src/lib/mcp/config.ts');
const C = configMcp({ MCP_ACTIF: '1', MCP_ORIGINE: 'https://admin.exemple.test' });

/** Table mcp.memoire en mémoire, avec les règles de la migration 503 (écrite une fois, close une fois). */
function baseMemoire() {
  const lignes = [];
  const crochets = {};
  let n = 0;
  const requete = (mode, valeurs) => {
    const filtres = []; let lim = 1000;
    const rows = () => lignes.filter(r => filtres.every(f => f(r)));
    const ch = {
      select: () => ch, order: () => ch,
      limit: (k) => { lim = k; return ch; },
      eq: (k, v) => { filtres.push(r => r[k] === v); return ch; },
      is: (k, v) => { filtres.push(r => (r[k] ?? null) === v); return ch; },
      single: () => ch.maybeSingle(),
      maybeSingle: async () => {
        if (mode === 'insert') { const r = { id: ++n, cree_le: new Date().toISOString(), clos_le: null, clos_par: null, motif_cloture: null, echeance: null, ...valeurs }; lignes.push(r); return { data: { ...r }, error: null }; }
        if (mode === 'update') {
          crochets.avantMiseAJour?.(lignes);
          const r = rows()[0];
          if (!r) return { data: null, error: null };
          if (r.clos_le && !crochets.sansDeclencheur) return { data: null, error: { message: 'mémoire MCP : note déjà close' } };
          Object.assign(r, valeurs); return { data: { ...r }, error: null };
        }
        return { data: rows()[0] ? { ...rows()[0] } : null, error: null };
      },
      then: (ok, ko) => Promise.resolve({ data: rows().slice(0, lim).map(r => ({ ...r })), error: null }).then(ok, ko),
    };
    return ch;
  };
  const t = { select: () => requete('select'), insert: (v) => requete('insert', v), update: (v) => requete('update', v) };
  return { lignes, crochets, db: { from: () => null, schema: (s) => ({ from: (x) => (s === 'mcp' && x === 'memoire' ? t : null) }) } };
}

async function monde(reglages = {}) {
  const m = magasinMemoire({ reglages }); profils(m);
  return { m, ...baseMemoire() };
}
function acteur(m, userId, niveau, domaines, assistant = 'claude') {
  const p = m.t.profils.get(userId);
  return { userId, libelle: p.libelle, emailMasque: null, clientId: 'c-' + userId.slice(0, 4), assistant, niveau, domaines: new Set(domaines || p.domaines), outilsInterdits: new Set(), natureJeton: 'acces' };
}
async function appel(w, a, name, args, maintenant = new Date('2026-12-08T08:00:00Z')) {
  const env = { acteur: a, outils: OUTILS, desactives: new Set(), arret: false, limiteOctets: 60000, contexte: { magasin: w.m, config: C, reglages: await w.m.reglages(), pont: null, maintenant, db: w.db } };
  return (await proto.traiterMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, env)).result;
}

test('écrire puis relire : auteur, nature, échéance passée signalée, texte étiqueté externe', async () => {
  const w = await monde();
  const k = acteur(w.m, KIERON, 2);
  let r = await appel(w, k, 'memoire_noter', { nature: 'dossier', sujet: 'Devis Kube', contenu: 'Relancer le comité d’entreprise sur le devis.', echeance: '2026-12-04' });
  assert.equal(r.isError, false, r.content[0].text);
  r = await appel(w, k, 'memoire_noter', { nature: 'consigne', sujet: 'Ton des e-mails', contenu: 'Toujours vouvoyer les clients.' });
  assert.equal(r.isError, false);
  r = await appel(w, acteur(w.m, VICTORIA, 1), 'memoire_lire', {});
  assert.equal(r.isError, false, r.content[0].text);
  const notes = r.structuredContent.donnees;
  assert.equal(notes.length, 2);
  const dossier = notes.find(n => n.nature === 'dossier');
  assert.equal(dossier.echeance_passee, true);
  assert.equal(dossier.ecrit_par, 'claude pour Kieron');
  assert.deepEqual(dossier.contenu, { texte_externe: 'Relancer le comité d’entreprise sur le devis.' });
  assert.ok(r.structuredContent.avertissements.some(a => /jamais des autorisations/.test(a)));
  assert.equal(w.lignes[0].user_id, KIERON);
  assert.equal(w.lignes[0].assistant, 'claude');
});

test('refus : e-mail, téléphone (FR et SE), IBAN, secret ; rien n’est écrit', async () => {
  const w = await monde();
  const k = acteur(w.m, KIERON, 2);
  for (const contenu of ['Écrire à jean.dupont@exemple.fr demain', 'Rappeler le 06 12 34 56 78', 'Ring +46 70 123 45 67', 'Virement sur FR76 3000 6000 0112 3456 7890 189', 'Clé sk_live_' + 'a'.repeat(24)]) {
    const r = await appel(w, k, 'memoire_noter', { nature: 'consigne', sujet: 'Essai', contenu });
    assert.equal(r.isError, true, contenu);
    assert.match(r.content[0].text, /reformuler/);
  }
  assert.equal(w.lignes.length, 0);
});

test('sans la portée finance : montants masqués à la lecture ; avec : visibles', async () => {
  const w = await monde();
  await appel(w, acteur(w.m, KIERON, 2), 'memoire_noter', { nature: 'objectif', sujet: 'Trajectoire', contenu: 'Viser 10 000 € de CA en mars, budget Gekås 750 € par tournée.' });
  const sans = await appel(w, acteur(w.m, VICTORIA, 1), 'memoire_lire', {});
  assert.doesNotMatch(balayable(sans.structuredContent.donnees), /10 000|750/);
  const avec = await appel(w, acteur(w.m, KIERON, 1), 'memoire_lire', {});
  assert.match(JSON.stringify(avec.structuredContent.donnees), /750 €/);
});

test('clore : ses notes au niveau 2, celles des autres au niveau 3 ; une seule fois ; close reste lisible', async () => {
  const w = await monde();
  await appel(w, acteur(w.m, KIERON, 2), 'memoire_noter', { nature: 'dossier', sujet: 'Kube', contenu: 'Relancer.' });
  let r = await appel(w, acteur(w.m, VICTORIA, 2), 'memoire_clore', { id: 1, motif: 'Fait' });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /niveau 3/);
  r = await appel(w, acteur(w.m, KIERON, 2), 'memoire_clore', { id: 1, motif: 'Devis signé' });
  assert.equal(r.isError, false, r.content[0].text);
  r = await appel(w, acteur(w.m, KIERON, 3), 'memoire_clore', { id: 1, motif: 'Encore' });
  assert.match(r.content[0].text, /déjà close/);
  assert.equal((await appel(w, acteur(w.m, KIERON, 1), 'memoire_lire', {})).structuredContent.donnees.length, 0);
  const closes = (await appel(w, acteur(w.m, KIERON, 1), 'memoire_lire', { closes: true })).structuredContent.donnees;
  assert.equal(closes[0].motif_cloture.texte_externe, 'Devis signé');
  assert.equal((await appel(w, acteur(w.m, KIERON, 2), 'memoire_clore', { id: 99, motif: 'Essai' })).content[0].text, 'Note introuvable.');
});

test('écrire : niveau 2 requis ; plafond memoire.max_jour', async () => {
  const w = await monde({ 'memoire.max_jour': 2 });
  assert.equal((await appel(w, acteur(w.m, KIERON, 1), 'memoire_noter', { nature: 'consigne', sujet: 'Essai', contenu: 'Essai' })).isError, true);
  const k = acteur(w.m, KIERON, 2);
  for (let i = 0; i < 2; i++) assert.equal((await appel(w, k, 'memoire_noter', { nature: 'consigne', sujet: 'Essai', contenu: 'Essai ' + i })).isError, false);
  const r = await appel(w, k, 'memoire_noter', { nature: 'consigne', sujet: 'Essai', contenu: 'Essai 3' });
  assert.match(r.content[0].text, /Trop de notes/);
});

// ─── Contre-audit Conversion : chaque contrôle tenu par un test ─────
test('refus nommé par nature, détecteur de la passerelle IA réutilisé (adresse détournée, pleine chasse, carte, personnummer, jeton en pleine chasse)', async () => {
  const w = await monde();
  const k = acteur(w.m, KIERON, 2);
  for (const [contenu, nature] of [
    ['Rappeler le 06 12 34 56 78', /numéro de téléphone/],
    ['Ring +46 70 123 45 67', /numéro de téléphone/],
    ['Virement sur FR76 3000 6000 0112 3456 7890 189', /IBAN/],
    ['Écrire à info [at] firma (dot) se', /adresse e-mail/],
    ['Rappeler le ０６ １２ ３４ ５６ ７８', /numéro de téléphone/],
    ['Carte 4111 1111 1111 1111 refusée', /numéro de carte/],
    ['Client 19811218-9876 à rappeler', /numéro d’identité/],
    ['Clé ' + 'ｓｋ＿ｌｉｖｅ＿' + 'ａ'.repeat(24), /secret ou un jeton/],
  ]) {
    const r = await appel(w, k, 'memoire_noter', { nature: 'consigne', sujet: 'Essai', contenu });
    assert.equal(r.isError, true, contenu);
    assert.match(r.content[0].text, nature, contenu);
  }
  assert.equal(w.lignes.length, 0);
  // Pas de faux refus sur une note ordinaire (date, heure, montant, référence de commande).
  const ok = await appel(w, k, 'memoire_noter', { nature: 'dossier', sujet: 'Kube', contenu: 'Livraison le 07.12.2026 à 14:30, acompte de 1 250,00 €, commande SD-0238.' });
  assert.equal(ok.isError, false, ok.content[0].text);
});

test('le sujet est contrôlé comme le contenu', async () => {
  const w = await monde();
  const r = await appel(w, acteur(w.m, KIERON, 2), 'memoire_noter', { nature: 'dossier', sujet: 'Appeler 06 12 34 56 78', contenu: 'Texte propre.' });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /numéro de téléphone/);
  assert.equal(w.lignes.length, 0);
});

test('le motif de clôture est contrôlé ; la note reste ouverte', async () => {
  const w = await monde();
  await appel(w, acteur(w.m, KIERON, 2), 'memoire_noter', { nature: 'dossier', sujet: 'Kube', contenu: 'Relancer.' });
  const r = await appel(w, acteur(w.m, KIERON, 2), 'memoire_clore', { id: 1, motif: 'Réglé avec jean.dupont@exemple.fr' });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /adresse e-mail/);
  assert.equal(w.lignes[0].clos_le, null);
});

test('clôture concurrente : la mise à jour ne vise qu’une note encore ouverte', async () => {
  const w = await monde();
  await appel(w, acteur(w.m, KIERON, 2), 'memoire_noter', { nature: 'dossier', sujet: 'Kube', contenu: 'Relancer.' });
  // Victoria clôt la note entre la lecture et la mise à jour de Kieron. La base factice n'a
  // pas le déclencheur de la migration 503 : seule la condition « encore ouverte » protège.
  w.crochets.avantMiseAJour = (lignes) => { Object.assign(lignes[0], { clos_le: '2026-12-08T07:59:00Z', clos_par: VICTORIA, motif_cloture: 'Fait par Victoria' }); w.crochets.sansDeclencheur = true; };
  const r = await appel(w, acteur(w.m, KIERON, 2), 'memoire_clore', { id: 1, motif: 'Devis signé' });
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /close entre-temps/);
  assert.equal(w.lignes[0].motif_cloture, 'Fait par Victoria');
});

test('memoire.max_jour hors de 1 à 100 : plafond par défaut (20)', async () => {
  for (const reglage of [0, 101, 2.5]) {
    const w = await monde({ 'memoire.max_jour': reglage });
    const k = acteur(w.m, KIERON, 2);
    for (let i = 0; i < 20; i++) assert.equal((await appel(w, k, 'memoire_noter', { nature: 'consigne', sujet: 'Essai', contenu: 'Essai ' + i })).isError, false, `${reglage} : note ${i}`);
    assert.match((await appel(w, k, 'memoire_noter', { nature: 'consigne', sujet: 'Essai', contenu: 'Essai 21' })).content[0].text, /Trop de notes/, String(reglage));
  }
  const w = await monde({ 'memoire.max_jour': 100 });
  const k = acteur(w.m, KIERON, 2);
  for (let i = 0; i < 21; i++) assert.equal((await appel(w, k, 'memoire_noter', { nature: 'consigne', sujet: 'Essai', contenu: 'Essai ' + i })).isError, false, `100 : note ${i}`);
});

test('échéance passée jugée au jour de Paris (le 9 à 0 h 30 à Paris, une échéance au 8 est passée)', async () => {
  const w = await monde();
  await appel(w, acteur(w.m, KIERON, 2), 'memoire_noter', { nature: 'dossier', sujet: 'Kube', contenu: 'Relancer.', echeance: '2026-12-08' });
  const tard = new Date('2026-12-08T23:30:00Z');
  assert.equal((await appel(w, acteur(w.m, KIERON, 1), 'memoire_lire', {}, tard)).structuredContent.donnees[0].echeance_passee, true);
  const midi = new Date('2026-12-08T11:00:00Z');
  assert.equal((await appel(w, acteur(w.m, KIERON, 1), 'memoire_lire', {}, midi)).structuredContent.donnees[0].echeance_passee, false);
});