import type { Motif } from './commun';

/* Libellés des motifs (pourquoi, risques, explications de score),
   partagés par l'export CSV et l'écran du back-office. Les paramètres
   s'insèrent par {nom}. */

type Langue = 'fr' | 'en' | 'sv';

export const LIBELLES_MOTIFS: Record<string, { fr: string; en: string; sv: string }> = {
  rupture_en_cours: { fr: 'En rupture depuis {jours} j', en: 'Out of stock for {jours} d', sv: 'Slut i lager i {jours} d' },
  couverture_courte: { fr: 'Couverture {jours} j < horizon {horizon} j', en: 'Cover {jours} d < horizon {horizon} d', sv: 'Täckning {jours} d < horisont {horizon} d' },
  prevision: { fr: 'Prévision {moyenne} u. sur {horizon} j (p90 {p90}, {methode})', en: 'Forecast {moyenne} u. over {horizon} d (p90 {p90}, {methode})', sv: 'Prognos {moyenne} st på {horizon} d (p90 {p90}, {methode})' },
  arrondi_pack: { fr: 'Arrondi au carton de {pack}', en: 'Rounded up to a pack of {pack}', sv: 'Avrundat till förpackning om {pack}' },
  plafond_peremption: { fr: 'Plafonné à {plafond} u. (péremption)', en: 'Capped at {plafond} u. (expiry)', sv: 'Begränsat till {plafond} st (bäst före)' },
  sous_minimum: { fr: 'Besoin {besoin} u. sous le minimum utile', en: 'Need {besoin} u. below useful minimum', sv: 'Behov {besoin} st under minimum' },
  reduit_budget: { fr: 'Réduit par le budget (recommandé {recommande})', en: 'Reduced by budget (recommended {recommande})', sv: 'Minskat av budget (rekommenderat {recommande})' },
  confiance_faible: { fr: 'Prévision peu sûre ({confiance})', en: 'Low-confidence forecast ({confiance})', sv: 'Osäker prognos ({confiance})' },
  historique_incomplet: { fr: 'Historique de stock incomplet', en: 'Incomplete stock history', sv: 'Ofullständig lagerhistorik' },
  peremption: { fr: '{unites} u. risquent de périmer ({dluo})', en: '{unites} u. may expire ({dluo})', sv: '{unites} st kan gå ut ({dluo})' },
  dluo_inconnue: { fr: 'Produit frais sans DLUO saisie', en: 'Fresh product without best-before date', sv: 'Färskvara utan bäst före-datum' },
  cout_manquant: { fr: 'Coût de revient manquant', en: 'Missing landed cost', sv: 'Inköpskostnad saknas' },
  precommande: { fr: 'En précommande', en: 'Pre-order', sv: 'Förbeställning' },
  sans_fournisseur: { fr: 'Aucun fournisseur associé', en: 'No supplier linked', sv: 'Ingen leverantör kopplad' },
  // Explications du score
  demande_neuf: { fr: 'Produit récent ({age} j) : demande inconnue, valeur neutre', en: 'New product ({age} d): demand unknown, neutral value', sv: 'Ny produkt ({age} d): okänd efterfrågan, neutralt värde' },
  demande_ventes: { fr: 'Rang des ventes 90 j corrigées ({ventes90} u.) et alertes ({alertes}) ; Google absent', en: 'Rank of 90-day corrected sales ({ventes90} u.) and alerts ({alertes}); no Google data', sv: 'Rang för korrigerad 90-dagarsförsäljning ({ventes90} st) och bevakningar ({alertes}); Google saknas' },
  demande_complete: { fr: 'Rang des ventes 90 j corrigées ({ventes90} u.), alertes ({alertes}) et impressions', en: 'Rank of 90-day corrected sales ({ventes90} u.), alerts ({alertes}) and impressions', sv: 'Rang för försäljning ({ventes90} st), bevakningar ({alertes}) och visningar' },
  marge_inconnue: { fr: 'Coût inconnu : valeur neutre', en: 'Unknown cost: neutral value', sv: 'Okänd kostnad: neutralt värde' },
  marge_unitaire: { fr: 'Rang de la marge unitaire ({marge} €)', en: 'Rank of unit margin ({marge} €)', sv: 'Rang för styckmarginal ({marge} €)' },
  marge_c06: { fr: 'Rang de la contribution unitaire C06 ({marge} €)', en: 'Rank of C06 unit contribution ({marge} €)', sv: 'Rang för C06-bidrag ({marge} €)' },
  stock_rupture: { fr: 'En rupture', en: 'Out of stock', sv: 'Slut i lager' },
  stock_sans_demande: { fr: 'En stock, aucune demande prévue', en: 'In stock, no demand forecast', sv: 'I lager, ingen prognos' },
  stock_couverture: { fr: 'Couverture {jours} j (pleine à {seuil} j)', en: 'Cover {jours} d (full at {seuil} d)', sv: 'Täckning {jours} d (full vid {seuil} d)' },
  source_absente: { fr: 'Source {source} absente : valeur neutre', en: 'Source {source} missing: neutral value', sv: 'Källa {source} saknas: neutralt värde' },
  conversion: { fr: 'Conversion {taux} sur {clics} clics', en: 'Conversion {taux} over {clics} clicks', sv: 'Konvertering {taux} på {clics} klick' },
  seo: { fr: 'Potentiel SEO {valeur}', en: 'SEO potential {valeur}', sv: 'SEO-potential {valeur}' },
  reachat_sans_acheteur: { fr: 'Aucun acheteur identifié : valeur neutre', en: 'No identified buyer: neutral value', sv: 'Ingen identifierad köpare: neutralt värde' },
  reachat: { fr: '{racheteurs} sur {acheteurs} acheteurs ont racheté (lissé par catégorie)', en: '{racheteurs} of {acheteurs} buyers bought again (category-smoothed)', sv: '{racheteurs} av {acheteurs} köpare köpte igen (utjämnat per kategori)' },
  saison_proche: { fr: 'Saison proche : {saison}', en: 'Season ahead: {saison}', sv: 'Säsong nära: {saison}' },
  saison_aucune: { fr: 'Aucune saison liée au produit', en: 'No season linked to the product', sv: 'Ingen säsong kopplad' },
  logistique: { fr: 'Frais {frais}, retrait seul {retrait}, précommande {precommande}', en: 'Fresh {frais}, pickup only {retrait}, pre-order {precommande}', sv: 'Färsk {frais}, endast hämtning {retrait}, förbeställning {precommande}' },
  cout_acquisition: { fr: 'CPC {cpc} € pour une marge de {marge} €', en: 'CPC {cpc} € for a {marge} € margin', sv: 'CPC {cpc} € för {marge} € marginal' },
};

const OUI_NON: Record<Langue, [string, string]> = { fr: ['oui', 'non'], en: ['yes', 'no'], sv: ['ja', 'nej'] };

export function libelleMotif(m: Motif, langue: Langue = 'fr'): string {
  const modele = LIBELLES_MOTIFS[m.code]?.[langue] || LIBELLES_MOTIFS[m.code]?.fr || m.code;
  return modele.replace(/\{(\w+)\}/g, (_, k) => {
    const v = (m as any)[k];
    if (typeof v === 'boolean') return v ? OUI_NON[langue][0] : OUI_NON[langue][1];
    if (typeof v === 'number') return langue === 'en' ? String(v) : String(v).replace('.', ',');
    return v === null || v === undefined ? '—' : String(v);
  });
}
