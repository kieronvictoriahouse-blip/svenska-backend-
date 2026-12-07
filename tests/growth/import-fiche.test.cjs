const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chargerTs, racine } = require('./charger-ts.cjs');

/* Page Import par la passerelle IA commune (accord du titulaire du 7/12,
   § 5). Aucun réseau, aucune base, aucune clé réelle. Coordonnées de test
   fictives (example.com, numéros de démonstration). */

const F = chargerTs('src/lib/import/fiche.ts');
const { demanderIA } = chargerTs('src/lib/ia/passerelle.ts');
const { schemaAccepte, sortieMaxJetons, schemaPourApi, valider } = chargerTs('src/lib/ia/schemas.ts');
const { donneesPersonnelles } = chargerTs('src/lib/ia/confidentialite.ts');

const REGLAGES = {
  'ia.modeles': { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5' },
  'ia.tarifs': {
    'claude-haiku-5-5': { entree_usd_par_mtok: 0.1, sortie_usd_par_mtok: 0.5, verifie_le: '2026-12-07' },
    'claude-sonnet-5-5': { entree_usd_par_mtok: 3, sortie_usd_par_mtok: 15, verifie_le: '2026-12-07' },
  },
  'ia.gamme_max': 'sonnet',
  'ia.max_tokens': { defaut: 2048, plafond: 16000, taches: {} },
  'ia.reserve_raisonnement': 1024,
  'ia.entree_max_jetons': 50000,
  'ia.marge_prudence': 0.2,
  'ia.tarif_validite_jours': 90,
  'ia.effort': 'low',
  'ia.cache_jours': 7,
};

const SORTIE = {
  name_sv: 'Kalles Kaviar', name_fr: 'Crème d’œufs de cabillaud Kalles', name_en: 'Kalles Caviar',
  subtitle_sv: 'Originalet sedan 1954', subtitle_fr: 'L’original suédois depuis 1954', subtitle_en: 'The Swedish original',
  desc_sv: 'Rökt torskrom.', desc_fr: 'Une crème fumée et salée.', desc_en: 'Smoked cod roe spread.',
  ingredients_sv: 'Torskrom 56%, socker, rapsolja, salt', ingredients_fr: 'Œufs de cabillaud 56 %, sucre, huile de colza, sel', ingredients_en: 'Cod roe 56%, sugar, rapeseed oil, salt',
  allergens_sv: 'Innehåller: fisk', allergens_fr: 'Contient : poisson', allergens_en: 'Contains: fish',
  storage_sv: 'Kylvara', storage_fr: 'Au frais après ouverture', storage_en: 'Keep refrigerated',
  usage_sv: 'På smörgås', usage_fr: 'Sur une tartine avec un œuf dur', usage_en: 'On bread with egg',
  nutrition: { energie: '1 960 kJ / 470 kcal', graisses: '43 g', dont_satures: '3,5 g', glucides: '10 g', dont_sucres: '9,5 g', fibres: '0 g', proteines: '10 g', sel: '4,8 g', portion: '100 g' },
  weight: '190 g', brand: 'Abba', category: 'Condiments', labels: [],
  origin_sv: 'Sverige', origin_fr: 'Suède', origin_en: 'Sweden', emoji: '🐟',
  prix_page: 54.9, devise_page: 'SEK',
};

function monter(sortie = SORTIE, reserver) {
  const s = { appels: [], reservations: [], reglements: [], refus: [] };
  const stockage = {
    lireReglages: async () => REGLAGES,
    reserver: reserver || (async (r) => { s.reservations.push(r); return { ok: true, id: 11, reste_usd: 6.5 }; }),
    regler: async (id, r) => { s.reglements.push({ id, ...r }); },
    refuser: async (r) => { s.refus.push(r); return 12; },
    lireCache: async () => null,
    ecrireCache: async () => {},
    motifMoteur: async () => null,
  };
  const client = () => ({ messages: { create: async (corps) => {
    s.appels.push(corps);
    return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(sortie) }], usage: { input_tokens: 4000, output_tokens: 1200 } };
  } } });
  return { s, deps: { stockage, client, env: { ANTHROPIC_API_KEY: 'cle-de-test-sans-valeur' }, maintenant: () => new Date('2026-12-07T23:50:00Z') } };
}

const PAGE = `<!doctype html><html><head><title>Kalles Kaviar 190 g</title>
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[
 {"@type":"Organization","name":"Butiken AB","telephone":"+46 8 123 456 78","email":"kundtjanst@example.com",
  "contactPoint":{"@type":"ContactPoint","telephone":"08-123 456 78"}},
 {"@type":"Product","name":"Kalles Kaviar Original","description":"<p>Rökt torskrom&nbsp;– originalet.</p>",
  "brand":{"@type":"Brand","name":"Abba"},"gtin13":"7310350118021","sku":"118021",
  "weight":{"@type":"QuantitativeValue","value":190,"unitText":"g"},
  "nutrition":{"@type":"NutritionInformation","calories":"470 kcal","fatContent":"43 g","saltContent":"4,8 g"},
  "offers":{"@type":"Offer","price":"54.90","priceCurrency":"SEK","seller":{"@type":"Organization","name":"Butiken AB","telephone":"+46 8 123 456 78"}},
  "review":[{"@type":"Review","author":{"@type":"Person","name":"Anna Svensson"},"reviewBody":"Ring mig på 070-123 45 67"}],
  "aggregateRating":{"@type":"AggregateRating","ratingValue":4.8,"reviewCount":120}}
]}</script>
<style>.x{color:red}</style><script>var t="kundtjanst@example.com";</script></head>
<body><nav><a href="/">Hem</a><a href="/kontakt">Kontakt 08-123 456 78</a></nav>
<main><h1>Kalles Kaviar Original 190&nbsp;g</h1>
<p>Ingredienser: TORSKROM 56%, socker, rapsolja, salt, tomatpuré, potatisflingor, konserveringsmedel (natriumbensoat).</p>
<table><tr><th>Näringsvärde</th><th>per 100 g</th></tr><tr><td>Energi</td><td>1960 kJ / 470 kcal</td></tr><tr><td>Fett</td><td>43 g</td></tr></table>
<p>EAN 7310350118021 · Jämförpris 288,95 kr/kg · Bäst före 07.12.2027</p>
<div>Frågor? Mejla info@example.com eller ring 06 12 34 56 78</div>
<p>Pris: 54,90&nbsp;kr</p>
<p>Ring 0&#8203;70-123 45 67 för beställning</p>
</main>
<footer><p>Butiken AB · Storgatan 1 · 08-123 456 78 · kundtjanst@example.com</p></footer>
</body></html>`;

test('schéma : accepté par la passerelle, chaque texte borné, plancher sous le plafond de 16 000 jetons', () => {
  assert.equal(schemaAccepte(F.SCHEMA_IMPORT), true);
  const besoin = sortieMaxJetons(F.SCHEMA_IMPORT);
  assert.ok(Number.isInteger(besoin), 'chaque texte a maxLength ou enum, chaque liste maxItems');
  assert.ok(besoin + 1024 <= 16000, `plancher ${besoin + 1024}`);
  assert.deepEqual(valider(F.SCHEMA_IMPORT, SORTIE), [], 'la sortie de référence est conforme');
  // Les champs que la page Import lit restent présents.
  for (const k of ['name_fr', 'desc_fr', 'ingredients_fr', 'allergens_fr', 'nutrition', 'weight', 'brand', 'category', 'labels', 'origin_fr', 'emoji']) {
    assert.ok(F.SCHEMA_IMPORT.properties[k], k);
  }
  // Aucun champ de prix de vente ni de « best-seller » demandé au modèle.
  assert.equal(F.SCHEMA_IMPORT.properties.price, undefined);
  assert.equal(F.SCHEMA_IMPORT.properties.is_bestseller, undefined);
  assert.equal(donneesPersonnelles(`${F.SYSTEME_IMPORT}\n${JSON.stringify(schemaPourApi(F.SCHEMA_IMPORT))}`).length, 0);
});

test('lignesSures : retire les lignes à e-mail ou téléphone, garde GTIN, prix, dates et valeurs nutritionnelles', () => {
  const r = F.lignesSures([
    'Kalles Kaviar 190 g',
    'Mejla info@example.com',
    'Ring 06 12 34 56 78',
    'Kundtjänst 070-123 45 67',
    'Tel +46 8 123 456 78',
    'EAN 7310350118021',
    'Pris 54,90 kr · Jämförpris 288,95 kr/kg',
    'Bäst före 07.12.2027',
    'Energi 1960 kJ / 470 kcal',
    'Kalles Kaviar 190 g',
    '',
  ].join('\n'));
  assert.equal(r.retirees, 4);
  assert.deepEqual(r.texte.split('\n'), [
    'Kalles Kaviar 190 g', 'EAN 7310350118021', 'Pris 54,90 kr · Jämförpris 288,95 kr/kg', 'Bäst före 07.12.2027', 'Energi 1960 kJ / 470 kcal',
  ]);
  assert.equal(donneesPersonnelles(r.texte).length, 0);
  // Coupe entre deux lignes, jamais au milieu.
  const coupe = F.lignesSures('aaaa\nbbbb\ncccc', 10);
  assert.equal(coupe.texte, 'aaaa\nbbbb');
});

test('texteDePage : sans script, style, navigation ni pied de page ; entités décodées ; invisibles retirés', () => {
  const r = F.texteDePage(PAGE);
  assert.ok(r.texte.includes('Kalles Kaviar Original 190 g'), r.texte);
  assert.ok(r.texte.includes('Ingredienser: TORSKROM 56%'));
  assert.ok(/Energi \| 1960 kJ \/ 470 kcal/.test(r.texte), 'cellules d’une ligne de tableau réunies');
  assert.ok(r.texte.includes('EAN 7310350118021'));
  assert.ok(r.texte.includes('Pris: 54,90 kr'));
  assert.ok(!r.texte.includes('color:red') && !r.texte.includes('var t'), 'ni style ni script');
  assert.ok(!r.texte.includes('Storgatan') && !r.texte.includes('Hem'), 'ni pied de page ni navigation');
  assert.ok(!r.texte.includes('Frågor?'), 'ligne de contact retirée');
  assert.ok(!r.texte.includes('för beställning'), 'téléphone coupé par un caractère invisible : retiré quand même');
  assert.ok(r.retirees >= 2);
  assert.equal(donneesPersonnelles(r.texte).length, 0, r.texte);
});

test('JSON-LD : seuls les champs produit ; ni avis, ni auteur, ni vendeur, ni coordonnées ; prix lu', () => {
  const blocs = F.blocsJsonLd(PAGE);
  assert.equal(blocs.length, 1);
  const produits = F.produitsJsonLd(blocs);
  assert.equal(produits.length, 1);
  const r = F.lignesJsonLd(produits);
  assert.ok(r.texte.includes('nom : Kalles Kaviar Original'));
  assert.ok(r.texte.includes('description : Rökt torskrom'), r.texte);
  assert.ok(r.texte.includes('marque : Abba'));
  assert.ok(r.texte.includes('GTIN : 7310350118021'));
  assert.ok(r.texte.includes('poids : 190 g'));
  assert.ok(r.texte.includes('nutrition, matières grasses : 43 g'));
  assert.ok(r.texte.includes('prix affiché : 54.9 SEK'));
  for (const interdit of ['Anna', 'Svensson', 'Ring mig', 'Butiken', 'example.com', '123 456', 'ratingValue', '4.8']) {
    assert.ok(!r.texte.includes(interdit), `${interdit} absent`);
  }
  assert.deepEqual(F.prixJsonLd(produits), { montant: 54.9, devise: 'SEK' });
  assert.deepEqual(F.produitsJsonLd([{ '@type': 'Organization', name: 'x' }]), []);
  assert.deepEqual(F.blocsJsonLd('<script type="application/ld+json">{pas du json</script>'), []);
});

test('passerelle : la demande d’import passe (Sonnet, moteur SEO, tâche seo.import_fiche), rien de personnel ne part', async () => {
  const produits = F.produitsJsonLd(F.blocsJsonLd(PAGE));
  const d = F.demandeImport({ boutique: 'sc', hote: 'www.example.com', donnees: F.lignesJsonLd(produits).texte, texte: F.texteDePage(PAGE).texte });
  assert.equal(d.engine, 'SEO');
  assert.equal(d.tache, 'seo.import_fiche');
  assert.equal(d.gamme, 'sonnet');
  const m = monter();
  const r = await demanderIA(d, m.deps);
  assert.equal(r.statut, 'genere', JSON.stringify(r));
  assert.equal(m.s.appels.length, 1);
  const corps = m.s.appels[0];
  assert.equal(corps.model, 'claude-sonnet-5-5');
  assert.equal(corps.max_tokens, sortieMaxJetons(F.SCHEMA_IMPORT) + 1024, 'max_tokens au plancher du schéma');
  const envoye = JSON.stringify(corps);
  for (const interdit of ['info@', 'kundtjanst@', '06 12 34', '070-123', '+46 8', 'Anna Svensson', 'Storgatan']) {
    assert.ok(!envoye.includes(interdit), `${interdit} absent de l’envoi`);
  }
  assert.equal(donneesPersonnelles(`${corps.system}\n${corps.messages[0].content}`).length, 0);
  assert.equal(m.s.reservations.length, 1);
  assert.equal(m.s.reservations[0].engine, 'SEO');
  // (4 000 × 3 + 1 200 × 15) / 1e6 = 0,03 $
  assert.equal(r.cout_usd, 0.03);
  assert.deepEqual(m.s.reglements.map(x => [x.id, x.statut]), [[11, 'ok']]);
});

test('passerelle : le réglage ia.gammes_taches ramène l’import à Haiku sans redéploiement', async () => {
  const d = F.demandeImport({ boutique: 'sc', hote: 'shop.example.com', donnees: '', texte: 'Kalles Kaviar 190 g' });
  const m = monter();
  const reglages = { ...REGLAGES, 'ia.gammes_taches': { 'seo.import_fiche': 'haiku' } };
  m.deps.stockage.lireReglages = async () => reglages;
  const r = await demanderIA(d, m.deps);
  assert.equal(r.statut, 'genere');
  assert.equal(m.s.appels[0].model, 'claude-haiku-5-5', 'le réglage par tâche abaisse la gamme sans redéploiement');
});

test('refus de la passerelle : budget atteint → message lisible, aucun appel ; motifs couverts', async () => {
  const d = F.demandeImport({ boutique: 'sc', hote: 'shop.example.com', donnees: '', texte: 'Kalles Kaviar 190 g' });
  const m = monter(SORTIE, async () => ({ ok: false, motif: 'plafond_atteint', id: 13 }));
  const r = await demanderIA(d, m.deps);
  assert.equal(r.statut, 'non_genere');
  assert.equal(r.motif, 'plafond_atteint');
  assert.equal(m.s.appels.length, 0, 'aucun appel au fournisseur');
  const msg = F.messageRefus(r.motif);
  assert.equal(msg.statut, 503);
  assert.match(msg.message, /Budget IA du mois atteint/);
  for (const motif of ['arret', 'passerelle_inactive', 'niveau_insuffisant', 'cadence_depassee', 'donnee_personnelle', 'sortie_invalide', 'erreur_fournisseur', 'cle_absente', 'erreur_interne']) {
    const x = F.messageRefus(motif);
    assert.ok(x.statut >= 400 && x.message.length > 10, motif);
    assert.ok(!/sk-ant|cle-de-test/.test(x.message));
  }
});

test('fiche rendue : aucun prix de vente (0, à saisir) ; prix de la page à part, données structurées d’abord', () => {
  const f = F.ficheDepuisSortie(SORTIE, { montant: 54.9, devise: 'SEK' });
  assert.equal(f.price, 0);
  assert.deepEqual(f.prix_source, { montant: 54.9, devise: 'SEK', origine: 'donnees_structurees' });
  assert.equal(f.is_new, true);
  assert.equal(f.is_bestseller, false);
  assert.equal(f.prix_page, undefined);
  assert.equal(f.devise_page, undefined);
  assert.equal(f.name_fr, SORTIE.name_fr);
  assert.deepEqual(F.ficheDepuisSortie(SORTIE, null).prix_source, { montant: 54.9, devise: 'SEK', origine: 'texte' });
  assert.equal(F.ficheDepuisSortie({ ...SORTIE, prix_page: 0, devise_page: 'aucune' }, null).prix_source, null);
});

test('route /api/scrape : plus aucun appel direct à Anthropic ; seul lib/ia crée le client', () => {
  const route = fs.readFileSync(path.join(racine, 'src/app/api/scrape/route.ts'), 'utf8');
  assert.ok(!/@anthropic-ai\/sdk/.test(route), 'pas d’import du SDK');
  assert.ok(!/new Anthropic/.test(route), 'pas de client propre');
  assert.ok(/await demander\(demandeImport\(/.test(route), 'passe par demander()');
  assert.ok(/messageRefus\(r\.motif\)/.test(route), 'refus lisible');
  assert.ok(/export const maxDuration = 300/.test(route));
  const fichiers = [];
  const parcourir = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) parcourir(p);
      else if (/\.(ts|tsx)$/.test(e.name) && /new Anthropic\(/.test(fs.readFileSync(p, 'utf8'))) fichiers.push(path.relative(racine, p).replace(/\\/g, '/'));
    }
  };
  parcourir(path.join(racine, 'src'));
  assert.deepEqual(fichiers, ['src/lib/ia/index.ts']);
});
