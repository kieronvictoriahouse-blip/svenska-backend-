import { texteSansDonneePersonnelle } from '../confidentialite';
import { cleValide, estRequeteDeMarque, normaliserSujet } from '../normaliser';
import type { DescriptionSource, Langue, PointSignal, ProduitCatalogue } from '../types';

/* ═══════════════════════════════════════════════════════════════
   MIE — ADAPTATEURS DES SOURCES INTERNES (0 €, sans appel externe)

   Les lignes arrivent déjà agrégées par semaine (lundi) depuis les
   fonctions SQL de la migration 107 : aucune adresse, aucun nom, aucun
   identifiant de panier n'est lu. Ces fonctions-ci ne font que
   normaliser les sujets et produire des points ; elles sont pures.
   ═══════════════════════════════════════════════════════════════ */

export const SOURCES_MIE: DescriptionSource[] = [
  { code: 'gsc', nom: 'Google Search Console', nature: 'demande_site', echelle: 'absolue', cadence: 'daily', cout: 'gratuit',
    mesure: 'Impressions, clics et position des recherches Google en France qui ont affiché le site (déjà collectées par Growth). Ne mesure pas les recherches où le site n’apparaît pas.' },
  { code: 'suggestions_clients', nom: 'Suggestions clients', nature: 'demande_exprimee', echelle: 'compte', cadence: 'daily', cout: 'gratuit',
    mesure: 'Produits demandés par le formulaire « suggérer un produit ». Seul le nom du produit est lu ; une suggestion qui contient un « @ » ou 8 chiffres ou plus est écartée avant stockage.' },
  { code: 'alertes_stock', nom: 'Alertes de retour en stock', nature: 'demande_exprimee', echelle: 'compte', cadence: 'daily', cout: 'gratuit',
    mesure: 'Inscriptions « prévenez-moi » par produit épuisé. Un produit masqué n’en reçoit pas : sa demande y est invisible.' },
  { code: 'paniers_agregats', nom: 'Paniers (compteurs anonymes)', nature: 'demande_site', echelle: 'compte', cadence: 'daily', cout: 'gratuit',
    mesure: 'Ajouts au panier par produit et par heure, sans identifiant (lot 2, depuis le 6 décembre 2026).' },
  { code: 'trends_manuel', nom: 'Google Trends (import CSV)', nature: 'demande_marche', echelle: 'relative_0_100', cadence: 'manuel', cout: 'gratuit',
    mesure: 'Intérêt relatif 0–100, comparable seulement à l’intérieur d’un même fichier. Chaque import remplace la série de ses termes.' },
  { code: 'trends_api', nom: 'Google Trends (API officielle)', nature: 'demande_marche', echelle: 'relative_0_100', cadence: 'weekly:1', cout: 'gratuit',
    mesure: 'Intérêt relatif mis à l’échelle de façon cohérente. En attente de l’accès accordé par Google (candidature du 6 décembre 2026).' },
  { code: 'wikipedia_vues', nom: 'Wikipedia (pages vues)', nature: 'demande_marche', echelle: 'absolue', cadence: 'weekly:1', cout: 'gratuit',
    mesure: 'Pages vues hebdomadaires des articles suivis sur fr.wikipedia, robots exclus : intérêt culturel en français, pas une intention d’achat. Sert aux profils saisonniers (3 ans d’historique).' },
  { code: 'concurrents', nom: 'Concurrents (relevés)', nature: 'offre_concurrente', echelle: 'prix_eur', cadence: 'manuel', cout: 'gratuit',
    mesure: 'Prix, promotions, disponibilité, frais et seuils de livraison relevés chez les concurrents validés par le titulaire, à la main ou par CSV. Historique conservé, aucune collecte automatique.' },
  { code: 'nouveautes_suede', nom: 'Nouveautés suédoises', nature: 'offre_fournisseur', echelle: 'compte', cadence: 'manuel', cout: 'gratuit',
    mesure: 'Produits signalés nouveaux par une enseigne suédoise (relevé manuel ou CSV), avec durée de conservation si connue.' },
  { code: 'calendrier', nom: 'Calendrier des fêtes', nature: 'calendrier', echelle: 'compte', cadence: 'monthly:1', cout: 'gratuit',
    mesure: 'Fêtes suédoises et accroches françaises des 400 prochains jours, dates calculées par règle ; une ligne corrigée à la main n’est jamais réécrite.' },
];

export const ajouterJours = (d: string, n: number) =>
  new Date(Date.parse(d + 'T00:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);

const jourIso = (d: unknown) => String(d ?? '').slice(0, 10);

type Accumulateur = Map<string, PointSignal>;
function cumuler(acc: Accumulateur, p: PointSignal, mode: 'somme' | 'max' = 'somme') {
  const k = [p.source, p.sujet_cle, p.mesure, p.geo, p.granularite, p.periode_debut].join('|');
  const deja = acc.get(k);
  if (!deja) { acc.set(k, { ...p }); return; }
  deja.valeur = mode === 'somme' ? deja.valeur + p.valeur : Math.max(deja.valeur, p.valeur);
  if (p.intention === 'achat' || (p.intention === 'culturel' && deja.intention === 'popularite')) deja.intention = p.intention;
}

export type LigneGsc = { semaine: string; requete: string; impressions: number | string; clics: number | string; position_moyenne: number | string | null };

/**
 * Search Console → points par sujet et par semaine. Plusieurs requêtes
 * qui donnent la même clé (« bonbons suédois », « bonbon suedois ») sont
 * réunies : impressions et clics additionnés (même source, même échelle),
 * position moyenne pondérée par les impressions.
 */
export function pointsGsc(lignes: LigneGsc[], termesMarque: string[]): PointSignal[] {
  const acc: Accumulateur = new Map();
  const positions = new Map<string, { somme: number; poids: number; base: PointSignal }>();
  for (const l of lignes) {
    if (!texteSansDonneePersonnelle(l.requete)) continue;
    const { cle, intention } = normaliserSujet(l.requete);
    if (!cleValide(cle) || estRequeteDeMarque(cle, termesMarque)) continue;
    const debut = jourIso(l.semaine);
    const impressions = Number(l.impressions) || 0;
    if (impressions <= 0) continue;
    const base: PointSignal = {
      source: 'gsc', sujet_cle: cle, sujet_brut: l.requete.slice(0, 300), langue: 'fr', geo: 'FR', granularite: 'semaine',
      periode_debut: debut, periode_fin: ajouterJours(debut, 6), mesure: 'impressions', valeur: impressions, intention,
    };
    cumuler(acc, base);
    cumuler(acc, { ...base, mesure: 'clics', valeur: Number(l.clics) || 0 });
    const pos = Number(l.position_moyenne);
    if (l.position_moyenne !== null && l.position_moyenne !== undefined && Number.isFinite(pos) && pos >= 1) {
      const k = cle + '|' + debut;
      const p = positions.get(k) || { somme: 0, poids: 0, base };
      p.somme += pos * impressions; p.poids += impressions;
      positions.set(k, p);
    }
  }
  const out = Array.from(acc.values());
  for (const { somme, poids, base } of Array.from(positions.values())) {
    if (poids > 0) out.push({ ...base, mesure: 'position', valeur: Math.round((somme / poids) * 100) / 100 });
  }
  return out;
}

export type LigneSuggestion = { semaine: string; produit: string; langue: string; demandes: number | string };

/** Suggestions clients : texte libre ; une ligne qui pourrait contenir une donnée personnelle est écartée en entier. */
export function pointsSuggestions(lignes: LigneSuggestion[]): PointSignal[] {
  const acc: Accumulateur = new Map();
  for (const l of lignes) {
    if (!texteSansDonneePersonnelle(l.produit)) continue;
    const { cle } = normaliserSujet(l.produit);
    if (!cleValide(cle)) continue;
    const debut = jourIso(l.semaine);
    const langue = (['fr', 'sv', 'en'].includes(l.langue) ? l.langue : 'fr') as Langue;
    cumuler(acc, {
      source: 'suggestions_clients', sujet_cle: cle, sujet_brut: l.produit.slice(0, 300), langue, geo: 'FR', granularite: 'semaine',
      periode_debut: debut, periode_fin: ajouterJours(debut, 6), mesure: 'demandes', valeur: Number(l.demandes) || 0, intention: 'achat',
    });
  }
  return Array.from(acc.values()).filter(p => p.valeur > 0);
}

export type LigneProduit = { semaine: string; product_id: string; valeur: number | string };

/** Alertes de stock et paniers : le sujet est le nom français de la fiche. */
export function pointsProduits(
  lignes: LigneProduit[], produits: Map<string, ProduitCatalogue>,
  source: 'alertes_stock' | 'paniers_agregats', mesure: 'demandes' | 'ajouts_panier',
): PointSignal[] {
  const acc: Accumulateur = new Map();
  for (const l of lignes) {
    const p = produits.get(l.product_id);
    if (!p) continue;
    const { cle } = normaliserSujet(p.name_fr);
    if (!cleValide(cle)) continue;
    const debut = jourIso(l.semaine);
    cumuler(acc, {
      source, sujet_cle: cle, sujet_brut: p.name_fr.slice(0, 300), langue: 'fr', geo: 'FR', granularite: 'semaine',
      periode_debut: debut, periode_fin: ajouterJours(debut, 6), mesure, valeur: Number(l.valeur) || 0, intention: 'achat',
      reference_externe: `product:${p.id}`,
    });
  }
  return Array.from(acc.values()).filter(p => p.valeur > 0);
}

/** Dernier dimanche couvert par toutes les sources (Search Console : J−2 au plus tôt). */
export function dimancheDeReference(aujourdhui: string): string {
  const limite = ajouterJours(aujourdhui, -3);
  const jour = new Date(Date.parse(limite + 'T00:00:00Z')).getUTCDay(); // 0 = dimanche
  return ajouterJours(limite, -jour);
}
