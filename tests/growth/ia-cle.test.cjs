const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./charger-ts.cjs');

/* Clé de la passerelle : IA_ANTHROPIC_KEY d'abord, sinon ANTHROPIC_API_KEY
   (déjà posée dans Vercel). Essai de connexion : un appel minimal, sans
   cache. Aucun réseau, aucune base, aucune clé réelle. */

const { demanderIA, demanderAvecRepli, cleIA, VARIABLES_CLE, masquerSecrets } = chargerTs('src/lib/ia/passerelle.ts');
const { sortieMaxJetons, schemaAccepte } = chargerTs('src/lib/ia/schemas.ts');
const { demandeEssai, SCHEMA_ESSAI } = chargerTs('src/lib/ia/essai.ts');

const REGLAGES = {
  'ia.modeles': { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5' },
  'ia.tarifs': { 'claude-haiku-5-5': { entree_usd_par_mtok: 0.1, sortie_usd_par_mtok: 0.5, verifie_le: '2026-12-07' } },
  'ia.max_tokens': { defaut: 2048, plafond: 16000, taches: {} },
  'ia.reserve_raisonnement': 1024,
  'ia.entree_max_jetons': 50000,
  'ia.marge_prudence': 0.2,
  'ia.tarif_validite_jours': 90,
  'ia.effort': 'low',
  'ia.cache_jours': 7,
};

function monter(env, texte = '{"reponse": "ok"}') {
  const s = { cles: [], appels: [], refus: [], reservations: [], reglements: [], lecturesCache: 0, ecrituresCache: 0 };
  const stockage = {
    lireReglages: async () => REGLAGES,
    reserver: async (r) => { s.reservations.push(r); return { ok: true, id: 7, reste_usd: 6 }; },
    regler: async (id, r) => { s.reglements.push({ id, ...r }); },
    refuser: async (r) => { s.refus.push(r); return 9; },
    lireCache: async () => { s.lecturesCache++; return null; },
    ecrireCache: async () => { s.ecrituresCache++; },
    motifMoteur: async () => null,
  };
  const client = (cle) => {
    s.cles.push(cle);
    return { messages: { create: async (corps) => {
      s.appels.push(corps);
      return { stop_reason: 'end_turn', content: [{ type: 'text', text: texte }], usage: { input_tokens: 60, output_tokens: 20 } };
    } } };
  };
  return { s, deps: { stockage, client, env, maintenant: () => new Date('2026-12-07T20:00:00Z') } };
}

test('cleIA : la clé dédiée d’abord, sinon ANTHROPIC_API_KEY ; espaces ignorés ; rien → null', () => {
  assert.deepEqual([...VARIABLES_CLE], ['IA_ANTHROPIC_KEY', 'ANTHROPIC_API_KEY']);
  assert.equal(cleIA({}), null);
  assert.equal(cleIA({ IA_ANTHROPIC_KEY: '   ', ANTHROPIC_API_KEY: '' }), null);
  assert.deepEqual(cleIA({ ANTHROPIC_API_KEY: ' k-ancienne ' }), { nom: 'ANTHROPIC_API_KEY', valeur: 'k-ancienne' });
  assert.deepEqual(cleIA({ IA_ANTHROPIC_KEY: 'k-dediee', ANTHROPIC_API_KEY: 'k-ancienne' }), { nom: 'IA_ANTHROPIC_KEY', valeur: 'k-dediee' });
  assert.deepEqual(cleIA({ IA_ANTHROPIC_KEY: '  ', ANTHROPIC_API_KEY: 'k-ancienne' }), { nom: 'ANTHROPIC_API_KEY', valeur: 'k-ancienne' });
});

test('passerelle : ANTHROPIC_API_KEY seule suffit ; la clé dédiée l’emporte quand elle existe', async () => {
  let m = monter({ ANTHROPIC_API_KEY: 'k-ancienne' });
  let r = await demanderIA(demandeEssai('sc'), m.deps);
  assert.equal(r.statut, 'genere', JSON.stringify(r));
  assert.deepEqual(m.s.cles, ['k-ancienne']);

  m = monter({ IA_ANTHROPIC_KEY: 'k-dediee', ANTHROPIC_API_KEY: 'k-ancienne' });
  r = await demanderIA(demandeEssai('sc'), m.deps);
  assert.equal(r.statut, 'genere');
  assert.deepEqual(m.s.cles, ['k-dediee']);

  m = monter({ IA_ANTHROPIC_KEY: ' ', ANTHROPIC_API_KEY: ' ' });
  r = await demanderIA(demandeEssai('sc'), m.deps);
  assert.equal(r.motif, 'cle_absente');
  assert.equal(m.s.cles.length, 0, 'aucun client sans clé');
  assert.equal(m.s.reservations.length, 0);
  assert.equal(m.s.refus.length, 1);
  assert.ok(!/k-/.test(JSON.stringify([r, m.s.refus])), 'aucune valeur de clé dans le résultat ni le journal');
});

test('essai : schéma accepté, un seul appel Haiku au plancher du schéma, sans cache, coût réel réglé', async () => {
  assert.equal(schemaAccepte(SCHEMA_ESSAI), true);
  const besoin = sortieMaxJetons(SCHEMA_ESSAI);
  assert.ok(Number.isInteger(besoin) && besoin < 50, `plancher du schéma : ${besoin}`);
  const d = demandeEssai('sc');
  assert.equal(d.engine, 'BLG');
  assert.equal(d.tache, 'ia.essai');
  assert.equal(d.cache_jours, 0);

  const m = monter({ ANTHROPIC_API_KEY: 'k-ancienne' });
  const r = await demanderIA(d, m.deps);
  assert.equal(r.statut, 'genere');
  assert.deepEqual(r.sortie, { reponse: 'ok' });
  assert.equal(r.modele, 'claude-haiku-5-5');
  assert.equal(m.s.appels.length, 1);
  assert.equal(m.s.appels[0].model, 'claude-haiku-5-5');
  assert.equal(m.s.appels[0].max_tokens, besoin + 1024, 'max_tokens ramené au plancher, pas au défaut 2048');
  assert.equal(m.s.lecturesCache, 0, 'aucune lecture du cache');
  assert.equal(m.s.ecrituresCache, 0, 'aucune écriture du cache');
  assert.equal(m.s.reservations.length, 1);
  assert.ok(m.s.reservations[0].estimation_usd < 0.001, `estimation ${m.s.reservations[0].estimation_usd} $`);
  // (60 × 0,10 + 20 × 0,50) / 1e6 = 0,000016 $
  assert.deepEqual(m.s.reglements.map(x => [x.id, x.statut, x.cout_usd]), [[7, 'ok', 0.000016]]);
});

/* Masquage (remarque N1/N2 du contre-audit Conversion) : une erreur venue
   du SDK ou de la base ne fait jamais sortir une valeur de clé dans
   `detail`. Valeurs de test sans rapport avec une vraie clé. */
const CLE_DEDIEE = 'cle-dediee-de-test-0123456789';
const CLE_ANCIENNE = 'cle-ancienne-de-test-9876543210';
const ENV_DEUX = { IA_ANTHROPIC_KEY: CLE_DEDIEE, ANTHROPIC_API_KEY: CLE_ANCIENNE };
const sansCle = (x) => {
  const t = JSON.stringify(x);
  return !t.includes(CLE_DEDIEE.slice(0, 12)) && !t.includes(CLE_ANCIENNE.slice(0, 12)) && !/sk-ant-(?!\*\*\*)/.test(t);
};

test('masquerSecrets : les deux clés posées et toute forme sk-ant- ; une valeur trop courte n’est pas masquée', () => {
  const t = masquerSecrets(`a ${CLE_DEDIEE} b ${CLE_ANCIENNE} c sk-ant-api03-AbC_d-9 d`, ENV_DEUX);
  assert.equal(t, 'a [clé masquée] b [clé masquée] c sk-ant-*** d');
  assert.equal(masquerSecrets(`x ${CLE_ANCIENNE} x ${CLE_ANCIENNE}`, { ANTHROPIC_API_KEY: ` ${CLE_ANCIENNE} ` }), 'x [clé masquée] x [clé masquée]');
  assert.equal(masquerSecrets('le mot ok reste', { ANTHROPIC_API_KEY: 'ok' }), 'le mot ok reste', 'pas de masquage d’un mot courant');
  assert.equal(masquerSecrets('rien à masquer', {}), 'rien à masquer');
});

test('erreur du fournisseur : ni la clé ni sk-ant- dans detail, même coupée à 160 caractères', async () => {
  const m = monter({ ANTHROPIC_API_KEY: CLE_ANCIENNE });
  const client = () => ({ messages: { create: async () => {
    const e = new Error(`${'x'.repeat(150)} ${CLE_ANCIENNE} et sk-ant-api03-fausse`); e.status = 401; throw e;
  } } });
  const r = await demanderIA(demandeEssai('sc'), { ...m.deps, client });
  assert.equal(r.motif, 'erreur_fournisseur');
  assert.ok(r.detail.startsWith('Anthropic : 401 '), r.detail);
  assert.ok(sansCle(r), r.detail);
  assert.ok(r.detail.includes('[clé'), 'masqué avant la coupe, pas coupé au milieu de la clé');
});

test('erreurs de base (réglages, réservation) et erreur imprévue : detail masqué', async () => {
  let m = monter(ENV_DEUX);
  m.deps.stockage.lireReglages = async () => { throw new Error(`réglages : ${CLE_DEDIEE}`); };
  let r = await demanderIA(demandeEssai('sc'), m.deps);
  assert.equal(r.motif, 'erreur_interne');
  assert.ok(sansCle(r) && r.detail.includes('[clé masquée]'), r.detail);

  m = monter(ENV_DEUX);
  m.deps.stockage.reserver = async () => { throw new Error(`réservation : sk-ant-xyz ${CLE_ANCIENNE}`); };
  r = await demanderIA(demandeEssai('sc'), m.deps);
  assert.equal(r.motif, 'erreur_interne');
  assert.ok(sansCle(r) && r.detail.includes('sk-ant-***'), r.detail);

  // Règlement qui lève hors promesse : demanderIA rejette, le repli masque.
  m = monter(ENV_DEUX);
  m.deps.stockage.regler = () => { throw new Error(`règlement : ${CLE_DEDIEE}`); };
  const rr = await demanderAvecRepli(demandeEssai('sc'), m.deps, () => 'repli');
  assert.equal(rr.source, 'repli');
  assert.equal(rr.resultat.motif, 'erreur_interne');
  assert.ok(sansCle(rr) && rr.resultat.detail.includes('[clé masquée]'), rr.resultat.detail);
});

test('essai : une réponse autre que « ok » est refusée (sortie invalide), coût quand même réglé', async () => {
  const m = monter({ ANTHROPIC_API_KEY: 'k-ancienne' }, '{"reponse": "non"}');
  const r = await demanderIA(demandeEssai('sc'), m.deps);
  assert.equal(r.statut, 'non_genere');
  assert.equal(r.motif, 'sortie_invalide');
  assert.deepEqual(m.s.reglements.map(x => x.statut), ['invalide']);
});
