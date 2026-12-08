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
  // Import réel du 8/12 (Ballerina) : « fullhärdat » rendu par « hydrogénée » seul ; le règlement 1169/2011 veut « totalement ».
  assert.match(F.SYSTEME_IMPORT, /fullhärdat.*totalement hydrogéné/);
  assert.match(F.SYSTEME_IMPORT, /delvis härdat.*partiellement hydrogéné/);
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

/* ─── Contre-audit Conversion du 8/12 : N2 (avis HTML), N3 (adresses internes), coupe ─── */

const A = chargerTs('src/lib/import/adresse.ts');

test('N2 : avis du HTML retirés (microdonnées, classes, id), contenu imbriqué compris ; la fiche reste', () => {
  const page = `<main class="produit"><h1>Kalles Kaviar</h1><p>Ingredienser: torskrom</p>
<section id="reviews"><h2>Omdömen</h2><div class="review"><div><b>Anna Svensson</b>, Göteborg</div><p>Fantastisk smak!</p></div></section>
<div itemprop="review" itemscope><span itemprop="author">Per Olsson</span><span itemprop="reviewBody">Bästa kaviaren</span></div>
<ul class='kundomdomen'><li>Lisa: gott</li></ul>
<div class="avis-clients"><p>Marie D. : délicieux</p></div>
<div data-x="1" class="product-testimonial"><p>Erik: toppen</p></div>
<p>Förvaring: kylvara</p></main>`;
  const r = F.texteDePage(page);
  for (const nom of ['Anna Svensson', 'Göteborg', 'Fantastisk', 'Per Olsson', 'Bästa', 'Lisa', 'Marie D.', 'Erik']) {
    assert.ok(!r.texte.includes(nom), `${nom} retiré`);
  }
  for (const garde of ['Kalles Kaviar', 'Ingredienser: torskrom', 'Förvaring: kylvara']) assert.ok(r.texte.includes(garde), garde);
  // Un conteneur marqué « with-reviews » qui porte toute la fiche n'est pas retiré en bloc ; ses avis le sont.
  const enveloppe = `<div class="product has-reviews"><h1>Daim</h1><p>Mjölkchoklad med knäck</p><p>Vikt 28 g</p><div class="review">Olle: gott</div></div>`;
  const e = F.texteDePage(enveloppe);
  assert.ok(e.texte.includes('Daim') && e.texte.includes('Mjölkchoklad med knäck'), e.texte);
  assert.ok(!e.texte.includes('Olle'));
  // Jamais fermé : la fin part (sens sûr), le début reste.
  assert.ok(F.texteDePage('<h1>Bubs</h1><div class="review">Nils: bra').texte === 'Bubs');
  // « preview » n'est pas un avis : la description qu'il porte reste.
  const apercu = F.texteDePage('<h1>Marabou</h1><div class="product-preview"><p>Mjölkchoklad 200 g</p></div><div class="productPreview">Kakao 30 %</div><div class="reviews">Ida: gott</div>');
  assert.ok(apercu.texte.includes('Mjölkchoklad 200 g') && apercu.texte.includes('Kakao 30 %'), apercu.texte);
  assert.ok(!apercu.texte.includes('Ida'));
});

test('N1 (import) : &commat; et &period; décodés, donc vus par le contrôle', () => {
  assert.equal(F.decoderEntites('anna&commat;example&period;se'), 'anna@example.se');
  assert.equal(F.texteDePage('<p>Kalles</p><p>Mejla anna&commat;example&period;se</p>').texte, 'Kalles');
});

test('coupe : une ligne qui ne tient plus est sautée, la suivante peut entrer ; un bloc géant est coupé puis contrôlé', () => {
  assert.equal(F.lignesSures('aaaa\n' + 'b'.repeat(20) + '\ncccc', 10).texte, 'aaaa\ncccc');
  const geant = ('ord '.repeat(10000)).trim();
  const r = F.lignesSures(geant, 1000);
  assert.ok(r.texte.length > 900 && r.texte.length <= 999, String(r.texte.length));
  assert.ok(!r.texte.endsWith(' '));
  const sale = 'ord '.repeat(100) + 'info@example.com ' + 'ord '.repeat(400);
  assert.equal(F.lignesSures(sale, 1000).texte, '', 'coupé puis contrôlé : la ligne coupée contient l’adresse, retirée');
});

test('N3 : adresses internes, noms locaux, ports et identifiants refusés ; adresses publiques acceptées', async () => {
  const motif = (u) => A.motifAdresse(new URL(u));
  for (const u of ['http://localhost/x', 'http://127.0.0.1/', 'http://2130706433/', 'http://10.1.2.3/', 'http://169.254.169.254/latest/meta-data',
    'http://172.16.0.1/', 'http://192.168.1.1/', 'http://[::1]/', 'http://[fd00::1]/', 'http://[::ffff:127.0.0.1]/', 'http://intranet/',
    'http://srv.internal/', 'http://imprimante.local/', 'ftp://example.com/', 'http://user:pw@example.com/', 'http://example.com:8080/', 'http://0.0.0.0/']) {
    assert.ok(motif(u), `${u} refusée`);
  }
  for (const u of ['https://www.ica.se/handla/produkt/kalles-kaviar', 'http://example.com/', 'https://example.com:443/x', 'http://192.0.78.9/']) {
    assert.equal(motif(u), null, `${u} acceptée`);
  }
  assert.equal(A.ipNonPublique('192.0.2.10'), true);
  assert.equal(A.ipNonPublique('100.64.0.1'), true);
  assert.equal(A.ipNonPublique('8.8.8.8'), false);
  assert.equal(A.ipNonPublique('2a00:1450:4001::1'), false);
  // Un nom public qui se résout vers une adresse interne est refusé (toutes les adresses sont lues).
  assert.equal(await A.motifAdresseResolue(new URL('https://piege.example.com/'), async () => ['93.184.216.34', '10.0.0.5']), 'adresse interne');
  assert.equal(await A.motifAdresseResolue(new URL('https://ok.example.com/'), async () => ['93.184.216.34']), null);
  assert.equal(await A.motifAdresseResolue(new URL('https://absent.example.com/'), async () => { throw new Error('ENOTFOUND'); }), 'nom d’hôte introuvable');
});

test('N3 : redirections suivies à la main, chaque étape contrôlée, 3 au plus', async () => {
  const appels = [];
  const reponse = (statut, location, corps = '') => ({
    status: statut, ok: statut >= 200 && statut < 300,
    headers: { get: (k) => (k.toLowerCase() === 'location' ? location : null) }, text: async () => corps,
  });
  const publique = async () => ['93.184.216.34'];
  const d = (suite) => ({ resoudre: publique, entetes: {}, delaiMs: 1000, fetch: async (u, o) => { appels.push([u, o.redirect]); return suite(u); } });

  let r = await A.lirePagePublique(new URL('https://a.example.com/p'), d(u => (u.endsWith('/p') ? reponse(301, '/q') : reponse(200, null, '<h1>ok</h1>'))));
  assert.equal(r.html, '<h1>ok</h1>');
  assert.equal(r.adresse.toString(), 'https://a.example.com/q');
  assert.ok(appels.every(([, red]) => red === 'manual'), 'jamais de redirection automatique');

  await assert.rejects(A.lirePagePublique(new URL('https://a.example.com/p'), d(() => reponse(302, 'http://169.254.169.254/latest'))), /adresse refusée \(adresse interne\)/);
  await assert.rejects(A.lirePagePublique(new URL('https://a.example.com/p'), d(() => reponse(302, 'http://localhost:3000/'))), /adresse refusée/);
  await assert.rejects(A.lirePagePublique(new URL('https://a.example.com/0'), d(u => reponse(302, u.replace(/\d+$/, n => String(Number(n) + 1))))), /plus de 3 redirections/);
  await assert.rejects(A.lirePagePublique(new URL('https://a.example.com/p'), d(() => reponse(404, null))), /HTTP 404/);
});

test('route /api/scrape : lit la page par lirePagePublique (DNS contrôlé), plus de fetch direct de l’URL saisie', () => {
  const route = fs.readFileSync(path.join(racine, 'src/app/api/scrape/route.ts'), 'utf8');
  assert.ok(/lirePagePublique\(depart/.test(route));
  assert.ok(/motifAdresse\(depart\)/.test(route));
  assert.ok(/resoudre: resoudreDns/.test(route));
  assert.ok(/lookup\(hote, \{ all: true, verbatim: true \}\)/.test(fs.readFileSync(path.join(racine, 'src/lib/import/adresse.ts'), 'utf8')));
  assert.ok(!/await fetch\(/.test(route), 'aucun fetch direct');
  // Images proposées : adresses publiques seulement (contre-audit Conversion du 8/12).
  assert.ok(/\.filter\(adressePubliqueEcrite\)/.test(route));
});

/* ─── Contre-audit Conversion du 8/12, restes : avis (N2 bis), IPv6, lecture bornée, images ─── */

test('N2 bis : gros bloc d’avis sans <h1> retiré en entier ; data-*, rating, shopreview ; preview gardé', () => {
  const avis = Array.from({ length: 40 }, (_, i) => `<div class="item"><span class="name">Kund${i} Andersson</span><p>Mycket gott, köper igen ${i}</p></div>`).join('');
  const page = `<h1>Kexchoklad</h1><p>Rån med choklad, 60 g</p><div class="reviews">${avis}</div><p>Förvaring: torrt</p>`;
  const r = F.texteDePage(page);
  assert.ok(!/Kund\d+/.test(r.texte), 'aucun nom d’avis');
  assert.ok(r.texte.includes('Rån med choklad, 60 g') && r.texte.includes('Förvaring: torrt'), r.texte);
  // Le conteneur de la fiche (gros, porteur du <h1>) reste ; ses avis partent.
  const fiche = `<div class="product with-reviews"><h1>Daim</h1><p>Mjölkchoklad med knäck</p><div class="review">Olle: gott</div></div>`;
  const f = F.texteDePage(fiche);
  assert.ok(f.texte.includes('Daim') && f.texte.includes('Mjölkchoklad med knäck') && !f.texte.includes('Olle'), f.texte);
  const divers = F.texteDePage('<h1>Bubs</h1><p>Skumgodis 90 g</p><div data-hook="review"><b>Sara L.</b> toppen</div><ul class="rating-list"><li>Pelle: 5/5</li></ul><div class="shopreview">Maja: bra</div><div class="decorating-tips">Tips: servera kall</div>');
  for (const nom of ['Sara L.', 'Pelle', 'Maja']) assert.ok(!divers.texte.includes(nom), nom);
  assert.ok(divers.texte.includes('Skumgodis 90 g') && divers.texte.includes('Tips: servera kall'), divers.texte);
});

test('IPv6 : forme canonique d’abord ; seule l’unicast globale passe (hors documentation, Teredo, 6to4)', () => {
  for (const ip of ['::7f00:1', '::127.0.0.1', '::ffff:0:7f00:1', '::ffff:7f00:1', 'fec0::1', 'feff::1', '2002:7f00:1::1', '0:0:0:0:0:0:0:1',
    '2001:0:4136:e378::1', '2001::1', '2001:db8::1', '2001:0db8::1', '2001:0000:4136:e378::1', '3fff::1', 'fc00::1', 'fe80::1', 'ff02::1', '64:ff9b::7f00:1', '100::1', '::']) {
    assert.equal(A.ipNonPublique(ip), true, `${ip} refusée`);
  }
  for (const ip of ['2a00:1450:4001::1', '2606:4700::1111', '2001:4860:4860::8888']) assert.equal(A.ipNonPublique(ip), false, `${ip} publique`);
  for (const u of ['http://[::127.0.0.1]/', 'http://[::ffff:0:7f00:1]/', 'http://[fec0::1]/', 'http://[2002:a00:1::1]/', 'http://[0:0:0:0:0:0:0:1]/']) {
    assert.ok(A.motifAdresse(new URL(u)), `${u} refusée`);
  }
});

test('lecture bornée : flux coupé à octetsMax, signalé tronqué ; jamais lu en entier', async () => {
  let lus = 0;
  let annule = false;
  const morceau = new Uint8Array(64 * 1024).fill(97);
  const flux = () => ({
    getReader: () => ({
      read: async () => { if (lus >= 100) return { done: true }; lus++; return { done: false, value: morceau }; },
      cancel: async () => { annule = true; },
    }),
  });
  const rep = { status: 200, ok: true, headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'image/png' : null) }, body: flux() };
  const d = { resoudre: async () => ['93.184.216.34'], entetes: {}, delaiMs: 1000, fetch: async () => rep };
  const l = await A.lirePublique(new URL('https://cdn.example.com/x.png'), { ...d, octetsMax: 200 * 1024 });
  assert.equal(l.tronque, true);
  assert.equal(l.octets.byteLength, 200 * 1024);
  assert.equal(l.type, 'image/png');
  assert.ok(annule && lus <= 4, `flux interrompu (${lus} morceaux lus)`);
  lus = 0; annule = false;
  const p = await A.lirePagePublique(new URL('https://a.example.com/p'), { ...d, fetch: async () => ({ ...rep, body: flux() }), octetsMax: 100 * 1024 });
  assert.equal(p.tronque, true);
  assert.equal(p.html.length, 100 * 1024);
  assert.equal(A.PAGE_OCTETS_MAX, 5 * 1024 * 1024);
});

test('restes 34f48aa (1) : seul le bloc porteur du PREMIER <h1> est fouillé ; un bloc d’avis avec son propre <h1> part en entier', () => {
  const avis = Array.from({ length: 40 }, (_, i) => `<div class="item"><span class="name">Kund${i} Berg</span><p>Gott ${i}</p></div>`).join('');
  const page = `<h1>Kexchoklad</h1><p>Rån med choklad, 60 g</p><section class="reviews"><h1>Omdömen</h1>${avis}</section><p>Förvaring: torrt</p>`;
  const r = F.texteDePage(page);
  assert.ok(!/Kund\d+/.test(r.texte) && !r.texte.includes('Omdömen'), r.texte);
  assert.ok(r.texte.includes('Rån med choklad, 60 g') && r.texte.includes('Förvaring: torrt'), r.texte);
  assert.equal(r.grosBlocAvisRetire, true);
  // Le conteneur de la fiche porte le premier <h1> : gardé, fouillé, pas d'avertissement.
  const fiche = F.texteDePage(`<div class="product with-reviews"><h1>Daim</h1><p>Mjölkchoklad med knäck</p><div class="review">Olle: gott</div></div>`);
  assert.ok(fiche.texte.includes('Mjölkchoklad med knäck') && !fiche.texte.includes('Olle'), fiche.texte);
  assert.equal(fiche.grosBlocAvisRetire, false);
});

test('restes 34f48aa (2) : conteneur « with-reviews » sans le titre (dans <header>) → retiré, et l’admin est averti', () => {
  const corps = 'Mjölkchoklad med knäck. '.repeat(40);
  const page = `<header><h1>Daim</h1></header><div class="product with-reviews"><p>${corps}</p></div>`;
  const r = F.texteDePage(page);
  assert.ok(!r.texte.includes('Mjölkchoklad'), 'sens sûr : le bloc marqué avis part');
  assert.equal(r.grosBlocAvisRetire, true);
  const normale = `<h1>Bubs</h1><p>${'Skumgodis 90 g, sur och söt. '.repeat(10)}</p><div class="review">Sara: bra</div>`;
  assert.equal(F.texteDePage(normale).grosBlocAvisRetire, false, 'petit bloc : pas d’avertissement');
  assert.match(F.AVERTISSEMENT_GROS_BLOC, /bloc marqué « avis »/);
  const route = fs.readFileSync(path.join(racine, 'src/app/api/scrape/route.ts'), 'utf8');
  assert.match(route, /avertissement: page\.grosBlocAvisRetire \? AVERTISSEMENT_GROS_BLOC : null/);
  const ecran = fs.readFileSync(path.join(racine, 'src/app/admin/import/page.tsx'), 'utf8');
  assert.match(ecran, /ia\?\.avertissement &&/);
});

test('contre-audit 6755317 (Y11) : conteneur de fiche entre 40 et 90 % de la page, porteur du premier <h1> → fouillé, pas retiré, pas d’avertissement', () => {
  const fiche = `<div class="product with-reviews"><h1>Kalles</h1><p>${'Kaviar med rökt torskrom, 300 g. '.repeat(6)}</p><div class="review">Olle: gott</div></div>`;
  const reste = `<p>${'Leverans inom 3 dagar. '.repeat(10)}</p>`;
  const page = fiche + reste;
  const part = fiche.length / page.length;
  assert.ok(part > 0.42 && part < 0.85, `part du conteneur : ${part}`);
  const r = F.texteDePage(page);
  assert.ok(r.texte.includes('torskrom') && !r.texte.includes('Olle'), r.texte);
  assert.equal(r.grosBlocAvisRetire, false);
});

test('restes 34f48aa (3) : classes camelCase starRating / averageRating retirées ; decoratingTips gardé', () => {
  const r = F.texteDePage('<h1>Plopp</h1><p>Mjölkchoklad 40 g</p><div class="starRating">Nils: 5</div><span id="averageRating">Eva: 4,8</span><div data-widget="userRating">Ola: 3</div><div class="decoratingTips">Tips: kyl ner</div><div class="ratingList">Per: 2</div>');
  for (const nom of ['Nils', 'Eva', 'Ola', 'Per']) assert.ok(!r.texte.includes(nom), nom);
  assert.ok(r.texte.includes('Mjölkchoklad 40 g') && r.texte.includes('Tips: kyl ner'), r.texte);
});

test('restes 34f48aa (5) : isSelfHosted — notre origine exacte, sans identifiant ; tout autre projet Supabase est copié chez nous', () => {
  const avant = process.env.NEXT_PUBLIC_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://projet.supabase.co';
  try {
    const { isSelfHosted } = chargerTs('src/lib/rehost-image.ts', { './supabase': { supabaseAdmin: {} } });
    assert.equal(isSelfHosted('https://projet.supabase.co/storage/v1/object/public/svenska-media/a.jpg'), true);
    assert.equal(isSelfHosted('https://PROJET.supabase.co:443/storage/v1/object/public/svenska-media/a.jpg'), true);
    for (const u of [
      'https://autre.supabase.co/storage/v1/object/public/b/x.jpg',
      'http://projet.supabase.co/storage/v1/object/public/svenska-media/a.jpg',
      'https://projet.supabase.co:8443/storage/v1/object/public/svenska-media/a.jpg',
      'https://moi@projet.supabase.co/storage/v1/object/public/svenska-media/a.jpg',
      'https://:secret@projet.supabase.co/storage/v1/object/public/svenska-media/a.jpg',
      'https://projet.supabase.co.exemple.com/storage/v1/object/public/x.jpg',
      'http://10.0.0.5/storage/v1/object/public/x.jpg',
      'https://exemple.com/storage/v1/object/public/x.jpg',
      'pas une adresse', '',
    ]) assert.equal(isSelfHosted(u), false, u);
    const src = fs.readFileSync(path.join(racine, 'src/lib/rehost-image.ts'), 'utf8');
    assert.ok(!/supabase\\\.co\$/.test(src), 'plus d’exception pour les autres projets *.supabase.co');
  } finally {
    if (avant === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = avant;
  }
});

test('suite4 : rapatriement en échec — une adresse refusée n’est plus enregistrée telle quelle, une adresse publique reste', async () => {
  const avant = process.env.NEXT_PUBLIC_SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://projet.supabase.co';
  try {
    let lectures = 0;
    const adresse = { ...A, lirePublique: async () => { lectures++; throw new Error('réseau coupé (test)'); } };
    const R = chargerTs('src/lib/rehost-image.ts', { './supabase': { supabaseAdmin: {} }, './import/adresse': adresse });
    for (const u of ['https://cdn.exemple.com/a.jpg', 'http://exemple.com/b.png', '//cdn.exemple.com/c.jpg', '/images/d.jpg', 'images/e.jpg', 'data:image/png;base64,AAAA']) {
      assert.equal(R.adresseSiEchec(u), u, u);
    }
    for (const u of ['http://10.0.0.5/x.jpg', 'https://127.0.0.1/x.jpg', 'http://localhost/x.jpg', 'https://moi:mdp@exemple.com/x.jpg',
      'https://exemple.com:8443/x.jpg', 'HTTP://192.168.1.2/x.jpg', '//10.0.0.5/x.jpg', 'http://[::1]/x.jpg', 'http://169.254.169.254/latest',
      // Lues comme absolues par un navigateur (contre-audit de a9b9e8f) :
      'http:/10.0.0.5/x.jpg', 'http:\\\\10.0.0.5\\x.jpg', '\\\\10.0.0.5\\x.jpg', '/\\10.0.0.5/x.jpg',
      // Autres schémas :
      'javascript:alert(1)', 'ftp://exemple.com/x.jpg', 'data:text/html,<b>x</b>',
      // Illisible :
      'https://[::1/x.jpg']) {
      assert.equal(R.adresseSiEchec(u), null, u);
    }
    assert.equal(await R.rapatrierOuGarder('http://10.0.0.5/x.jpg'), null);
    assert.equal(await R.rapatrierOuGarder('https://cdn.exemple.com/a.jpg'), 'https://cdn.exemple.com/a.jpg', 'échec réseau : l’adresse publique reste');
    const notre = 'https://projet.supabase.co/storage/v1/object/public/svenska-media/n.jpg';
    lectures = 0;
    const galerie = await R.rapatrierGalerie(['https://cdn.exemple.com/a.jpg', 'http://10.0.0.5/x.jpg', '/rel.jpg', notre, 'https://moi@exemple.com/y.jpg', '']);
    assert.deepEqual(galerie, ['https://cdn.exemple.com/a.jpg', '/rel.jpg', notre, ''], 'adresses refusées retirées, ordre gardé');
    assert.equal(lectures, 1, 'notre image et les adresses refusées ne sont jamais lues');
    // Images retirées : comptées et dites au back-office (« image retirée »).
    const fiche = { image_url: 'http://10.0.0.5/x.jpg', extra_images: ['https://cdn.exemple.com/a.jpg', 'http://10.0.0.5/y.jpg', 'https://moi@exemple.com/z.jpg', ''] };
    assert.equal(await R.rapatrierImagesFiche(fiche), 3);
    assert.equal(fiche.image_url, null);
    assert.deepEqual(fiche.extra_images, ['https://cdn.exemple.com/a.jpg', '']);
    const saine = { image_url: 'https://cdn.exemple.com/a.jpg', extra_images: [] };
    assert.equal(await R.rapatrierImagesFiche(saine), 0);
    assert.equal(saine.image_url, 'https://cdn.exemple.com/a.jpg');
    assert.equal(await R.rapatrierImagesFiche({}), 0);
    assert.match(R.messageImagesRetirees(1), /^Une image a été retirée : son adresse n’est pas publique/);
    assert.match(R.messageImagesRetirees(3), /^3 images ont été retirées/);
    for (const n of [0, -1, 1.5, NaN]) assert.equal(R.messageImagesRetirees(n), null, String(n));
    const rh = fs.readFileSync(path.join(racine, 'src/lib/rehost-image.ts'), 'utf8');
    assert.ok(/f\.image_url = await rapatrierOuGarder\(/.test(rh) && /f\.extra_images = await rapatrierGalerie\(/.test(rh));
    for (const [f, v] of [['src/app/api/products/route.ts', 'fields'], ['src/app/api/products/[id]/route.ts', 'updateData']]) {
      const src = fs.readFileSync(path.join(racine, f), 'utf8');
      assert.ok(new RegExp(`const imagesRetirees = messageImagesRetirees\\(await rapatrierImagesFiche\\(${v}\\)\\);`).test(src), f);
      assert.ok(/warning/.test(src) && /imagesRetirees \?/.test(src), f + ' : avertissement renvoyé');
      assert.ok(!/rehostImage\(/.test(src) && !/\|\| u\)/.test(src), f + ' : plus de repli brut sur l’adresse d’origine');
    }
  } finally {
    if (avant === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = avant;
  }
});

test('rehostImage : plus de fetch direct ; adresse publique résolue, redirections contrôlées, 8 Mo au plus', () => {
  const src = fs.readFileSync(path.join(racine, 'src/lib/rehost-image.ts'), 'utf8');
  assert.ok(/lirePublique\(new URL\(srcUrl\)/.test(src));
  assert.ok(/resoudre: resoudreDns/.test(src));
  assert.ok(/octetsMax: MAX_BYTES/.test(src) && /if \(l\.tronque\) return null/.test(src));
  assert.ok(!/await fetch\(/.test(src), 'aucun fetch direct');
});

test('notes Conversion 87b9886 : un seul minuteur de message ; avertissement à la création lisible 9 s avant le retour à la liste', () => {
  for (const f of ['src/app/admin/import/page.tsx', 'src/app/admin/produits/nouveau/page.tsx']) {
    const src = fs.readFileSync(path.join(racine, f), 'utf8');
    assert.ok(/if \(minuteurToast\.current\) clearTimeout\(minuteurToast\.current\);/.test(src), f + ' : l’ancien minuteur est annulé');
    assert.ok(!/setToast\(m => \(m === msg/.test(src), f + ' : plus d’effacement comparé au texte');
  }
  const nouveau = fs.readFileSync(path.join(racine, 'src/app/admin/produits/nouveau/page.tsx'), 'utf8');
  assert.ok(/const delai = json\.warning \? 9000 : 1000;/.test(nouveau));
  assert.ok(/showToast\(json\.warning \? '⚠️ ' \+ json\.warning : t\('msgCree'\), delai\);/.test(nouveau));
  assert.ok(/setTimeout\(\(\) => router\.push\('\/admin\/produits'\), delai\);/.test(nouveau));
});