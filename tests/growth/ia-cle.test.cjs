const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./charger-ts.cjs');

/* Clé de la passerelle : IA_ANTHROPIC_KEY d'abord, sinon ANTHROPIC_API_KEY
   (déjà posée dans Vercel). Essai de connexion : un appel minimal, sans
   cache. Aucun réseau, aucune base, aucune clé réelle. */

const { demanderIA, cleIA, VARIABLES_CLE } = chargerTs('src/lib/ia/passerelle.ts');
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

test('essai : une réponse autre que « ok » est refusée (sortie invalide), coût quand même réglé', async () => {
  const m = monter({ ANTHROPIC_API_KEY: 'k-ancienne' }, '{"reponse": "non"}');
  const r = await demanderIA(demandeEssai('sc'), m.deps);
  assert.equal(r.statut, 'non_genere');
  assert.equal(r.motif, 'sortie_invalide');
  assert.deepEqual(m.s.reglements.map(x => x.statut), ['invalide']);
});
