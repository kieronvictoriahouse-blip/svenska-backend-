const test = require('node:test');
const assert = require('node:assert/strict');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* Sources connectées (mission du titulaire du 7/12, § 5) : agrégats Odoo (314),
   contrats, journal IA, transport sortant. Données FICTIVES. */

const S = chargerTs('src/lib/supply/finance/sources.ts');
const { validerAgregats } = chargerTs('src/lib/supply/finance/odoo-agregats.ts');

test('agrégats Odoo : sommes acceptées, dates et mois contrôlés, fin de mois ou aujourd’hui', () => {
  const { lignes, rejets } = validerAgregats({
    banque: { solde: 1234.56, au: '2026-12-06' },
    charges: [
      { mois: '2026-11', compte: '646000', libelle: 'Cotisations exploitant', montant: 50 },
      { mois: '2026-12', compte: '6226', libelle: 'Honoraires', montant: -12.5 },
      { mois: '2027-01', compte: '606100', montant: 3 },
      { mois: '2026-11', compte: '512000', montant: 3 },
    ],
    achats: [{ numero: 'PO-2026-031', reste_du: 12.3 }, { numero: 'PO-2026-032', reste_du: -1 }],
  }, '2026-12-07');
  assert.deepEqual(lignes.find(l => l.cle === 'banque.solde'), { cle: 'banque.solde', montant_minor: 123456, au: '2026-12-06', libelle: null });
  assert.equal(lignes.find(l => l.cle === 'charges:2026-11:646000').au, '2026-11-30');
  assert.equal(lignes.find(l => l.cle === 'charges:2026-12:6226').au, '2026-12-07');
  assert.equal(lignes.find(l => l.cle === 'charges:2026-12:6226').montant_minor, -1250, 'un avoir net reste négatif');
  assert.equal(lignes.find(l => l.cle === 'achat_reste:PO-2026-031').montant_minor, 1230);
  assert.equal(lignes.length, 4);
  assert.equal(rejets.length, 3, 'mois futur, compte hors classe 6, reste négatif');
});

test('agrégats Odoo : rien qui ressemble à une ligne bancaire (champ en trop, IBAN, date future)', () => {
  const { lignes, rejets } = validerAgregats({
    banque: { solde: 10, au: '2026-12-06', libelle: 'VIR SEPA X', iban: 'FR7612345678901234567890123' },
    charges: [{ mois: '2026-12', compte: '627', libelle: 'FR76 1234 5678 9012 3456 7890 123', montant: 1 }],
  }, '2026-12-07');
  assert.equal(lignes.find(l => l.cle === 'banque.solde').montant_minor, 1000);
  assert.ok(rejets.some(r => /« libelle » refusé/.test(r)) && rejets.some(r => /« iban » refusé/.test(r)));
  assert.equal(lignes.find(l => l.cle.startsWith('charges:')).libelle, null, 'libellé IBAN effacé');
  assert.ok(validerAgregats({ banque: { solde: 1, au: '2026-12-08' } }, '2026-12-07').rejets.length === 1, 'date future refusée');
  assert.deepEqual(validerAgregats('x', '2026-12-07'), { lignes: [], rejets: ['corps JSON attendu'] });
  const doublon = validerAgregats({ achats: [{ numero: 'PO-1', reste_du: 1 }, { numero: 'PO-1', reste_du: 2 }] }, '2026-12-07');
  assert.deepEqual(doublon.lignes.map(l => l.montant_minor), [200], 'une clé, une ligne : la dernière');
});

function route(autorise = true) {
  const ecrits = [];
  const supply = {
    from: (t) => {
      const q = { t, ops: [] };
      const p = new Proxy({}, { get(_, k) {
        if (k === 'then') return (ok) => Promise.resolve({ data: [{ cle: 'banque.solde', au: '2026-12-06', recu_le: '2026-12-07T05:40:00Z' }], error: null }).then(ok);
        return (...a) => { q.ops.push([k, a]); if (k === 'upsert') ecrits.push({ table: t, lignes: a[0], options: a[1] }); return p; };
      } });
      return p;
    },
  };
  const r = chargerTs('src/app/api/supply/odoo-agregats/route.ts', {
    'next/server': { NextResponse: { json: (body, init = {}) => ({ status: init.status ?? 200, body }) } },
    '@/lib/odoo/acces': { jetonConnecteur: async () => autorise },
    '@/lib/boutique': { boutiqueDeRequete: () => 'sc' },
    '@/lib/supply/db': { supplyDb: () => supply },
  });
  return { r, ecrits };
}
const requete = (corps) => ({ json: async () => corps, headers: new Map(), nextUrl: new URL('https://x/api/supply/odoo-agregats') });

test('route /api/supply/odoo-agregats : jeton du connecteur exigé, écriture par clé, rien de valide → 400', async () => {
  const sans = route(false);
  assert.equal((await sans.r.POST(requete({ banque: { solde: 1, au: '2026-12-01' } }))).status, 401);
  assert.equal((await sans.r.GET(requete(null))).status, 401);
  assert.equal(sans.ecrits.length, 0);

  const { r, ecrits } = route(true);
  const ok = await r.POST(requete({ banque: { solde: 99.9, au: '2026-12-01' }, achats: [{ numero: 'PO-2026-031', reste_du: 0 }] }));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.lignes, 2);
  assert.equal(ecrits[0].table, 'odoo_agregats');
  assert.deepEqual(ecrits[0].options, { onConflict: 'boutique_id,cle' });
  assert.ok(ecrits[0].lignes.every(l => l.boutique_id === 'sc' && typeof l.recu_le === 'string'));
  const vide = await r.POST(requete({ charges: [{ mois: 'x' }] }));
  assert.equal(vide.status, 400);
  assert.equal(ecrits.length, 1);
  const g = await r.GET(requete(null));
  assert.equal(g.body.attendu.mois_demandes.length, 13);
  assert.equal(g.body.dernier_envoi, '2026-12-07T05:40:00Z');
});

test('familles de comptes et charges Odoo du mois', () => {
  assert.equal(S.familleCompte('607000'), 'achats');
  assert.equal(S.familleCompte('624100'), 'transport');
  assert.equal(S.familleCompte('651000'), 'abonnements');
  assert.equal(S.familleCompte('646000'), 'cotisations');
  assert.equal(S.familleCompte('627000'), 'banque_paiement');
  assert.equal(S.familleCompte('618'), 'autres');
  const ag = [
    { cle: 'charges:2026-12:607000', montant_minor: 10000, au: '2026-12-06', libelle: null, recu_le: '' },
    { cle: 'charges:2026-12:627000', montant_minor: 250, au: '2026-12-06', libelle: null, recu_le: '' },
    { cle: 'charges:2026-11:607000', montant_minor: 999, au: '2026-11-30', libelle: null, recu_le: '' },
    { cle: 'banque.solde', montant_minor: 5, au: '2026-12-06', libelle: null, recu_le: '' },
  ];
  assert.deepEqual(S.chargesOdooDuMois(ag, '2026-12'), { totalMinor: 10250, parFamille: { achats: 10000, banque_paiement: 250 }, comptes: 2, au: '2026-12-06' });
  assert.equal(S.chargesOdooDuMois(ag, '2026-10'), null, 'mois non remonté : null, jamais 0');
  assert.deepEqual(S.urssafPayeeOdoo([{ cle: 'charges:2027-01:646000', montant_minor: 700, au: '2027-01-31', libelle: null, recu_le: '' }]), { '2026-12': 700 });
});

test('contrats : Supabase gratuit réel, Vercel 20 $ estimé au taux BCE, taux absent → manquant', () => {
  const sans = S.abonnementsContrats(null);
  assert.equal(sans.valeur.statut, 'manquant');
  const avec = S.abonnementsContrats(0.95);
  assert.equal(avec.valeur.statut, 'estime');
  assert.equal(avec.valeur.minor, 1900);
});

test('coût IA : journal absent → manquant (jamais 0) ; vide → 0 réel ; dépenses → estimé au taux BCE', () => {
  assert.equal(S.coutIaDuMois(null, 0.95).valeur.statut, 'manquant');
  assert.deepEqual(S.coutIaDuMois([], 0.95).valeur, { statut: 'reel', fiabilite: 'A', minor: 0, source: 'journal IA', ref: null });
  const v = S.coutIaDuMois([{ cost_usd: '0.40', status: 'ok' }, { cost_usd: 0.1, status: 'erreur' }], 0.9);
  assert.equal(v.valeur.statut, 'estime');
  assert.equal(v.valeur.minor, 45);
  assert.equal(S.coutIaDuMois([{ cost_usd: 1, status: 'ok' }], null).valeur.statut, 'manquant');
});

test('transport sortant : une expédition sans coût réel → manquant, partiel en détail ; retraits hors champ', () => {
  const m = S.transportSortant([
    { delivery_mode: 'mondial_relay', transport_cost_real: 4.92 },
    { delivery_mode: 'domicile_frais', transport_cost_real: null },
    { delivery_mode: 'pickup', transport_cost_real: null },
  ]);
  assert.equal(m.valeur.statut, 'manquant');
  assert.deepEqual(m.detail, { expeditions: 2, avec_cout: 1, sans_cout: 1, partiel_minor: 492 });
  const r = S.transportSortant([{ delivery_mode: 'mondial_relay', transport_cost_real: 4.92 }, { delivery_mode: 'pickup', transport_cost_real: 0 }]);
  assert.deepEqual(r.valeur, { statut: 'reel', fiabilite: 'A', minor: 492, source: 'cron livraisons (coût réel)', ref: null });
});

test('solde bancaire : le plus récent l’emporte, à date égale l’ordre des sources', () => {
  const r = S.soldeBanqueLePlusRecent([
    { libelle: 'importé', minor: 1, au: '2026-12-05' },
    { libelle: 'odoo', minor: 2, au: '2026-12-05' },
    null,
    { libelle: 'saisi', minor: 3, au: '2026-12-04' },
    { libelle: 'invalide', minor: 4, au: 'hier' },
  ]);
  assert.equal(r.libelle, 'importé');
  assert.equal(S.soldeBanqueLePlusRecent([null]), null);
});
