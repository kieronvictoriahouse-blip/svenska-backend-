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
  assert.deepEqual(options, { timeout: 30000 + corps.max_tokens * 30, maxRetries: 0 }, 'délai qui suit max_tokens');
  assert.equal(r.depuis_cache, false);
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

test('données personnelles (durcissement du 7/12) : numéros sans indicatif, IBAN en minuscules, cartes, identités ; GTIN reconnus', () => {
  const { donneesPersonnelles: d, gtinValide } = chargerTs('src/lib/ia/confidentialite.ts');
  const refuses = [
    ['46701234567', 'telephone', 'international sans « + »'],
    ['appeler 33612345678 demain', 'telephone', 'France sans « + »'],
    ['0046701234567', 'telephone', '« 00 » collé'],
    ['tel 081234567', 'telephone', 'fixe suédois sans séparateur'],
    ['08123456', 'telephone', 'fixe suédois court'],
    ['070-123 45 67', 'telephone', 'mobile suédois'],
    ['+46 70 123 45 67 puis 12 34 56', 'telephone', 'suivi d’autres chiffres'],
    ['06 12 34 56 78', 'telephone', 'espaces insécables'],
    ['fr76 3000 6000 0112 3456 7890 189 merci', 'iban', 'minuscules, texte collé'],
    ['se45 5000 0000 0583 9825 7466', 'iban', 'IBAN suédois'],
    ['GB82 WEST 1234 5698 7654 32', 'iban', 'lettres dans le BBAN'],
    ['FR76 3000 6000 0112 3456 7890 180', 'iban', 'faute de frappe en majuscules : refusé quand même'],
    ['4111 1111 1111 1111', 'carte', 'carte'],
    ['3782 822463 10005', 'carte', 'American Express'],
    ['811218-9876', 'identifiant', 'personnummer'],
    ['2 55 08 14 168 025 38', 'identifiant', 'NIR'],
    // Contre-audit Conversion du 7/12 : formes qui passaient.
    ['06  12 34 56 78', 'telephone', 'double espace'],
    ['070 - 123 45 67', 'telephone', 'tiret entouré d’espaces'],
    ['070 – 123 45 67', 'telephone', 'tiret demi-cadratin'],
    ['070.123.45.67', 'telephone', 'points'],
    ['FR76-3000-6000-0112-3456-7890-189', 'iban', 'IBAN à tirets'],
  ];
  for (const [t, nature, pourquoi] of refuses) assert.ok(d(t).includes(nature), `${pourquoi} : ${JSON.stringify(d(t))}`);
  const permis = [
    ['EAN 7310350118137, 120 g, 4,90 €', 'EAN-13 suédois'],
    ['Nutella 3017620422003 et Ritter 4000417025005', 'EAN-13 commençant par 3 et 4'],
    ['UPC 0012345678905', 'UPC en EAN-13 (00 puis 1)'],
    ['GTIN-14 17310350118134', 'GTIN-14'],
    ['le 07.12.2026 14:30, 12 ventes', 'date puis heure'],
    ['07122026', 'date compacte'],
    ['2026-12-07T12:00:00Z ventes 1234 €', 'date ISO'],
    ['id 550e8400-e29b-41d4-a716-446655440000', 'identifiant technique'],
    ['colonne\n07\n12\n34\n56\n78', 'colonne de chiffres'],
    ['ratio 0,4612345678', 'décimale'],
    ['horodatage 1765000000000', 'horodatage'],
    ['CA 3 456 € sur 12 commandes, panier moyen 28,80 €', 'agrégats'],
    ['kexchoklad-se12-pack SD-0400', 'références'],
    // Contre-audit Conversion du 7/12 : dates jj-mm-aaaa prises pour des téléphones.
    ['07-12-2026', 'date à tirets'],
    ['le 01-02-2027', 'date à tirets'],
    ['du 15-12-2026 au 06-01-2027', 'période'],
    ['07 12 2026', 'date à espaces'],
    ['01.12.2026', 'date à points'],
  ];
  for (const [t, pourquoi] of permis) assert.deepEqual(d(t), [], pourquoi);
  assert.equal(gtinValide('7310350118137'), true);
  assert.equal(gtinValide('7310350118138'), false);
  for (const texte of ['1 '.repeat(75_000), '4111 '.repeat(30_000), 'fr76 '.repeat(30_000), '+4'.repeat(75_000), '0'.repeat(150_000)]) {
    const t0 = Date.now();
    d(texte);
    assert.ok(Date.now() - t0 < 1500, `${JSON.stringify(texte.slice(0, 6))}… : ${Date.now() - t0} ms`);
  }
});

test('N1 (contre-audit Conversion du 8/12) : adresses e-mail détournées refusées, prose et prix permis', () => {
  const { donneesPersonnelles: d } = chargerTs('src/lib/ia/confidentialite.ts');
  const refuses = [
    'info @ firma . se',
    'info @ firma.se',
    'info@ firma .se',
    'kontakt [at] firma [dot] se',
    'kontakt(at)firma(dot)se',
    'kontakt (AT) firma (DOT) se',
    'kontakt {at} firma {punkt} se',
    'kundtjanst [snabel-a] firma.se',
    'contact (arobase) boutique (point) fr',
    'contact [@] boutique [.] fr',
    'prenom.nom [at] sous.domaine.example.fr',
    'Skriv till oss: order  @  butik  .  se',
  ];
  for (const t of refuses) assert.deepEqual(d(t), ['email'], t);
  const permis = [
    'Pris 25 kr @ butik. Se mer i butiken',   // fin de phrase : point suivi d'un espace, sans espace avant
    'Följ oss på Instagram @kalleskaviar. Tack!',
    'Look at firma dot se for details',          // « at » et « dot » sans crochets : non lus
    '2 st @ 19,90 €',
    'Bäst före (se förpackningen)',
    'Ingredienser: socker (at least 30 %), kakao',
    'info @ firma\n. se',                         // jamais par-dessus un retour à la ligne
    'info\n@ firma.se',
    'Följ oss (@kalleskaviar.se)',                // rien avant l'arobase : pas une adresse
  ];
  for (const t of permis) assert.deepEqual(d(t), [], t);
  for (const texte of [' @ '.repeat(50_000), '(at) '.repeat(30_000), 'a [dot] '.repeat(20_000), 'a.'.repeat(75_000) + '@', 'x '.repeat(75_000)]) {
    const t0 = Date.now();
    d(texte);
    assert.ok(Date.now() - t0 < 1500, `${JSON.stringify(texte.slice(0, 6))}… : ${Date.now() - t0} ms`);
  }
});

test('formes pleine chasse (contre-audit Conversion du 8/12) : lues aussi sous forme NFKC', () => {
  const { donneesPersonnelles: d } = chargerTs('src/lib/ia/confidentialite.ts');
  assert.deepEqual(d('info＠firma.se'), ['email'], '＠ pleine chasse');
  assert.deepEqual(d('kontakt﹫firma.se'), ['email'], '﹫ petite');
  assert.deepEqual(d('ring ０７０-１２３ ４５ ６７'), ['telephone'], 'chiffres pleine chasse');
  assert.deepEqual(d('ＦＲ７６ ３０００ ６０００ ０１１２ ３４５６ ７８９０ １８９'), ['iban'], 'IBAN pleine chasse');
  // Ce que NFKC change sans rien révéler reste permis.
  for (const t of ['Kakaopulver¹, 4,90 €', 'ﬁkabröd ½ kg', 'Rainforest Alliance¹ · 100 g']) assert.deepEqual(d(t), [], t);
  const long = '４'.repeat(75_000);
  const t0 = Date.now();
  d(long);
  assert.ok(Date.now() - t0 < 1500, `pleine chasse longue : ${Date.now() - t0} ms`);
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
  // Schéma sans borne (texte sans maxLength, liste sans maxItems) : refusé avant tout appel.
  for (const schema of [
    { type: 'object', additionalProperties: false, required: ['t'], properties: { t: { type: 'string' } } },
    { type: 'object', additionalProperties: false, required: ['l'], properties: { l: { type: 'array', items: { type: 'string', maxLength: 10 } } } },
  ]) {
    m = monter({ reglages, reponse: reponseOk('{"t": "x"}') });
    r = await demanderIA(demande({ schema }), m.deps);
    assert.equal(r.motif, 'schema_invalide');
    assert.equal(m.s.clients, 0);
  }
  // Énumération sans maxLength : bornée par ses valeurs, acceptée.
  m = monter({ reglages, reponse: reponseOk('{"t": "oui"}') });
  r = await demanderIA(demande({ schema: { type: 'object', additionalProperties: false, required: ['t'], properties: { t: { type: 'string', enum: ['oui', 'non'] } } } }), m.deps);
  assert.equal(r.statut, 'genere', JSON.stringify(r));
});

test('schéma : mot-clé inconnu refusé, donnée personnelle dans le schéma refusée, délai qui suit max_tokens, borné à 10 minutes', async () => {
  let m = monter({ reponse: reponseOk() });
  let r = await demanderIA(demande({ schema: { type: 'object', additionalProperties: false, properties: { a: { type: 'string', pattern: '^x' } } } }), m.deps);
  assert.equal(r.motif, 'schema_invalide', 'un mot-clé ni envoyé ni vérifié serait ignoré en silence');
  r = await demanderIA(demande({ schema: { ...SCHEMA_COURT, description: 'Réponse à transmettre à jeanne.dupont@example.com' } }), m.deps);
  assert.equal(r.motif, 'donnee_personnelle', 'le schéma part aussi chez le fournisseur');
  assert.equal(m.s.clients, 0);
  // SCHEMA_COURT : max_tokens = plancher du schéma + 1024 (au-dessus du défaut 1000).
  const mtCourt = sortieMaxJetons(SCHEMA_COURT) + 1024;
  for (const [delai, parJeton, attendu] of [
    [3_600_000, 30, 600_000], [10, 30, 30000 + mtCourt * 30], [200_000, 30, 200_000], [10, 0, 30000], [10, 1000, 600_000],
  ]) {
    m = monter({ reglages: { ...REGLAGES, 'ia.delai_ms': delai, 'ia.ms_par_jeton': parJeton }, reponse: reponseOk('{"ok": true}') });
    await demanderIA(demande({ schema: SCHEMA_COURT }), m.deps);
    assert.equal(m.s.appels[0].corps.max_tokens, mtCourt);
    assert.equal(m.s.appels[0].options.timeout, attendu, `${delai} ms, ${parJeton} ms/jeton`);
  }
});

test('gamme : la moins chère permise (plafond, imposition par tâche), jamais relevée', async () => {
  const { gammeRetenue } = chargerTs('src/lib/ia/passerelle.ts');
  assert.equal(gammeRetenue('opus', { 'ia.gamme_max': 'sonnet' }, 'x'), 'sonnet');
  assert.equal(gammeRetenue('sonnet', { 'ia.gamme_max': 'sonnet', 'ia.gammes_taches': { 'blg.plan': 'haiku' } }, 'blg.plan'), 'haiku');
  assert.equal(gammeRetenue('haiku', { 'ia.gamme_max': 'opus', 'ia.gammes_taches': { 'blg.plan': 'sonnet' } }, 'blg.plan'), 'haiku', 'une imposition ne relève jamais');
  assert.equal(gammeRetenue('sonnet', { 'ia.gamme_max': 'n’importe quoi' }, 'x'), 'sonnet');
  const tarifs = { ...REGLAGES['ia.tarifs'], 'claude-sonnet-5-5': { entree_usd_par_mtok: 2, sortie_usd_par_mtok: 10, verifie_le: '2026-12-07' } };
  const m = monter({ reglages: { ...REGLAGES, 'ia.tarifs': tarifs, 'ia.gamme_max': 'haiku' }, reponse: reponseOk() });
  const r = await demanderIA(demande({ gamme: 'sonnet' }), m.deps);
  assert.equal(r.modele, 'claude-haiku-5-5');
  assert.equal(m.s.reservations[0].modele, 'claude-haiku-5-5', 'réservé au tarif du modèle réellement appelé');
});

test('cache : sortie validée relue sans appel ni réservation ; écrite après un appel réussi ; jamais avec 0 jour', async () => {
  const cache = new Map();
  const avecCache = (opts) => {
    const m = monter(opts);
    m.s.lectures = 0;
    m.deps.stockage.lireCache = async ({ cle }) => { m.s.lectures++; return cache.has(cle) ? cache.get(cle) : null; };
    m.deps.stockage.ecrireCache = async (r) => { assert.equal(r.usage_id, 41); assert.equal(r.jours, 7); cache.set(r.cle, r.sortie); };
    return m;
  };
  const reglages = { ...REGLAGES, 'ia.cache_jours': 7 };
  let m = avecCache({ reglages, reponse: reponseOk() });
  let r = await demanderIA(demande(), m.deps);
  assert.equal(r.depuis_cache, false);
  assert.equal(cache.size, 1, 'sortie gardée');
  assert.match([...cache.keys()][0], /^[0-9a-f]{64}$/, 'empreinte SHA-256, aucun texte en clé');

  m = avecCache({ reglages, reponse: reponseOk() });
  r = await demanderIA(demande(), m.deps);
  assert.equal(r.statut, 'genere');
  assert.equal(r.depuis_cache, true);
  assert.equal(r.cout_usd, 0);
  assert.deepEqual(r.sortie, { points: ['Origine', 'Recette', 'Fika'] });
  assert.equal(m.s.clients, 0, 'aucun appel');
  assert.equal(m.s.reservations.length, 0, 'aucune réservation');

  // Autre consigne : autre empreinte, appel réel.
  m = avecCache({ reglages, reponse: reponseOk() });
  r = await demanderIA(demande({ consigne: 'Plan pour un article sur le Daim, 3 points.' }), m.deps);
  assert.equal(r.depuis_cache, false);
  assert.equal(m.s.appels.length, 1);

  // Entrée gardée devenue non conforme : ignorée, appel réel.
  for (const k of cache.keys()) cache.set(k, { points: [] });
  m = avecCache({ reglages, reponse: reponseOk() });
  r = await demanderIA(demande(), m.deps);
  assert.equal(r.depuis_cache, false);

  // cache_jours = 0 : ni lecture ni écriture.
  m = avecCache({ reglages, reponse: reponseOk() });
  r = await demanderIA(demande({ cache_jours: 0 }), m.deps);
  assert.equal(m.s.lectures, 0);
  assert.equal(m.s.appels.length, 1);

  // Cache illisible : on appelle, comme sans cache.
  m = monter({ reglages, reponse: reponseOk() });
  m.deps.stockage.lireCache = async () => { throw new Error('base indisponible'); };
  r = await demanderIA(demande(), m.deps);
  assert.equal(r.statut, 'genere');
  assert.equal(m.s.appels.length, 1);
});

test('demandes identiques simultanées : un seul appel, et seulement pour un moteur qui a droit à l’IA', async () => {
  for (const [motif, appelsAttendus] of [[null, 1], ['niveau_insuffisant', 2], ['erreur', 2], [undefined, 2]]) {
    let liberer;
    const attente = new Promise((ok) => { liberer = ok; });
    const m = monter();
    if (motif === 'erreur') m.deps.stockage.motifMoteur = async () => { throw new Error('base'); };
    else if (motif !== undefined) m.deps.stockage.motifMoteur = async () => motif;
    m.deps.client = () => ({ messages: { create: async (corps) => { m.s.appels.push({ corps }); await attente; return reponseOk(); } } });
    const p1 = demanderIA(demande(), m.deps);
    await new Promise((ok) => setTimeout(ok, 10));
    const p2 = demanderIA(demande({ engine: 'MIE', tache: 'mie.plan' }), m.deps);
    await new Promise((ok) => setTimeout(ok, 20));
    liberer();
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(m.s.appels.length, appelsAttendus, `motif ${motif}`);
    if (appelsAttendus === 1) assert.deepEqual(r1, r2);
  }
});

test('sortie avec une donnée personnelle : ni rendue ni gardée, coût réglé', async () => {
  const m = monter({ reponse: reponseOk(JSON.stringify({ points: ['Appeler le 06 12 34 56 78', 'Recette', 'Fika'] })) });
  let ecrit = false;
  m.deps.stockage.lireCache = async () => null;
  m.deps.stockage.ecrireCache = async () => { ecrit = true; };
  const r = await demanderIA(demande(), m.deps);
  assert.equal(r.motif, 'sortie_invalide');
  assert.match(r.detail, /telephone/);
  assert.equal(ecrit, false);
  assert.deepEqual(m.s.reglements.map(x => x.statut), ['invalide']);
});

test('repli déterministe : toute absence de sortie IA donne la règle fixe, avec son motif', async () => {
  const { demanderAvecRepli } = chargerTs('src/lib/ia/passerelle.ts');
  const repli = () => ({ points: ['Plan type 1', 'Plan type 2'] });
  let m = monter({ env: {} });
  let r = await demanderAvecRepli(demande(), m.deps, repli);
  assert.equal(r.source, 'repli');
  assert.deepEqual(r.valeur, repli());
  assert.equal(r.resultat.motif, 'cle_absente');
  m = monter({ reservation: { ok: false, motif: 'plafond_atteint', id: 3 } });
  r = await demanderAvecRepli(demande(), m.deps, repli);
  assert.equal(r.resultat.motif, 'plafond_atteint');
  assert.equal(r.source, 'repli');
  m = monter({ erreur: Object.assign(new Error('overloaded'), { status: 529 }) });
  r = await demanderAvecRepli(demande(), m.deps, repli);
  assert.equal(r.source, 'repli');
  m = monter({ reponse: reponseOk() });
  r = await demanderAvecRepli(demande({ consigne: 'Plan pour un article sur les Plopp, 3 points.' }), m.deps, repli);
  assert.equal(r.source, 'ia');
  assert.deepEqual(r.valeur, { points: ['Origine', 'Recette', 'Fika'] });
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
