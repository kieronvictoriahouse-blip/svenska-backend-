const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs, racine } = require('../growth/charger-ts.cjs');

/* Assistance IA de Supply (questions de direction) branchée sur la
   passerelle commune de Growth. Aucun réseau, aucune base, aucune clé
   réelle : demander() est une doublure, ou la vraie passerelle avec les
   doublures de stockage et de client (comme tests/growth/ia-passerelle).
   Montants fictifs. */

const ia = chargerTs('src/lib/supply/interfaces/ia.ts');
const pc = chargerTs('src/lib/supply/interfaces/passerelle-commune.ts');
const q = chargerTs('src/lib/supply/direction/questions.ts');
const { demanderIA } = chargerTs('src/lib/ia/passerelle.ts');
const { schemaAccepte, sortieMaxJetons } = chargerTs('src/lib/ia/schemas.ts');
const { donneesPersonnelles } = chargerTs('src/lib/ia/confidentialite.ts');

const MAINTENANT = new Date('2026-12-07T08:00:00Z');
const fait = (id, cle, minor, statut, x = {}) => ({ id, cle, minor, statut, source: 'supply', maj_le: '2026-12-07T03:00:00Z', quantite: null, ...x });

/* Textes calculés réels (repondre), avec le format fr-FR (espace fine, insécable). */
const INVESTIR = q.repondre('investir', [fait(1, 'tresorerie.disponible_prudent', 123456, 'estime'), fait(2, 'achats.budget', 50000, 'reel')], MAINTENANT).texte;
const PERTE = q.repondre('gain_reel', [fait(3, 'ventes.ca.mois', 987654, 'reel'), fait(4, 'resultat.contribution.mois', -123456, 'estime')], MAINTENANT).texte;

const BONNE = 'Vous pouvez investir prudemment. La trésorerie disponible prudente est estimée à 1 234,56 € (mise à jour le 7 décembre 2026). Le budget d’achat est de 500 € (réel, 7 décembre 2026).';

function doublure(resultat, journal = []) {
  return async (d) => { journal.push(d); if (resultat instanceof Error) throw resultat; return typeof resultat === 'function' ? resultat(d) : resultat; };
}
const genere = (texte, cout = 0.0004) => ({ statut: 'genere', sortie: { texte }, modele: 'claude-haiku-5-5', cout_usd: cout, usage_id: 12, depuis_cache: false });

test('textes calculés du test : format réel fr-FR, rien qu’une donnée personnelle détecterait', () => {
  assert.match(INVESTIR, /1\u202F234,56\u00A0€/);
  assert.match(PERTE, /-1\u202F234,56\u00A0€|−1\u202F234,56\u00A0€/);
  for (const t of [INVESTIR, PERTE]) {
    assert.deepEqual(donneesPersonnelles(t), [], t);
    assert.equal(ia.caviarder(t), t, 'reformuler ne doit pas écarter un texte calculé ordinaire');
  }
});

test('contrôle : mêmes chiffres réécrits (espaces, décimales, dates) acceptés', () => {
  assert.equal(ia.controleReformulation(INVESTIR, BONNE), null);
  assert.equal(ia.controleReformulation(INVESTIR, BONNE.replace('1 234,56', '1234,56')), null);
  assert.equal(ia.controleReformulation(INVESTIR, BONNE.replace('1 234,56', '1\u202F234,56')), null);
});

test('contrôle : nombre ajouté, arrondi, montant perdu, signe perdu, réserve effacée → refus', () => {
  const cas = [
    [INVESTIR, BONNE + ' Soit 10 % de vos ventes.', /nombre absent.*10/],
    [INVESTIR, BONNE.replace('1 234,56 €', 'environ 1 235 €'), /nombre absent.*1235/],
    [INVESTIR, BONNE.replace(' Le budget d’achat est de 500 € (réel, 7 décembre 2026).', ''), /non repris.*500/],
    [INVESTIR, BONNE.replace('est estimée à', 'est de'), /estimé/],
    [INVESTIR, '', /vide/],
  ];
  for (const [calcule, reformule, motif] of cas) assert.match(String(ia.controleReformulation(calcule, reformule)), motif, reformule);
  const perte = 'Ventes du mois : 9 876,54 € (réel). Contribution estimée : 1 234,56 € (7 décembre 2026). La contribution est une estimation ; seul le résultat Odoo est comptable. Données manquantes : compta.resultat_odoo, réponse incomplète.';
  assert.match(String(ia.controleReformulation(PERTE, perte)), /nombre absent.*1234\.56/, 'une perte présentée comme un gain');
  assert.equal(ia.controleReformulation(PERTE, perte.replace('1 234,56 €', '-1 234,56 €')), null);
});

test('reformuler : reformulation conforme → texte de l’IA, coût compté', async () => {
  const journal = [];
  const r = await ia.reformuler(pc.passerelleCommune(doublure(genere(BONNE), journal), 'sc'), INVESTIR, { intention: 'investir', faits: 2 });
  assert.deepEqual(r, { texte: BONNE, ia: true, coutUsd: 0.0004 });
  assert.equal(journal.length, 1);
  const d = journal[0];
  assert.equal(d.boutique, 'sc');
  assert.equal(d.engine, 'SUP');
  assert.equal(d.tache, 'supply.reformulation');
  assert.equal(d.gamme, 'haiku');
  assert.equal(d.cache_jours, 0, 'aucune réponse chiffrée gardée en cache');
  // Consigne exacte : la consigne fixe et le texte calculé, rien d'autre (ni intention, ni nombre de faits, ni question).
  assert.equal(d.consigne, `Reformule en français clair, sans ajouter aucun chiffre ni aucune affirmation.\n\nTexte calculé :\n"""\n${INVESTIR}\n"""`);
  assert.equal(d.systeme, pc.SYSTEME_REFORMULATION);
  assert.ok(schemaAccepte(d.schema) && sortieMaxJetons(d.schema) !== null, 'schéma accepté et borné par la passerelle');
  assert.equal(d.schema.properties.texte.maxLength, 2000);
  assert.deepEqual(donneesPersonnelles(`${d.systeme}\n${d.consigne}`), []);
});

test('reformuler : reformulation qui ajoute un chiffre → texte calculé, coût de l’appel compté', async () => {
  const r = await ia.reformuler(pc.passerelleCommune(doublure(genere(BONNE + ' Soit 10 % de vos ventes.')), 'sc'), INVESTIR, {});
  assert.equal(r.texte, INVESTIR);
  assert.equal(r.ia, false);
  assert.equal(r.coutUsd, 0.0004);
  assert.match(r.motif, /^contrôle : nombre absent/);
});

test('reformuler : tout « non généré » de la passerelle → texte calculé, sans coût', async () => {
  for (const motif of ['niveau_insuffisant', 'passerelle_inactive', 'plafond_atteint', 'budget_insuffisant', 'cle_absente', 'arret',
    'donnee_personnelle', 'erreur_fournisseur', 'sortie_invalide', 'sortie_tronquee', 'refus_modele', 'erreur_interne']) {
    const r = await ia.reformuler(pc.passerelleCommune(doublure({ statut: 'non_genere', motif, detail: 'x' }), 'sc'), INVESTIR, {});
    assert.deepEqual(r, { texte: INVESTIR, ia: false, coutUsd: 0, motif }, motif);
  }
});

test('reformuler : passerelle en erreur ou trop lente → texte calculé', async () => {
  let r = await ia.reformuler(pc.passerelleCommune(doublure(new Error('base indisponible')), 'sc'), INVESTIR, {});
  assert.deepEqual(r, { texte: INVESTIR, ia: false, coutUsd: 0, motif: 'erreur_interne' });
  // Passerelle qui ne répond jamais : le délai demandé (50 ms) rend la main, pas les 20 s par défaut.
  const debut = Date.now();
  r = await ia.reformuler(pc.passerelleCommune(() => new Promise(() => {}), 'sc'), INVESTIR, {}, { delaiMs: 50 });
  assert.deepEqual(r, { texte: INVESTIR, ia: false, coutUsd: 0, motif: 'délai dépassé' });
  assert.ok(Date.now() - debut < 2000, `délai non tenu : ${Date.now() - debut} ms`);
});

test('reformuler : exception hors passerelle commune → type d’erreur seul, jamais son message', async () => {
  const fausseCle = 'sk-ant-api03-' + 'x'.repeat(24);
  class ErreurBizarre extends Error { constructor(m) { super(m); this.name = `cle=${fausseCle}`; } }
  const cas = [
    [{ reserver: async () => { throw new Error(`clé ${fausseCle} refusée`); }, appeler: async () => ({ disponible: false, raison: 'x' }) }, 'erreur : Error'],
    [{ reserver: async () => ({ ok: true, reservation: 'r' }), appeler: async () => { throw new TypeError(`IA_ANTHROPIC_KEY=${fausseCle}`); } }, 'erreur : TypeError'],
    [{ reserver: async () => ({ ok: true, reservation: 'r' }), appeler: async () => { throw fausseCle; } }, 'erreur : string'],
    [{ reserver: async () => ({ ok: true, reservation: 'r' }), appeler: async () => { throw new ErreurBizarre('x'); } }, 'erreur : Error'],
  ];
  for (const [p, motif] of cas) {
    const r = await ia.reformuler(p, INVESTIR, {});
    assert.deepEqual(r, { texte: INVESTIR, ia: false, coutUsd: 0, motif });
    assert.doesNotMatch(JSON.stringify(r), /sk-ant|KEY/);
  }
});

test('reformuler : texte avec donnée sensible, vide ou trop long → aucun appel', async () => {
  for (const t of [INVESTIR + '\nIBAN FR76 3000 6000 0112 3456 7890 189', INVESTIR + '\ncontact a@b.fr', '', 'x'.repeat(ia.SOURCE_MAX + 1)]) {
    const journal = [];
    const r = await ia.reformuler(pc.passerelleCommune(doublure(genere(BONNE), journal), 'sc'), t, {});
    assert.equal(journal.length, 0, t.slice(-40));
    assert.equal(r.texte, t);
    assert.equal(r.ia, false);
  }
});

/* Vraie passerelle commune, doublures de stockage et de client. */
const REGLAGES = {
  'ia.modeles': { haiku: 'claude-haiku-5-5' },
  'ia.tarifs': { 'claude-haiku-5-5': { entree_usd_par_mtok: 1, sortie_usd_par_mtok: 5, verifie_le: '2026-12-01' } },
  'ia.max_tokens': { defaut: 1000, plafond: 4000 },
  'ia.cache_jours': 7,
};
function monter({ reservation = { ok: true, id: 41, reste_usd: 1.5 }, texte = BONNE } = {}) {
  const s = { reservations: [], reglements: [], appels: [], caches: 0 };
  const stockage = {
    lireReglages: async () => REGLAGES,
    reserver: async (r) => { s.reservations.push(r); return reservation; },
    regler: async (id, r) => { s.reglements.push({ id, ...r }); },
    refuser: async () => 99,
    lireCache: async () => { s.caches++; return null; },
    ecrireCache: async () => { s.caches++; },
  };
  const client = () => ({ messages: { create: async (corps) => {
    s.appels.push(corps);
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ texte }) }], usage: { input_tokens: 400, output_tokens: 120 } };
  } } });
  const deps = { stockage, client, env: { IA_ANTHROPIC_KEY: 'cle-de-test' }, maintenant: () => MAINTENANT };
  return { s, demander: (d) => demanderIA(d, deps) };
}

test('passerelle commune : SUP au niveau 1 (réservation refusée) → texte calculé, aucun appel', async () => {
  const m = monter({ reservation: { ok: false, motif: 'niveau_insuffisant', id: 7 } });
  const r = await ia.reformuler(pc.passerelleCommune(m.demander, 'sc'), INVESTIR, {});
  assert.deepEqual(r, { texte: INVESTIR, ia: false, coutUsd: 0, motif: 'niveau_insuffisant' });
  assert.equal(m.s.appels.length, 0);
  assert.equal(m.s.reservations[0].engine, 'SUP');
  assert.equal(m.s.reservations[0].tache, 'supply.reformulation');
  assert.equal(m.s.reservations[0].modele, 'claude-haiku-5-5');
});

test('passerelle commune : réservation accordée → un appel Haiku, sortie contrôlée, jamais de cache', async () => {
  const m = monter();
  const r = await ia.reformuler(pc.passerelleCommune(m.demander, 'sc'), INVESTIR, {});
  assert.equal(r.ia, true, JSON.stringify(r));
  assert.equal(r.texte, BONNE);
  assert.ok(r.coutUsd > 0 && r.coutUsd < 0.01);
  assert.equal(m.s.appels.length, 1);
  assert.equal(m.s.appels[0].model, 'claude-haiku-5-5');
  assert.equal(m.s.caches, 0, 'cache_jours 0 : ni lecture ni écriture');
  assert.equal(m.s.reglements[0].statut, 'ok');
  // Une sortie qui ajoute un chiffre est payée mais écartée.
  const m2 = monter({ texte: BONNE + ' Marge 35 %.' });
  const r2 = await ia.reformuler(pc.passerelleCommune(m2.demander, 'sc'), INVESTIR, {});
  assert.equal(r2.ia, false);
  assert.equal(r2.texte, INVESTIR);
  assert.ok(r2.coutUsd > 0);
});

test('route question : passerelle commune, opt-out, texte de la question jamais envoyé', () => {
  const src = fs.readFileSync(path.join(racine, 'src/app/api/supply/question/route.ts'), 'utf8');
  assert.match(src, /import \{ demander \} from '@\/lib\/ia'/);
  assert.match(src, /reformuler\(passerelleCommune\(demander, g\.boutique\), rep\.texte,/);
  assert.match(src, /c\?\.reformuler !== false/);
  assert.match(src, /intention !== 'inconnue'/);
  assert.doesNotMatch(src, /passerelleAbsente/);
  const appel = src.slice(src.indexOf('reformuler(passerelleCommune'), src.indexOf(')', src.indexOf('faits: rep.faits.length')));
  assert.doesNotMatch(appel, /question/, 'la question posée ne part pas vers l’IA');
  assert.match(src, /texte_calcule: rep\.texte/);
});
