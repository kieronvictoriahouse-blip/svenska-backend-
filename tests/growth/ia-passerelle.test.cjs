const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('./charger-ts.cjs');

/* Passerelle IA commune : chaque contrôle avant appel, l'appel unique
   au client officiel (doublure), la validation de la sortie et le
   règlement du coût réel. Aucun réseau, aucune base, aucune clé réelle. */

const { demanderIA } = chargerTs('src/lib/ia/passerelle.ts');
const { SCHEMA_SYNTHESE, SCHEMA_BROUILLON, schemaPourApi, sortieMaxJetons } = chargerTs('src/lib/ia/schemas.ts');

/* Mots-clés que la sortie structurée refuse (400 « Not supported ») :
   aucun ne doit figurer dans le corps envoyé. */
function motsClesRefuses(x, chemin = '$', out = []) {
  if (Array.isArray(x)) x.forEach((v, i) => motsClesRefuses(v, `${chemin}[${i}]`, out));
  else if (x && typeof x === 'object') {
    for (const [k, v] of Object.entries(x)) {
      if (['minLength', 'maxLength', 'minimum', 'maximum', 'multipleOf', 'maxItems', 'exclusiveMinimum', 'exclusiveMaximum', 'pattern', 'uniqueItems'].includes(k)) out.push(`${chemin}.${k}`);
      if (k === 'minItems' && v > 1) out.push(`${chemin}.minItems=${v}`);
      if (k === 'additionalProperties' && v !== false) out.push(`${chemin}.additionalProperties`);
      motsClesRefuses(v, `${chemin}.${k}`, out);
    }
  }
  return out;
}
const SCHEMA_COURT = { type: 'object', additionalProperties: false, required: ['ok'], properties: { ok: { type: 'boolean' } } };

const MAINTENANT = new Date('2026-12-07T03:00:00Z');
const REGLAGES = {
  'ia.modeles': { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5' },
  'ia.tarifs': {
    'claude-haiku-5-5': { entree_usd_par_mtok: 0.1, sortie_usd_par_mtok: 0.5, verifie_le: '2026-12-07' },
    'claude-sonnet-5-5': { entree_usd_par_mtok: 2, sortie_usd_par_mtok: 10, verifie_le: '2026-06-01' },
  },
  'ia.max_tokens': { defaut: 1000, plafond: 4000, taches: { 'blg.article': 3000 } },
  'ia.entree_max_jetons': 50000,
  'ia.marge_prudence': 0.2,
  'ia.tarif_validite_jours': 90,
  'ia.delai_ms': 30000,
  'ia.effort': 'low',
};

function monter({ reglages = REGLAGES, reservation = { ok: true, id: 41, reste_usd: 6 }, reponse, erreur, erreurReserver, env = { IA_ANTHROPIC_KEY: 'cle-de-test' } } = {}) {
  const s = { refus: [], reservations: [], reglements: [], appels: [], clients: 0 };
  const stockage = {
    lireReglages: async () => reglages,
    reserver: async (r) => { if (erreurReserver) throw erreurReserver; s.reservations.push(r); return reservation; },
    regler: async (id, r) => { s.reglements.push({ id, ...r }); },
    refuser: async (r) => { s.refus.push(r); return 99; },
  };
  const client = (cle) => {
    s.clients++;
    assert.equal(cle, 'cle-de-test');
    return { messages: { create: async (corps, options) => { s.appels.push({ corps, options }); if (erreur) throw erreur; return reponse; } } };
  };
  return { s, deps: { stockage, client, env, maintenant: () => MAINTENANT } };
}

const demande = (x = {}) => ({
  boutique: 'sc', engine: 'BLG', tache: 'blg.plan', gamme: 'haiku',
  systeme: 'Tu rédiges des plans d’articles pour une épicerie suédoise.',
  consigne: 'Plan pour un article sur la cannelle (kanelbullar), 3 points.',
  schema: SCHEMA_SYNTHESE, ...x,
});
const reponseOk = (texte = JSON.stringify({ points: ['Origine', 'Recette', 'Fika'] }), x = {}) => ({
  stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '…' }, { type: 'text', text: texte }],
  usage: { input_tokens: 120, output_tokens: 80, cache_read_input_tokens: 0 }, ...x,
});

test('succès : un seul appel au client officiel, bornes transmises, sortie validée, coût réel réglé', async () => {
  const { s, deps } = monter({ reponse: reponseOk() });
  const r = await demanderIA(demande(), deps);
  assert.equal(r.statut, 'genere', JSON.stringify(r));
  assert.deepEqual(r.sortie, { points: ['Origine', 'Recette', 'Fika'] });
  assert.equal(r.modele, 'claude-haiku-5-5');
  assert.equal(s.appels.length, 1);
  const { corps, options } = s.appels[0];
  assert.equal(corps.model, 'claude-haiku-5-5');
  assert.equal(corps.max_tokens, sortieMaxJetons(SCHEMA_SYNTHESE) + 1024, 'plancher du schéma (10 points de 400 caractères) + raisonnement, au-dessus du défaut 1000');
  assert.deepEqual(corps.output_config, { format: { type: 'json_schema', schema: schemaPourApi(SCHEMA_SYNTHESE) }, effort: 'low' });
  assert.deepEqual(motsClesRefuses(corps), [], 'aucun mot-clé refusé par l’API dans le corps envoyé');
  assert.match(corps.output_config.format.schema.properties.points.description, /Au plus 10 éléments/, 'bornes redites en clair');
  assert.match(corps.output_config.format.schema.properties.points.items.description, /Entre 3 et 400 caractères/);
  assert.deepEqual(corps.messages, [{ role: 'user', content: demande().consigne }]);
  assert.deepEqual(options, { timeout: 30000, maxRetries: 0 });
  assert.equal(s.reservations.length, 1);
  assert.ok(s.reservations[0].estimation_usd > 0);
  // (120 × 0,10 + 80 × 0,50) / 1e6 = 0,000052 $
  assert.equal(r.cout_usd, 0.000052);
  assert.deepEqual(s.reglements.map(x => [x.id, x.statut, x.jetons_entree, x.jetons_sortie, x.cout_usd]), [[41, 'ok', 120, 80, 0.000052]]);
});

test('contrôles avant réservation : aucun client créé, refus journalisé sans le texte', async () => {
  const cas = [
    [{ consigne: 'Écris à jeanne.dupont@example.com pour sa commande' }, {}, 'donnee_personnelle'],
    [{ consigne: 'Rappeler le +46 70 123 45 67 demain' }, {}, 'donnee_personnelle'],
    [{}, { env: {} }, 'cle_absente'],
    [{ gamme: 'sonnet' }, {}, 'tarif_perime'],
    [{ gamme: 'opus' }, {}, 'tarif_absent'],
    [{ schema: { type: 'object', properties: { a: { type: 'string' } } } }, {}, 'schema_invalide'],
    [{ consigne: 'x'.repeat(160_000) }, {}, 'demande_trop_longue'],
  ];
  for (const [d, opts, motif] of cas) {
    const { s, deps } = monter({ reponse: reponseOk(), ...opts });
    const r = await demanderIA(demande(d), deps);
    assert.equal(r.statut, 'non_genere');
    assert.equal(r.motif, motif, JSON.stringify(d).slice(0, 60));
    assert.equal(s.clients, 0, 'aucun client pour ' + motif);
    assert.equal(s.reservations.length, 0);
    assert.equal(s.refus.length, 1);
    assert.ok(!JSON.stringify(s.refus).includes('example.com'), 'le texte n’est jamais journalisé');
  }
  const { s, deps } = monter();
  const r = await demanderIA(demande({ engine: 'blg' }), deps);
  assert.equal(r.motif, 'demande_invalide');
  assert.equal(s.refus.length, 0, 'identité invalide : rien à journaliser');
});

test('contrôle des données personnelles : linéaire sur un long texte (pas de déni de service)', async () => {
  const { donneesPersonnelles } = chargerTs('src/lib/ia/confidentialite.ts');
  for (const texte of ['x'.repeat(150_000), 'a.'.repeat(75_000), '0'.repeat(150_000), 'AB12'.repeat(37_000)]) {
    const t0 = Date.now();
    donneesPersonnelles(texte);
    assert.ok(Date.now() - t0 < 1500, `${texte.slice(0, 6)}… : ${Date.now() - t0} ms`);
  }
  assert.deepEqual(donneesPersonnelles('contact : prenom.nom+tag@exemple-boutique.fr'), ['email']);
  assert.deepEqual(donneesPersonnelles('EAN 7310350118137, 120 g, 4,90 €'), [], 'un code produit n’est pas un téléphone');
});

test('réservation refusée en base : le motif remonte tel quel, aucun appel', async () => {
  for (const motif of ['passerelle_inactive', 'opus_non_autorise', 'niveau_insuffisant', 'plafond_atteint', 'budget_insuffisant', 'arret']) {
    const { s, deps } = monter({ reservation: { ok: false, motif, id: 7 } });
    const r = await demanderIA(demande(), deps);
    assert.equal(r.motif, motif);
    assert.equal(r.usage_id, 7);
    assert.equal(s.clients, 0);
  }
  const { s, deps } = monter({ erreurReserver: new Error('connexion perdue') });
  const r = await demanderIA(demande(), deps);
  assert.equal(r.motif, 'erreur_interne');
  assert.equal(s.clients, 0, 'base indisponible : jamais d’appel');
});

test('max_tokens : surcharge de la tâche, demande explicite, plafond absolu', async () => {
  const court = reponseOk('{"ok": true}');
  let m = monter({ reponse: court });
  await demanderIA(demande({ tache: 'blg.article', schema: SCHEMA_COURT }), m.deps);
  assert.equal(m.s.appels[0].corps.max_tokens, 3000);
  m = monter({ reponse: court });
  await demanderIA(demande({ max_tokens: 50_000, schema: SCHEMA_COURT }), m.deps);
  assert.equal(m.s.appels[0].corps.max_tokens, 4000, 'jamais au-dessus du plafond');
  assert.equal(m.s.reservations[0].max_tokens, 4000);
  m = monter({ reponse: court });
  await demanderIA(demande({ max_tokens: 10, schema: SCHEMA_COURT }), m.deps);
  assert.equal(m.s.appels[0].corps.max_tokens, sortieMaxJetons(SCHEMA_COURT) + 1024, 'jamais sous le plancher du schéma');
});

test('sortie longue : plancher tiré du schéma ; au-delà du plafond, refus avant tout appel', async () => {
  // Un article de 20 000 caractères ne tient pas sous un plafond de 4 000 jetons : refusé, rien de facturé.
  let m = monter({ reponse: reponseOk() });
  let r = await demanderIA(demande({ schema: SCHEMA_BROUILLON, tache: 'blg.article' }), m.deps);
  assert.equal(r.motif, 'sortie_trop_longue');
  assert.equal(m.s.clients, 0);
  assert.equal(m.s.reservations.length, 0);
  // Sous le plafond de production (16 000) : max_tokens relevé au plancher, la réservation en tient compte.
  const reglages = { ...REGLAGES, 'ia.max_tokens': { defaut: 2048, plafond: 16000 } };
  const texte = JSON.stringify({ titre: 'Kanelbullar', corps: 'Un texte assez long pour passer.', langue: 'FR' });
  m = monter({ reglages, reponse: reponseOk(texte) });
  r = await demanderIA(demande({ schema: SCHEMA_BROUILLON }), m.deps);
  assert.equal(r.statut, 'genere', JSON.stringify(r));
  assert.equal(m.s.appels[0].corps.max_tokens, sortieMaxJetons(SCHEMA_BROUILLON) + 1024);
  assert.ok(m.s.appels[0].corps.max_tokens > 10_000);
  assert.equal(m.s.reservations[0].max_tokens, m.s.appels[0].corps.max_tokens);
  assert.deepEqual(motsClesRefuses(m.s.appels[0].corps), []);
  assert.equal(r.sortie.langue, 'fr', 'casse d’une énumération ramenée à la valeur permise');
  // Schéma sans borne : pas de plancher, le défaut s'applique.
  m = monter({ reglages, reponse: reponseOk('{"t": "x"}') });
  await demanderIA(demande({ schema: { type: 'object', additionalProperties: false, required: ['t'], properties: { t: { type: 'string' } } } }), m.deps);
  assert.equal(m.s.appels[0].corps.max_tokens, 2048);
});

test('schéma : mot-clé inconnu refusé, donnée personnelle dans le schéma refusée, délai borné à 10 minutes', async () => {
  let m = monter({ reponse: reponseOk() });
  let r = await demanderIA(demande({ schema: { type: 'object', additionalProperties: false, properties: { a: { type: 'string', pattern: '^x' } } } }), m.deps);
  assert.equal(r.motif, 'schema_invalide', 'un mot-clé ni envoyé ni vérifié serait ignoré en silence');
  r = await demanderIA(demande({ schema: { ...SCHEMA_COURT, description: 'Réponse à transmettre à jeanne.dupont@example.com' } }), m.deps);
  assert.equal(r.motif, 'donnee_personnelle', 'le schéma part aussi chez le fournisseur');
  assert.equal(m.s.clients, 0);
  for (const [delai, attendu] of [[3_600_000, 600_000], [10, 5000], [30_000, 30_000]]) {
    m = monter({ reglages: { ...REGLAGES, 'ia.delai_ms': delai }, reponse: reponseOk('{"ok": true}') });
    await demanderIA(demande({ schema: SCHEMA_COURT }), m.deps);
    assert.equal(m.s.appels[0].options.timeout, attendu);
  }
});

test('après appel : refus du modèle, sortie tronquée, sortie non conforme → non généré, coût réel quand même réglé', async () => {
  const cas = [
    [reponseOk('', { stop_reason: 'refusal' }), 'refus_modele'],
    [reponseOk('{"points": ["Ori', { stop_reason: 'max_tokens' }), 'sortie_tronquee'],
    [reponseOk('{"points": []}'), 'sortie_invalide'],
    [reponseOk('pas du JSON'), 'sortie_invalide'],
    [reponseOk('{"points": ["Origine"], "lien": "x"}'), 'sortie_invalide'],
  ];
  for (const [reponse, motif] of cas) {
    const { s, deps } = monter({ reponse });
    const r = await demanderIA(demande(), deps);
    assert.equal(r.motif, motif);
    assert.equal(s.appels.length, 1, 'aucune nouvelle tentative cachée');
    assert.deepEqual(s.reglements.map(x => [x.statut, x.cout_usd]), [['invalide', 0.000052]]);
  }
});

test('erreur du fournisseur : avec statut HTTP, coût 0 ; sans réponse (délai), l’estimation est comptée', async () => {
  let m = monter({ erreur: Object.assign(new Error('overloaded'), { status: 529 }) });
  let r = await demanderIA(demande(), m.deps);
  assert.equal(r.motif, 'erreur_fournisseur');
  assert.equal(m.s.reglements[0].statut, 'erreur');
  assert.equal(m.s.reglements[0].cout_usd, 0);

  m = monter({ erreur: new Error('Request timed out') });
  r = await demanderIA(demande(), m.deps);
  assert.equal(r.motif, 'erreur_fournisseur');
  assert.equal(m.s.reglements[0].cout_usd, m.s.reservations[0].estimation_usd, 'prudence : compté au maximum estimé');
});

test('estimation : majorée (marge comprise) au-dessus du coût réel d’une réponse au plafond', async () => {
  const { estimer, jetonsEntree } = chargerTs('src/lib/ia/estimation.ts');
  const t = REGLAGES['ia.tarifs']['claude-haiku-5-5'];
  const d = demande();
  const entree = jetonsEntree(d);
  const est = estimer(entree, 1000, t, 0.2);
  const pire = (entree * t.entree_usd_par_mtok + 1000 * t.sortie_usd_par_mtok) / 1e6;
  assert.ok(est >= pire * 1.2 - 1e-12, `${est} ≥ ${pire} × 1,2`);
  // Un jeton pour 3 octets : majorant d'un texte français (≈ 4 caractères par jeton).
  assert.ok(entree >= Math.ceil(Buffer.byteLength(d.systeme + d.consigne) / 3));
});
