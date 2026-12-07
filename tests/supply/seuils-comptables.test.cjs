const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs } = require('../growth/charger-ts.cjs');

/* Seuils des écrans de comptabilité (src/lib/finance/seuils.ts) : par
   année civile, une seule source à partir de 2026 (REGLES_2026 du moteur
   Supply, migration 309). Les écrans affichaient encore le plafond micro
   2025 (188 700 €) et la franchise de TVA 2023-2024 (91 900 €), en 2025
   comme en 2026. */

const RACINE = path.join(__dirname, '../..');
const lire = (f) => fs.readFileSync(path.join(RACINE, f), 'utf8');
const s = chargerTs('src/lib/finance/seuils.ts');
const { REGLES_2026 } = chargerTs('src/lib/supply/simulation/niveaux.ts');

test('seuils : 2026 et après lus dans les règles datées du moteur Supply', () => {
  for (const annee of [2026, 2027, 2028]) {
    assert.deepEqual(s.seuilsComptables(annee), {
      plafondMicro: REGLES_2026.micro_plafond_ventes.valeur,
      franchiseTva: REGLES_2026.franchise_tva_seuil.valeur,
    }, String(annee));
  }
  assert.equal(s.seuilsComptables(2026).plafondMicro, 203100);
  assert.equal(s.seuilsComptables(2026).franchiseTva, 85000);
});

test('seuils : 2025 a la franchise de TVA à 85 000 € (LF 2024 art. 82), 2023-2024 à 91 900 €, année illisible jamais 2026 par erreur', () => {
  assert.deepEqual(s.seuilsComptables(2025), { plafondMicro: 188700, franchiseTva: 85000 });
  for (const annee of [2023, 2024]) {
    assert.deepEqual(s.seuilsComptables(annee), { plafondMicro: 188700, franchiseTva: 91900 }, String(annee));
  }
  assert.deepEqual(s.seuilsComptables(Number.NaN), { plafondMicro: 188700, franchiseTva: 91900 });
  // Copie : un appelant ne modifie pas le barème des autres.
  s.seuilsComptables(2025).plafondMicro = 1;
  assert.equal(s.seuilsComptables(2025).plafondMicro, 188700);
});

test('seuils : les deux écrans de comptabilité lisent l’année demandée, plus aucune constante figée', () => {
  for (const f of ['src/app/api/accounting/summary/route.ts', 'src/app/api/accounting/declarations/route.ts']) {
    const src = lire(f);
    assert.doesNotMatch(src, /188\s?700|91\s?900|203\s?100|85\s?000/, f + ' : seuil figé');
    assert.match(src, /seuilsComptables\((Number\()?year\)?\)/, f + ' : seuils de l’année demandée');
  }
});
