import { supabaseAdmin } from '@/lib/supabase';
import { lireReglages } from '@/lib/growth/config';
import { analyser, type DonneesPie } from '@/lib/growth/moteurs/pie/analyse';
import { jourDe, reglagesPie, type ReglagesPie } from '@/lib/growth/moteurs/pie/commun';
import { chargerDonneesPie } from '@/lib/growth/moteurs/pie/donnees';
import type { ContexteTache, ResultatTache, Tache } from '@/lib/growth/types';
import { categoriser } from '@/lib/mouvements';
import { ajouterJours, estime, manquant, REGLE_VERSION } from '../commun';
import { growthDb } from '@/lib/growth/db';
import { agePlusAncien, capitalParAge, type EvenementSaison, lancementsEpuises, peremptionConnue, risquePeremption, saisonDe, stockDormant } from '../stock/valeur';
import { ecrireFaits, type FaitNouveau, mesure, remplacerDerivee, supplyDb, toutLire, verifier } from '../db';
import { erreurs } from '../prevision/scenarios';
import { calculerDisponibilite, calculerScenarios, HORIZON_ERREUR, lundi, mouvementsParProduit, ventesSemaine } from '../stock/calcul';
import { type DemandeAttente, demandeEnAttente } from '../stock/attente';
import type { Lot, Publication } from '../stock/disponibilite';

/* ═══════════════════════════════════════════════════════════════
   TÂCHES S01 / S02 (au type Tache de l'orchestrateur Growth)

   Lecture : chargerDonneesPie (même lecture que PIE, aucune requête en
   double), journal de publication (301), réceptions (v_receipts_v1).
   Écriture : tables dérivées de supply uniquement. Aucun produit,
   aucun prix, aucune commande n'est touché.
   ═══════════════════════════════════════════════════════════════ */

const ajustementPositif = new Set(['inventaire', 'controle', 'remplacement']);

async function lirePublications(boutique: string): Promise<Record<string, Publication[]>> {
  const lignes = await toutLire((de, a) => supplyDb().from('journal_publication')
    .select('id, product_id, actif, masque_rupture, le').eq('boutique_id', boutique).order('id').range(de, a), 'journal de publication');
  const out: Record<string, Publication[]> = {};
  for (const l of lignes) (out[l.product_id] = out[l.product_id] || []).push({ jour: jourDe(l.le), actif: l.actif, masqueRupture: !!l.masque_rupture });
  return out;
}

/** Lots FIFO : lignes de réception retenues, plus les entrées d'inventaire (sans pièce, mais réelles en rayon). */
async function lireLots(boutique: string, d: DonneesPie): Promise<Record<string, Lot[]>> {
  const recs = await toutLire((de, a) => supplyDb().from('v_receipts_v1')
    .select('reception_ref, ligne, product_id, recu_le, quantite_recue').eq('boutique_id', boutique)
    .order('reception_ref').order('ligne').range(de, a), 'réceptions');
  const out: Record<string, Lot[]> = {};
  const ajoute = (id: string, l: Lot) => (out[id] = out[id] || []).push(l);
  for (const r of recs) {
    const q = Number(r.quantite_recue) || 0;
    if (r.product_id && q > 0) ajoute(r.product_id, { ref: `${r.reception_ref}#${r.ligne}`, jour: String(r.recu_le).slice(0, 10), quantite: q });
  }
  const parJour: Record<string, number> = {};
  for (const a of d.ajustements) {
    if (!a.product_id || !(a.delta > 0) || !ajustementPositif.has(categoriser(a.reason))) continue;
    const k = a.product_id + '|' + a.jour;
    parJour[k] = (parJour[k] || 0) + a.delta;
  }
  for (const [k, q] of Object.entries(parJour)) {
    const [id, jour] = k.split('|');
    ajoute(id, { ref: 'ajustement-' + jour, jour, quantite: q });
  }
  return out;
}

/** Événements du calendrier (growth.calendar_events, 116) autour de l'année : table absente ou illisible → aucun. */
async function lireEvenements(boutique: string, aujourdhui: string): Promise<EvenementSaison[]> {
  const an = Number(aujourdhui.slice(0, 4));
  try {
    const { data, error } = await growthDb().from('calendar_events').select('code, name_fr, date_debut, date_pic, products_tags')
      .eq('boutique_id', boutique).eq('actif', true).gte('year', an - 1).lte('year', an + 1).limit(500);
    if (error || !Array.isArray(data)) return [];
    return data.map((e: any) => ({ code: String(e.code), nom: String(e.name_fr || e.code), debut: String(e.date_debut).slice(0, 10),
      pic: String(e.date_pic).slice(0, 10), tags: Array.isArray(e.products_tags) ? e.products_tags.map(String) : [] }));
  } catch {
    return [];
  }
}

/**
 * Alertes « prévenez-moi » en attente, comptées par produit : seule la
 * colonne product_id est lue, jamais une adresse. La lecture de PIE
 * (chargerDonneesPie) rend {} quand la table est illisible ; ce fait-ci
 * doit distinguer « aucune demande » de « illisible » : null → manquant.
 */
export async function lireAlertesEnAttente(): Promise<Record<string, number> | null> {
  try {
    const lignes = await toutLire((de, a) => supabaseAdmin.from('stock_alerts').select('product_id')
      .is('notified_at', null).order('product_id').order('id').range(de, a), 'alertes en attente');
    const out: Record<string, number> = {};
    for (const l of lignes) if (l.product_id) out[l.product_id] = (out[l.product_id] || 0) + 1;
    return out;
  } catch {
    return null;
  }
}

/** Fait stock.demande_en_attente : compte des demandes, ou manquant si les alertes sont illisibles (jamais 0 par défaut). */
export function faitDemandeEnAttente(attente: DemandeAttente | null, aujourdhui: string): FaitNouveau {
  if (attente === null) return { domaine: 'stock', cle: 'stock.demande_en_attente', valeur: manquant('alertes « prévenez-moi » illisibles'), periodeFin: aujourdhui };
  return mesure('stock', 'stock.demande_en_attente', attente.demandes, 'S01 × alertes « prévenez-moi »', 'B', {
    produits_nb: attente.produits, sans_route: attente.sansRoute, hors_suivi: attente.horsSuivi, produits: attente.liste.slice(0, 20),
  }, aujourdhui);
}

type Prepa = { d: DonneesPie; r: ReglagesPie; pubs: Record<string, Publication[]>; lots: Record<string, Lot[]> };

/* Une seule lecture complète par passage (contre-audit Growth du 6/12) :
   disponibilite, scenarios_demande et erreurs_prevision partagent la même
   lecture, gardée dix minutes dans le processus pour la même boutique et
   le même jour. Lecture seule : rien n'est jamais réécrit depuis ce cache. */
const LECTURE_TTL_MS = 10 * 60 * 1000;
const lectures = new Map<string, { expire: number; promesse: Promise<Omit<Prepa, 'r'> & { reglages: any }> }>();

function lecturePartagee(boutique: string, maintenant: Date) {
  const cle = boutique + '|' + jourDe(maintenant);
  const deja = lectures.get(cle);
  if (deja && deja.expire > Date.now()) return deja.promesse;
  const promesse = (async () => {
    const [reglages, d, pubs] = await Promise.all([lireReglages(boutique), chargerDonneesPie(boutique, maintenant), lirePublications(boutique)]);
    return { reglages, d, pubs, lots: await lireLots(boutique, d) };
  })();
  lectures.set(cle, { expire: Date.now() + LECTURE_TTL_MS, promesse });
  promesse.catch(() => lectures.delete(cle));
  return promesse;
}

async function preparer(ctx: ContexteTache): Promise<Prepa | ResultatTache> {
  const { reglages, d, pubs, lots } = await lecturePartagee(ctx.boutique, ctx.maintenant);
  if (Date.now() > ctx.echeance) return { statut: 'partiel', message: 'Temps écoulé après la lecture', cursor: { reprise: true } };
  return { d, r: reglagesPie(reglages), pubs, lots };
}
const estResultat = (x: any): x is ResultatTache => x && typeof x.statut === 'string';

const disponibilite: Tache = async (ctx) => {
  const debut = new Date();
  const p = await preparer(ctx);
  if (estResultat(p)) return p;
  const res = calculerDisponibilite(p.d, p.pubs, p.lots);
  const compteurs = { intervalles: res.intervalles.length, lots: res.ecoulements.length, produits: Object.keys(res.resumes).length };
  if (ctx.simulation) return { statut: 'ok', message: 'simulation : rien écrit', compteurs };
  const calcule = debut.toISOString();
  await remplacerDerivee('disponibilite', ctx.boutique, res.intervalles.map(i => ({
    boutique_id: ctx.boutique, product_id: i.product_id, debut: i.debut, fin: i.fin, etat: i.etat, jours: i.jours, ventes: i.ventes,
    calcule_le: calcule, regle_version: REGLE_VERSION,
  })), 'boutique_id,product_id,debut', debut);
  const jalon = (e: typeof res.ecoulements[number], pct: number) => e.jalons.find(j => j.pct === pct);
  await remplacerDerivee('ecoulement_lots', ctx.boutique, res.ecoulements.map(e => ({
    boutique_id: ctx.boutique, product_id: e.product_id, lot_ref: e.lot, recu_le: e.recu, quantite: e.quantite, vendu: e.vendu,
    jalon_25: jalon(e, 25)?.jour ?? null, jalon_50: jalon(e, 50)?.jour ?? null, jalon_80: jalon(e, 80)?.jour ?? null, jalon_100: jalon(e, 100)?.jour ?? null,
    exposes_25: jalon(e, 25)?.joursExposes ?? null, exposes_50: jalon(e, 50)?.joursExposes ?? null,
    exposes_80: jalon(e, 80)?.joursExposes ?? null, exposes_100: jalon(e, 100)?.joursExposes ?? null,
    censure: e.censure, taux_borne_basse: e.tauxBorneBasseJour, calcule_le: calcule,
  })), 'boutique_id,product_id,lot_ref', debut);
  return { statut: 'ok', compteurs };
};

const scenariosDemande: Tache = async (ctx) => {
  const debut = new Date();
  const p = await preparer(ctx);
  if (estResultat(p)) return p;
  const res = analyser(p.d, p.r);
  const dispo = calculerDisponibilite(p.d, p.pubs, p.lots);
  const lignes = calculerScenarios(res, p.d, p.r, dispo.resumes);
  // Indicateurs du bloc du matin : couverture sous une semaine, stock dormant depuis 60 jours.
  const enRupture = res.produits.filter(a => !a.masque && (a.rupture_en_cours || (a.couverture !== null && a.couverture < 7)));
  const ruptures = enRupture.length;
  // S01 en euros (estimations C au coût catalogue ; unités sans coût à part, jamais à 0).
  const capital = capitalParAge(res.produits, dispo.ecoulements, res.aujourdhui);
  const dormant = stockDormant(res.produits, 60, agePlusAncien(res.produits, dispo.ecoulements, res.aujourdhui));
  const dormants = dormant.liste.length;
  const peremption = risquePeremption(res.produits);
  const lancements = lancementsEpuises(dispo.ecoulements, 14, ajouterJours(res.aujourdhui, -120));
  const noms = new Map(res.produits.map(a => [a.id, a.nom]));
  // Saison de chaque lancement (étiquettes + slug de catégorie × calendrier) : un produit de Noël n'est pas reproposé après Noël.
  const evenements = lancements.length ? await lireEvenements(ctx.boutique, res.aujourdhui) : [];
  const slugs = new Map(p.d.categories.map(c => [c.id, c.slug]));
  const clesProduit = new Map(p.d.produits.map(x => [x.id, [...x.tags, ...(x.categorie_id && slugs.get(x.categorie_id) ? [String(slugs.get(x.categorie_id))] : [])]]));
  const saisons = new Map(lancements.map(l => [l.product_id, saisonDe(clesProduit.get(l.product_id) || [], evenements, res.aujourdhui)]));
  // § 10.4 : demande en attente sur les produits sans stock (comptes seulement, aucune conversion supposée).
  const alertes = await lireAlertesEnAttente();
  const attente = alertes === null ? null : demandeEnAttente(res.produits, alertes, p.d.produits.map(x => x.id));
  const compteurs = { lignes: lignes.length, produits: res.produits.length, ruptures, dormants, lancements_epuises: lancements.length,
    ...(attente === null ? {} : { demandes_en_attente: attente.demandes }) };
  if (ctx.simulation) return { statut: 'ok', message: 'simulation : rien écrit', compteurs };
  const calcule = debut.toISOString();
  await remplacerDerivee('scenarios_demande', ctx.boutique, lignes.map(l => ({ boutique_id: ctx.boutique, ...l, calcule_le: calcule })),
    'boutique_id,product_id,horizon_j', debut);
  await ecrireFaits(ctx.boutique, [
    // Liste pour le tableau de bord de direction (§ 9) : en rupture d'abord, puis la plus courte couverture.
    mesure('stock', 'stock.ruptures_imminentes', ruptures, 'S02 × PIE', 'B', {
      produits: [...enRupture].sort((a, b) => Number(b.rupture_en_cours) - Number(a.rupture_en_cours) || (a.couverture ?? 0) - (b.couverture ?? 0))
        .slice(0, 20).map(a => ({ product_id: a.id, nom: a.nom, rupture: !!a.rupture_en_cours, couverture_j: a.couverture === null ? null : Math.round(a.couverture * 10) / 10 })),
    }, res.aujourdhui),
    mesure('stock', 'stock.dormants_60j', dormants, 'S02 × PIE', 'B', {}, res.aujourdhui),
    { domaine: 'stock', cle: 'stock.capital_par_age', valeur: estime(capital.total.minor, 'S01 lots × coût catalogue', 'C'), quantite: capital.total.unites,
      periodeFin: res.aujourdhui, detail: { unites_sans_cout: capital.total.unitesSansCout, tranches: capital.tranches, produits: capital.parProduit.slice(0, 20) } },
    { domaine: 'stock', cle: 'stock.valeur_dormante_60j', valeur: estime(dormant.total.minor, 'S01 × PIE', 'C'), quantite: dormant.total.unites,
      periodeFin: res.aujourdhui, detail: { unites_sans_cout: dormant.total.unitesSansCout, produits: dormant.liste.slice(0, 20) } },
    { domaine: 'stock', cle: 'stock.valeur_risque_peremption', quantite: peremption.total.unites,
      valeur: peremptionConnue(peremption) ? estime(peremption.total.minor, 'PIE péremption × coût', 'C') : manquant('aucune DLUO saisie (growth.stock_lots)'),
      periodeFin: res.aujourdhui, detail: { unites_sans_cout: peremption.total.unitesSansCout, couverture_dluo: peremption.couvertureDluo,
        unites_avec_dluo: peremption.unitesAvecDluo, unites_stock: peremption.unitesStock, produits: peremption.liste.slice(0, 20) } },
    mesure('stock', 'stock.lancements_epuises', lancements.length, 'S01 écoulement des lots', 'B',
      // Liste reprise par les propositions d'achat (S03) : 60 au plus, les plus fortes demandes plancher d'abord.
      { produits: lancements.slice(0, 60).map(l => ({ ...l, nom: noms.get(l.product_id) || null, saison: saisons.get(l.product_id) ?? null })) }, res.aujourdhui),
    faitDemandeEnAttente(attente, res.aujourdhui),
  ], ctx.maintenant);
  return { statut: 'ok', compteurs };
};

/**
 * Hebdomadaire (lundi) : fige la prévision centrale à 7 jours de la
 * semaine qui commence, pose le réel des semaines écoulées, publie WAPE et
 * biais des 8 dernières semaines mesurées.
 */
const erreursPrevision: Tache = async (ctx): Promise<ResultatTache> => {
  const auj = jourDe(ctx.maintenant);
  const semaine = lundi(auj);
  const centrales = await toutLire((de, a) => supplyDb().from('scenarios_demande')
    .select('product_id, central').eq('boutique_id', ctx.boutique).eq('horizon_j', HORIZON_ERREUR).order('product_id').range(de, a), 'scénarios');
  const aMesurer = await toutLire((de, a) => supplyDb().from('erreurs_prevision')
    .select('product_id, semaine, prevu').eq('boutique_id', ctx.boutique).is('reel', null).lte('semaine', ajouterJours(auj, -7))
    .order('semaine').order('product_id').range(de, a), 'prévisions à mesurer');
  if (ctx.simulation) return { statut: 'ok', message: 'simulation : rien écrit', compteurs: { a_figer: centrales.length, a_mesurer: aMesurer.length } };

  if (centrales.length) {
    verifier(await supplyDb().from('erreurs_prevision').upsert(centrales.map(c => ({
      boutique_id: ctx.boutique, product_id: c.product_id, horizon_j: HORIZON_ERREUR, semaine, prevu: Number(c.central) || 0,
    })), { onConflict: 'boutique_id,product_id,horizon_j,semaine', ignoreDuplicates: true }), 'prévisions figées');
  }
  let mesurees = 0;
  if (aMesurer.length) {
    const { d } = await lecturePartagee(ctx.boutique, ctx.maintenant);
    const mvt = mouvementsParProduit(d);
    const parSemaine = new Map<string, Record<string, number>>();
    const mesure_le = new Date().toISOString();
    // Upsert groupé par lots de 500 (contre-audit Growth du 6/12) au lieu d'un UPDATE par produit et par semaine.
    const lignes = aMesurer.map(l => {
      const s = String(l.semaine).slice(0, 10);
      if (!parSemaine.has(s)) parSemaine.set(s, ventesSemaine(mvt, s));
      return { boutique_id: ctx.boutique, product_id: l.product_id, horizon_j: HORIZON_ERREUR, semaine: s, prevu: Number(l.prevu) || 0,
        reel: parSemaine.get(s)![l.product_id] || 0, mesure_le };
    });
    for (let i = 0; i < lignes.length; i += 500) {
      if (Date.now() > ctx.echeance) {
        return { statut: 'partiel', message: `Temps écoulé : ${mesurees} mesure(s) sur ${lignes.length}`, cursor: { reprise: true },
          compteurs: { figees: centrales.length, mesurees } };
      }
      verifier(await supplyDb().from('erreurs_prevision').upsert(lignes.slice(i, i + 500), { onConflict: 'boutique_id,product_id,horizon_j,semaine' }), 'réel');
      mesurees += Math.min(500, lignes.length - i);
    }
  }
  // Paginé et trié (contre-revue Growth du 7/12) : au-delà de 1 000 paires, une lecture simple n'en rendait qu'une partie.
  const mesures = await toutLire((de, a) => supplyDb().from('erreurs_prevision').select('prevu, reel')
    .eq('boutique_id', ctx.boutique).eq('horizon_j', HORIZON_ERREUR).not('reel', 'is', null).gte('semaine', ajouterJours(semaine, -56))
    .order('semaine').order('product_id').range(de, a), 'erreurs');
  const e = erreurs(mesures.map((m: any) => ({ prevu: Number(m.prevu), reel: Number(m.reel) })));
  if (e.wape !== null) {
    await ecrireFaits(ctx.boutique, [
      mesure('stock', 'prevision.wape_8s', Math.round(e.wape * 1000) / 1000, 'S02 erreurs', 'B', { biais: e.biais, n: e.n }, auj),
    ], ctx.maintenant);
  }
  return { statut: 'ok', compteurs: { figees: centrales.length, mesurees, paires: e.n } };
};

export const TACHES_SUPPLY_STOCK: Record<string, Tache> = {
  'supply.disponibilite': disponibilite,
  'supply.scenarios_demande': scenariosDemande,
  'supply.erreurs_prevision': erreursPrevision,
};
