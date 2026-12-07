const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/* Sécurité des routes Supply, vérifiée sur le code : chaque méthode
   exportée passe par la garde administrateur (garde) ou, pour
   l'assistant d'achat, par le jeton Inkop (acheteurDeRequete), AVANT
   toute lecture ou écriture. Aucune route Supply n'écrit dans Odoo, la
   banque ou Stripe, et aucune ne paie. */

const RACINE = path.join(__dirname, '../../src/app/api/supply');
const routes = [];
(function parcourir(d) {
  for (const f of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, f.name);
    if (f.isDirectory()) parcourir(p); else if (f.name === 'route.ts') routes.push(p);
  }
})(RACINE);

const nom = (p) => path.relative(RACINE, p).replace(/\\/g, '/');
const INKOP = new Set(['inkop/route.ts', 'inkop/kvitto/route.ts']);
// Remontée des agrégats Odoo (314) : appelée par la tâche du connecteur, avec SON jeton (même accès que /api/odoo/retour).
const CONNECTEUR = new Set(['odoo-agregats/route.ts']);
const gardeAttendue = (r) => (INKOP.has(r) ? ['acheteurDeRequete(req)', 'Inkop'] : CONNECTEUR.has(r) ? ['jetonConnecteur(req)', 'connecteur'] : ['garde(req)', 'administrateur']);

test('Sécurité : toutes les routes Supply sont gardées avant tout accès aux données', () => {
  assert.ok(routes.length >= 17, 'routes trouvées : ' + routes.length);
  for (const r of routes) {
    const code = fs.readFileSync(r, 'utf8');
    const methodes = code.split(/export async function (?=GET|POST|PATCH|DELETE|PUT)/).slice(1);
    assert.ok(methodes.length > 0, nom(r) + ' : aucune méthode');
    for (const m of methodes) {
      const verbe = m.slice(0, m.indexOf('('));
      const [appel, genre] = gardeAttendue(nom(r));
      const garde = m.indexOf(appel);
      assert.ok(garde >= 0, `${nom(r)} ${verbe} : pas de garde ${genre}`);
      const acces = ['supplyDb()', 'supabaseAdmin', 'growthDb()', 'lireBanque(', 'corpsJson(', 'req.json('].map(x => m.indexOf(x)).filter(i => i >= 0);
      if (acces.length) assert.ok(garde < Math.min(...acces), `${nom(r)} ${verbe} : données lues avant la garde`);
    }
  }
});

test('Sécurité : aucune route Supply ne paie, ne vire ni n’écrit dans Odoo ou Stripe', () => {
  const interdits = [/stripe\.(payouts|transfers|refunds|charges|paymentIntents)\.create/i, /odoo.*(create|write|unlink)\(/i, /\/api\/v\d\/transfer/i,
    /\b(executer|lancer|envoyer)Virement\s*\(/i, /\bpayer\s*\(/i];
  for (const r of routes) {
    const code = fs.readFileSync(r, 'utf8');
    for (const re of interdits) assert.ok(!re.test(code), `${nom(r)} : appel interdit ${re}`);
  }
  // Le moteur lui-même (tâches) : lecture seule des systèmes externes.
  const taches = path.join(__dirname, '../../src/lib/supply');
  (function parcourir(d) {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) parcourir(p);
      else if (p.endsWith('.ts')) for (const re of interdits) assert.ok(!re.test(fs.readFileSync(p, 'utf8')), `${path.relative(taches, p)} : ${re}`);
    }
  })(taches);
});

test('Sécurité : le jeton Inkop ne donne accès qu’aux routes de l’assistant', () => {
  for (const r of routes) {
    if (INKOP.has(nom(r))) continue;
    assert.ok(!fs.readFileSync(r, 'utf8').includes('acheteurDeRequete'), nom(r) + ' accepte le jeton Inkop');
  }
});
