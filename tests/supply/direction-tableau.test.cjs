const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* § 9 : tableau de bord de direction (lecture du matin). Données FICTIVES.
   Règles vérifiées : un manquant n'est jamais 0, la projection est une
   estimation dite telle, les paliers se lisent sur le CA mensuel, chaque
   action vient d'une règle fixe, un fait de plus de 36 h est périmé. */

const t = chargerTs('src/lib/supply/direction/tableau.ts');
const MAINTENANT = new Date('2026-12-11T07:00:00Z');
const FRAIS = '2026-12-11T05:00:00Z';

const fait = (cle, montant, o = {}) => ({ cle, montant_minor: montant, quantite: null, statut: 'reel', fiabilite: 'B', source: 'test', maj_le: FRAIS, ...o });
const entree = (faits, o = {}) => ({ maintenant: MAINTENANT, auj: '2026-12-11', faits, tresorerie: null, anomalies: [], proposition: null,
  opportunitesMie: [], moteurs: [], ...o });

test('§ 9 : projection linéaire du mois, estimée, et paliers de CA', () => {
  // 10 jours écoulés au 11/12 : 120 000 c / 10 × 31 = 372 000 c.
  const d = t.construireDirection(entree([fait('ventes.ca.mois', 120000, { periode_fin: '2026-12-11', detail: { commandes: 41 } })]));
  assert.equal(d.ventes.projection.minor, 372000);
  assert.equal(d.ventes.projection.statut, 'estime');
  assert.equal(d.ventes.mois.commandes, 41);
  assert.equal(d.paliers.base.libelle, 'CA projeté du mois');
  assert.deepEqual(d.paliers.paliers.map(p => p.atteint), [true, false, false, false]);
  assert.equal(d.paliers.paliers[1].pct, 74.4);
  assert.equal(d.paliers.prochain_eur, 5000);
  assert.equal(d.paliers.ecartProchainMinor, 128000);
});

test('§ 9 : trop tôt dans le mois, projection manquante et paliers lus sur le mois précédent', () => {
  const d = t.construireDirection(entree([
    fait('ventes.ca.mois', 9000, { periode_fin: '2026-12-02' }),
    fait('ventes.ca.mois_precedent', 410000),
  ]));
  assert.equal(d.ventes.projection.statut, 'manquant');
  assert.equal(d.ventes.projection.minor, null);
  assert.equal(d.paliers.base.libelle, 'CA du mois précédent');
  assert.equal(d.paliers.prochain_eur, 5000);
});

test('§ 9 : un manquant n’est jamais 0 (bénéfice, paliers, dépenses)', () => {
  const d = t.construireDirection(entree([fait('resultat.contribution.mois', 50000)]));
  assert.equal(d.ventes.mois.statut, 'manquant');
  assert.equal(d.ventes.mois.minor, null);
  assert.equal(d.benefice.chargesFixes.statut, 'manquant', 'abonnements et IA absents');
  assert.equal(d.benefice.benefice.minor, null);
  assert.equal(d.benefice.benefice.partielMinor, 50000, 'le connu est gardé à part');
  assert.ok(d.paliers.paliers.every(p => p.pct === null && !p.atteint));
  assert.equal(d.depenses.total.statut, 'manquant');
  assert.equal(d.tresorerie.disponible.statut, 'manquant');
  assert.ok(d.actions.some(a => a.priorite === 'haute' && /Trésorerie incomplète/.test(a.texte)));
});

test('§ 9 : bénéfice = contribution − charges fixes connues, estimé ; familles Odoo comptées', () => {
  const sans = t.construireDirection(entree([
    fait('ventes.ca.mois', 200000, { periode_fin: '2026-12-11' }),
    fait('resultat.contribution.mois', 60000), fait('charges.abonnements.mois', 1850), fait('charges.ia.mois', 40),
  ]));
  assert.equal(sans.benefice.chargesFixes.minor, 1890);
  assert.equal(sans.benefice.benefice.minor, 58110);
  assert.equal(sans.benefice.benefice.statut, 'estime');
  assert.match(sans.benefice.benefice.note, /Odoo non remontées/);
  assert.equal(sans.benefice.tauxMarge, 0.3);
  assert.ok(sans.actions.some(a => /Charges Odoo pas encore remontées/.test(a.texte)));

  const avec = t.construireDirection(entree([
    fait('ventes.ca.mois', 200000, { periode_fin: '2026-12-11' }),
    fait('resultat.contribution.mois', 60000), fait('charges.abonnements.mois', 1850), fait('charges.ia.mois', 40),
    fait('charges.odoo.mois', 99000, { detail: { par_famille_minor: { marchandises: 70000, publicite: 6100, fournitures: 900, transport: 9000 } } }),
  ]));
  assert.equal(avec.benefice.chargesFixes.minor, 1890 + 7000, 'publicité + fournitures, pas marchandises ni transport (déjà dans la contribution)');
  assert.equal(avec.depenses.total.minor, 99000);
  assert.equal(avec.depenses.total.source, 'Odoo (toutes charges du mois)');
  assert.deepEqual(avec.benefice.exclus, ['rémunération du titulaire']);
  assert.ok(!avec.actions.some(a => /Charges Odoo/.test(a.texte)));
  // Charges lues une seule fois (à la main, hors dépôt) et jamais renvoyées depuis : l'action reste, datée. Montants fictifs.
  const figees = t.construireDirection(entree([
    fait('charges.odoo.mois', 12000, { detail: { par_famille_minor: { fournitures: 1500 }, au: '2026-12-01' } }),
  ]));
  assert.ok(figees.actions.some(a => /Charges Odoo arrêtées au 01\/12\/2026/.test(a.texte)), JSON.stringify(figees.actions.map(a => a.texte)));
});

test('§ 9 : un fait de plus de 36 h est périmé, signalé, et rend la somme estimée', () => {
  const vieux = '2026-12-09T12:00:00Z';
  const d = t.construireDirection(entree([
    fait('resultat.contribution.mois', 60000, { maj_le: vieux }), fait('charges.abonnements.mois', 1850), fait('charges.ia.mois', 40),
    fait('stock.ruptures_imminentes', null, { quantite: 4, maj_le: vieux, detail: { produits: [{ product_id: 'p1', nom: 'Produit A', rupture: true, couverture_j: 0 }] } }),
  ]));
  assert.ok(d.perimes.includes('resultat.contribution.mois'));
  assert.equal(d.benefice.contribution.perime, true);
  assert.equal(d.benefice.benefice.statut, 'estime');
  assert.equal(d.stock.ruptures.nombre, null, 'une mesure périmée n’est pas lue');
  assert.deepEqual(d.stock.ruptures.produits, []);
  assert.ok(d.actions.some(a => /2 chiffre\(s\) de plus de 36 h/.test(a.texte)));
});

test('§ 9 : actions recommandées tirées des règles fixes', () => {
  const d = t.construireDirection(entree([
    fait('achats.budget', 30000),
    fait('stock.ruptures_imminentes', null, { quantite: 3, detail: { produits: [{ product_id: 'p1', nom: 'Produit A', rupture: true, couverture_j: 0 }] } }),
    fait('stock.lancements_epuises', null, { quantite: 1, detail: { produits: [{ product_id: 'p2', nom: 'Produit B', quantite: 24, joursExposes: 6, plancherJour: 4 }] } }),
    fait('achats.dettes_fournisseurs', 41000, { statut: 'estime', fiabilite: 'C', detail: { a_lettrer: 2, pieces: 3 } }),
    fait('charges.transport_sortant.mois', null, { statut: 'manquant', fiabilite: 'M', detail: { partiel_minor: 5200, sans_cout: 2, expeditions: 9 } }),
    fait('rentabilite.couverture_commandes', null, { quantite: 62 }),
  ], {
    anomalies: [{ gravite: 'haute', type: 'ecart', objet: 'Facture X', montant_minor: 100 }, { gravite: 'basse', type: 'info', objet: 'Y', montant_minor: null }],
    moteurs: [
      { code: 'a', engine: 'supply', enabled: true, last_run_at: '2026-12-11T04:00:00Z', last_status: 'ok', last_message: null },
      { code: 'b', engine: 'supply', enabled: true, last_run_at: '2026-12-11T04:10:00Z', last_status: 'erreur', last_message: 'table absente' },
      { code: 'c', engine: 'pie', enabled: true, last_run_at: null, last_status: null, last_message: null },
      { code: 'd', engine: 'pie', enabled: false, last_run_at: null, last_status: 'erreur', last_message: 'coupée' },
    ],
  }));
  const textes = d.actions.map(a => a.texte).join('\n');
  assert.match(textes, /1 tâche\(s\) en erreur/);
  assert.match(textes, /1 anomalie\(s\) haute\(s\) à traiter \(Facture X\)/);
  assert.match(textes, /3 produit\(s\) en rupture ou sous 7 jours/);
  assert.match(textes, /1 lancement\(s\) épuisé\(s\)/);
  assert.match(textes, /Lettrer 2 pièce\(s\)/);
  assert.match(textes, /2 expédition\(s\) du mois sans coût réel/);
  assert.match(textes, /62 % des commandes/);
  assert.equal(d.actions[0].priorite, 'haute');
  // Les moteurs coupés ne comptent pas.
  assert.deepEqual([d.moteurs.actifs, d.moteurs.ok, d.moteurs.erreurs, d.moteurs.jamais], [3, 1, 1, 1]);
  assert.equal(d.moteurs.dernierPassage, '2026-12-11T04:10:00Z');
  assert.deepEqual(d.aDevelopper.lancements, [{ product_id: 'p2', nom: 'Produit B', quantite: 24, jours: 6, parJour: 4, saison: null }]);
  assert.equal(d.tresorerie.dettes.aLettrer, 2);
  assert.equal(d.depenses.lignes[2].c.partielMinor, 5200);
});

test('§ 9 : proposition récente ou en attente, pas de doublon d’action', () => {
  const base = [fait('achats.budget', 30000), fait('stock.ruptures_imminentes', null, { quantite: 3 })];
  const recente = { id: 7, statut: 'proposee', calcule_le: '2026-12-09T08:00:00Z', budget_minor: 30000, depense_minor: 24000, parametres: { lancements_epuises: [{}, {}] } };
  const d = t.construireDirection(entree(base, { proposition: recente }));
  assert.ok(d.actions.some(a => /Proposition d’achat n° 7 en attente/.test(a.texte)));
  assert.ok(!d.actions.some(a => /calculer une proposition/.test(a.texte)), 'proposition de moins de 7 jours');
  assert.equal(d.achats.derniere.jours, 1);
  assert.equal(d.achats.derniere.lancements, 2);
  // Budget nul ou manquant : pas d'invitation à acheter.
  const sansBudget = t.construireDirection(entree([fait('stock.ruptures_imminentes', null, { quantite: 3 })]));
  assert.ok(!sansBudget.actions.some(a => /calculer une proposition/.test(a.texte)));
});

test('§ 9 : opportunités MIE triées, décidées écartées, vue absente dite telle', () => {
  const o = (id, niveau, conf, product_id = null, decision = null) => ({ opportunite_id: id, type: 'nouveaute', sujet: id, product_id, demande_niveau: niveau,
    confiance: conf, marge_unitaire_estimee_eur: null, decision });
  const d = t.construireDirection(entree([], { opportunitesMie: [o('a', 'basse', 0.9), o('b', 'haute', 0.4), o('c', 'haute', 0.7), o('d', 'haute', 0.9, null, 'ecartee'), o('e', 'moyenne', 0.5, 'p9')] }));
  assert.deepEqual(d.opportunites.nouveaux.map(x => x.opportunite_id), ['c', 'b', 'a']);
  assert.deepEqual(d.aDevelopper.demande.map(x => x.opportunite_id), ['e']);
  assert.equal(d.opportunites.mieAbsente, false);
  const absente = t.construireDirection(entree([], { opportunitesMie: null }));
  assert.equal(absente.opportunites.mieAbsente, true);
  assert.equal(absente.opportunites.nouveaux, null);
});

test('§ 9 (revue Growth) : alertes ouvertes de l’orchestrateur ; lancement de saison passée écarté du réassort', () => {
  const d = t.construireDirection(entree([
    fait('stock.lancements_epuises', null, { quantite: 2, detail: { produits: [
      { product_id: 'j1', nom: 'Julmust', quantite: 24, joursExposes: 5, plancherJour: 4.8, saison: { code: 'jul', nom: 'Noël suédois', pic: '2026-12-24', passee: true } },
      { product_id: 'k1', nom: 'Produit K', quantite: 10, joursExposes: 3, plancherJour: 3.3, saison: null },
    ] } }),
  ], { alertes: [
    { severity: 'attention', source: 'orc.sante_infra', message: 'Base à 80 % du quota', opened_at: '2026-12-11T05:00:00Z' },
    { severity: 'critique', source: 'orc.sante_infra', message: 'Sauvegarde absente depuis 48 h', opened_at: '2026-12-11T04:00:00Z' },
  ] }));
  const textes = d.actions.map(a => a.texte);
  assert.ok(textes.some(x => /1 alerte\(s\) critique\(s\) ouverte\(s\) : Sauvegarde absente/.test(x)));
  assert.ok(textes.some(x => /1 alerte\(s\) à surveiller/.test(x)));
  assert.equal(d.actions[0].priorite, 'haute');
  assert.deepEqual(d.moteurs.alertes.map(a => a.gravite), ['critique', 'attention'], 'critiques d’abord');
  assert.ok(textes.some(x => /^1 lancement\(s\) épuisé\(s\)/.test(x)), 'le lancement de Noël passé ne compte pas');
  assert.deepEqual(d.aDevelopper.lancements.map(l => l.product_id), ['k1']);
  assert.deepEqual(d.aDevelopper.saisonPassee, [{ product_id: 'j1', nom: 'Julmust', saison: 'Noël suédois' }]);
  assert.deepEqual(t.construireDirection(entree([])).moteurs.alertes, [], 'sans alertes : liste vide');
});

test('§ 9 : la route est en lecture seule et gardée', () => {
  const src = require('node:fs').readFileSync(require('node:path').resolve(__dirname, '../../src/app/api/supply/direction/route.ts'), 'utf8');
  assert.match(src, /export async function GET/);
  assert.doesNotMatch(src, /export async function (POST|PUT|PATCH|DELETE)/);
  assert.doesNotMatch(src, /\.(insert|update|upsert|delete|rpc)\(/);
  // Lecture partagée avec le serveur MCP (lib/supply/lecture.ts, lecture seule, vérifiée par lecture.test.cjs).
  assert.ok(src.indexOf('garde(req)') >= 0 && src.indexOf('garde(req)') < src.indexOf('lireDirection('), 'garde avant toute lecture');
});
