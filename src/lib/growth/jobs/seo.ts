import { jourParis } from '../cadence';
import { lireReglages } from '../config';
import { proposerOpportunite } from '../file';
import type { ContexteTache, ResultatTache, Tache } from '../types';
import { collisionsPrefixe, detecterSeo, detecterShp, economie, reglagesSeo } from '../moteurs/seo/detecteurs';
import {
  ajouterJours, chargerContribution, chargerGa4, chargerGsc, chargerInspections, chargerMerchant, chargerMieOuvertes, chargerPerf,
  chargerProduitsSeo, dernierJour, termesMarque,
} from '../moteurs/seo/donnees';

/* ═══════════════════════════════════════════════════════════════
   TÂCHES DES MOTEURS SEO ET SHP (mission du titulaire du 7/12, § 2)

   - seo.detecteurs  (quotidienne) : indexation, canonique, extraits peu
     cliqués, sur les 28 derniers jours de Search Console.
   - shp.diagnostics (quotidienne) : refus et qualité des fiches Merchant,
     offres vues sans clic, produits absents ou masqués.

   Lecture des données déjà collectées par sources.gsc, sources.merchant
   et sources.ga4 : aucun appel externe, aucune écriture hors de la file
   d'opportunités. Rien n'est modifié sur le site ni dans Merchant Center.
   Une source trop ancienne : la tâche s'ignore et le dit.
   ═══════════════════════════════════════════════════════════════ */

const FENETRE = 28;
const AGE_MAX_GSC = 7;
const AGE_MAX_MERCHANT = 3;
const RECUL_INSPECTIONS = 35;

const age = (jour: string, ref: string) => Math.round((Date.parse(ref + 'T00:00:00Z') - Date.parse(jour + 'T00:00:00Z')) / 86_400_000);

async function economieDuJour(boutique: string, jour: string, reglages: Record<string, any>) {
  const r = reglagesSeo(reglages);
  const [ga4, produits, contribution] = await Promise.all([
    chargerGa4(boutique, ajouterJours(jour, -FENETRE), ajouterJours(jour, -1)), chargerProduitsSeo(boutique), chargerContribution(boutique),
  ]);
  return { r, produits, eco: economie(ga4, contribution, r) };
}

/** Compteurs communs : contribution Supply lue, collisions de préfixe d'identifiant. */
const compteursEco = (eco: ReturnType<typeof economie>, produits: Parameters<typeof collisionsPrefixe>[0]) => ({
  lignes_supply: eco.lignesContribution, valeur_connue: eco.tauxContribution === null ? 0 : 1, collisions_prefixe: collisionsPrefixe(produits),
});

const detecteursSeo: Tache = async (ctx: ContexteTache): Promise<ResultatTache> => {
  const jour = jourParis(ctx.maintenant);
  const au = await dernierJour(ctx.boutique, 'gsc_daily', 'date');
  if (!au || age(au, jour) > AGE_MAX_GSC) {
    return { statut: 'ignoré', message: `Search Console trop ancienne (${au ?? 'aucune donnée'}) : rien à juger` };
  }
  const du = ajouterJours(au, -(FENETRE - 1));
  const reglages = await lireReglages(ctx.boutique);
  const pays = typeof reglages['seo.pays'] === 'string' ? reglages['seo.pays'] : 'fra';
  const [{ r, produits, eco }, gsc, inspections, mieOuvertes] = await Promise.all([
    economieDuJour(ctx.boutique, jour, reglages),
    chargerGsc(ctx.boutique, du, au, pays),
    chargerInspections(ctx.boutique, ajouterJours(jour, -RECUL_INSPECTIONS)),
    chargerMieOuvertes(ctx.boutique),
  ]);
  const opportunites = detecterSeo({
    gsc, inspections, produits, economie: eco, termesMarque: termesMarque(reglages), reglages: r, jour, periode: { du, au }, mieOuvertes,
  });
  for (const o of opportunites) await proposerOpportunite(ctx.boutique, o, reglages);
  const parType: Record<string, number> = {};
  for (const o of opportunites) parType[o.type] = (parType[o.type] || 0) + 1;
  return {
    statut: 'ok', message: `Search Console du ${du} au ${au}`,
    compteurs: { lignes_gsc: gsc.length, inspections: inspections.length, opportunites: opportunites.length, ...compteursEco(eco, produits), ...parType },
  };
};

const diagnosticsShp: Tache = async (ctx: ContexteTache): Promise<ResultatTache> => {
  const jour = jourParis(ctx.maintenant);
  const merchant = await chargerMerchant(ctx.boutique);
  if (!merchant.jour || age(merchant.jour, jour) > AGE_MAX_MERCHANT) {
    return { statut: 'ignoré', message: `Merchant Center trop ancien (${merchant.jour ?? 'aucun instantané'}) : rien à juger` };
  }
  const reglages = await lireReglages(ctx.boutique);
  const auPerf = (await dernierJour(ctx.boutique, 'merchant_perf_daily', 'date')) ?? ajouterJours(jour, -1);
  const duPerf = ajouterJours(auPerf, -(FENETRE - 1));
  const [{ r, produits, eco }, perf] = await Promise.all([
    economieDuJour(ctx.boutique, jour, reglages),
    chargerPerf(ctx.boutique, duPerf, auPerf),
  ]);
  const opportunites = detecterShp({ merchant: merchant.produits, perf, produits, economie: eco, reglages: r, jour, periode: { du: duPerf, au: auPerf } });
  for (const o of opportunites) await proposerOpportunite(ctx.boutique, o, reglages);
  const parType: Record<string, number> = {};
  for (const o of opportunites) parType[o.type] = (parType[o.type] || 0) + 1;
  return {
    statut: 'ok', message: `Merchant du ${merchant.jour}, performances du ${duPerf} au ${auPerf}`,
    compteurs: { produits_merchant: merchant.produits.length, lignes_perf: perf.length, opportunites: opportunites.length, ...compteursEco(eco, produits), ...parType },
  };
};

export const TACHES_SEO: Record<string, Tache> = {
  'seo.detecteurs': detecteursSeo,
  'shp.diagnostics': diagnosticsShp,
};
