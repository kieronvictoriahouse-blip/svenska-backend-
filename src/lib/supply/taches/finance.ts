import { growthDb } from '@/lib/growth/db';
import { jourDe } from '@/lib/growth/moteurs/pie/commun';
import type { ContexteTache, Tache } from '@/lib/growth/types';
import { categoriser } from '@/lib/mouvements';
import { lireMouvementsStripe, soldeStripeAu } from '@/lib/odoo/stripe-mouvements';
import { poidsBrutGrammes } from '@/lib/quantites';
import { netEurCommande } from '@/lib/seuil-ue';
import { supabaseAdmin } from '@/lib/supabase';
import { type Anomalie, ajouterJours, cleAnomalie, ecartJours, estime, manquant, reel, REGLE_VERSION, type Valeur, versMinor } from '../commun';
import { blocMatin, faitCite, type FaitCite } from '../direction/questions';
import { budgetAchat } from '../achats/budget';
import { ecrireAnomalies, ecrireFaits, type FaitNouveau, lireParametres, mesure, supplyDb, toutLire, verifier } from '../db';
import { anomaliesStripe, classerStripe, type FactureCaisse, type MouvementClasse, rapprocherVentesWeb, type VenteRetenue } from '../finance/stripe';
import { mouvementsSansPiece, produitsIncomplets, type MouvementStock } from '../socle/anomalies';
import { caJourPrudent, disponiblePrudent, fluxProjection, projeter, provisionUrssaf, valeurSaisie } from '../tresorerie/tresorerie';
import { urssafParPeriode } from '../finance/banque';
import { abonnementsContrats, chargesOdooDuMois, coutIaDuMois, dettesFournisseurs, type FactureFournisseurOdoo, type PieceAchatOdoo, soldeBanqueLePlusRecent, urssafPayeeOdoo } from '../finance/sources';
import { dernierSoldeImporte, lireAgregatsOdoo, lireBanque, tableAbsente } from './compta';
import { tauxBce } from '@/lib/devise';

/* ═══════════════════════════════════════════════════════════════
   TÂCHES S00 / S07 / S10 / S13 (au type Tache de l'orchestrateur Growth)

   Lecture seule : Stripe (lib/odoo/stripe-mouvements.ts, déjà utilisé
   pour le relevé Odoo), commandes payées (growth.v_paid_orders), factures
   de caisse, produits, journal de stock. Écriture : supply uniquement.
   Aucun paiement, aucun virement, aucune écriture comptable.
   ═══════════════════════════════════════════════════════════════ */

const mois = (jour: string) => jour.slice(0, 7);
const debutMois = (jour: string) => jour.slice(0, 8) + '01';
const moisPrecedent = (jour: string) => { const [a, m] = jour.split('-').map(Number); return new Date(Date.UTC(a, m - 2, 1)).toISOString().slice(0, 10); };

type Commande = { order_number: string; jour: string; total: number; canal: 'web' | 'caisse' };

async function commandesPayees(boutique: string, depuis: string, jusqua: string): Promise<Commande[]> {
  const lignes = await toutLire((de, a) => growthDb().from('v_paid_orders')
    .select('id, order_number, jour, total, canal').eq('boutique_id', boutique).gte('jour', depuis).lte('jour', jusqua)
    .order('id').range(de, a), 'commandes payées');
  return lignes.map((o: any) => ({ order_number: o.order_number, jour: String(o.jour).slice(0, 10), total: Number(o.total) || 0, canal: o.canal === 'caisse' ? 'caisse' : 'web' }));
}

/** Commandes réelles annulées après paiement (leur encaissement n'est pas un essai). */
async function commandesAnnulees(boutique: string, depuis: string): Promise<Set<string>> {
  const lignes = await toutLire((de, a) => supabaseAdmin.from('orders').select('id, order_number')
    .eq('boutique_id', boutique).eq('status', 'cancelled').eq('is_test', false).gte('created_at', depuis)
    .order('id').range(de, a), 'commandes annulées');
  return new Set(lignes.map((o: any) => o.order_number).filter(Boolean));
}

/**
 * Commandes encaissées mais exclues des statistiques (exclude_from_stats) :
 * absentes de growth.v_paid_orders, elles restent du chiffre d'affaires
 * pour l'URSSAF (contre-audit du 6/12).
 */
async function commandesHorsStats(boutique: string, depuis: string): Promise<Commande[]> {
  const lignes = await toutLire((de, a) => supabaseAdmin.from('orders').select('id, order_number, created_at, total, status')
    .eq('boutique_id', boutique).eq('exclude_from_stats', true).eq('is_test', false).gte('created_at', depuis)
    .order('id').range(de, a), 'commandes hors statistiques');
  return lignes.filter((o: any) => !['cancelled', 'pending', 'abandoned'].includes(o.status))
    .map((o: any) => ({ order_number: o.order_number, jour: jourDe(o.created_at), total: Number(o.total) || 0, canal: 'web' as const }));
}

/**
 * Commandes remboursées, avec l'historique de la boutique. Leur net encaissé suit la règle de la
 * boutique (netEurCommande) : un remboursement « order_modified » est DÉJÀ retiré de orders.total.
 */
async function commandesRemboursees(boutique: string, depuis: string): Promise<Map<string, any>> {
  const lignes = await toutLire((de, a) => supabaseAdmin.from('orders')
    .select('id, order_number, total, refunded_amount, refunds, status, currency, total_eur, fx_rate')
    .eq('boutique_id', boutique).gt('refunded_amount', 0).gte('created_at', depuis)
    .order('id').range(de, a), 'commandes remboursées');
  return new Map(lignes.filter((o: any) => o.order_number).map((o: any) => [o.order_number, o]));
}

function historiqueRemboursements(refunds: unknown): Array<{ date?: string; amount?: number; order_modified?: boolean }> {
  try {
    const h = typeof refunds === 'string' ? JSON.parse(refunds) : refunds;
    return Array.isArray(h) ? h.filter(x => x && typeof x === 'object') : [];
  } catch { return []; }
}

const ventesRetenues = (c: Commande[]): VenteRetenue[] => c.filter(o => o.order_number).map(o => ({ numero: o.order_number, canal: o.canal, totalMinor: versMinor(o.total) }));

async function facturesCaisse(depuis: string, jusqua: string): Promise<FactureCaisse[]> {
  const lignes = await toutLire((de, a) => supabaseAdmin.from('invoices').select('number, date, total_ttc, status')
    .eq('client_name', 'Vente au marché').gte('date', depuis).lte('date', jusqua).order('number').range(de, a), 'factures de caisse');
  return lignes.filter((f: any) => !['cancelled', 'avoir'].includes(f.status))
    .map((f: any) => ({ numero: f.number, date: String(f.date).slice(0, 10), totalMinor: versMinor(Number(f.total_ttc) || 0) }));
}

/* ─── S10 · lecture et classement Stripe ─────────────────────── */

const stripeLecture: Tache = async (ctx) => {
  const auj = jourDe(ctx.maintenant);
  // Fenêtre glissante de 35 jours (mouvements tardifs repris, upsert idempotent). Premier passage : 400 jours,
  // pour le rapprochement J−60 → J−2 dès le départ (contre-audit du 6/12) et les frais réels de l'historique
  // que S06 rattache à chaque commande (aucune commande ne porte stripe_fee_eur en EUR).
  const deja = await supplyDb().from('mouvements_stripe').select('mouvement_id', { count: 'exact', head: true }).eq('boutique_id', ctx.boutique);
  if (deja.error) throw new Error('mouvements Stripe : ' + deja.error.message);
  const premier = !deja.count;
  const JOURS_PREMIER = 400;
  const depuis = ajouterJours(auj, premier ? -JOURS_PREMIER : -35);
  const [mv, commandes, caisse, annulees] = await Promise.all([
    lireMouvementsStripe(depuis, ajouterJours(auj, 1)),
    commandesPayees(ctx.boutique, ajouterJours(depuis, -3), auj),
    facturesCaisse(depuis, auj),
    commandesAnnulees(ctx.boutique, ajouterJours(depuis, -3)),
  ]);
  const classes = classerStripe(mv.map(m => ({ id: m.id, date: m.date, type: m.type, devise: m.devise, montant: m.montant, frais: m.frais, commande: m.commande })),
    ventesRetenues(commandes), caisse, annulees);
  const parId = new Map(mv.map(m => [m.id, m]));
  const compteurs: Record<string, number> = { mouvements: classes.length, jours_lus: premier ? JOURS_PREMIER : 35 };
  for (const c of classes) compteurs[c.categorie] = (compteurs[c.categorie] || 0) + 1;
  if (ctx.simulation) return { statut: 'ok', message: 'simulation : rien écrit', compteurs };
  // Ni nom ni e-mail du client : numéros de commande et de facture seulement.
  const lignes = classes.map(c => ({
    boutique_id: ctx.boutique, mouvement_id: c.id, jour: c.date, type_stripe: parId.get(c.id)?.type_stripe || c.type,
    categorie: c.categorie, devise: c.devise, montant_minor: c.montantMinor, frais_minor: c.fraisMinor,
    commande: c.commande, facture: c.facture || parId.get(c.id)?.facture || null, lu_le: new Date().toISOString(),
  }));
  for (let i = 0; i < lignes.length; i += 500) {
    verifier(await supplyDb().from('mouvements_stripe').upsert(lignes.slice(i, i + 500), { onConflict: 'boutique_id,mouvement_id' }), 'mouvements Stripe');
  }
  return { statut: 'ok', compteurs };
};

async function classesStockees(boutique: string, depuis: string): Promise<MouvementClasse[]> {
  const lignes = await toutLire((de, a) => supplyDb().from('mouvements_stripe')
    .select('mouvement_id, jour, categorie, devise, montant_minor, frais_minor, commande, facture, type_stripe')
    .eq('boutique_id', boutique).gte('jour', depuis).order('jour').order('mouvement_id').range(de, a), 'mouvements Stripe lus');
  return lignes.map((l: any) => ({
    id: l.mouvement_id, date: String(l.jour).slice(0, 10), type: 'encaissement', devise: l.devise,
    montant: Number(l.montant_minor) / 100, frais: Number(l.frais_minor) / 100, commande: l.commande,
    categorie: l.categorie, montantMinor: Number(l.montant_minor), fraisMinor: Number(l.frais_minor), facture: l.facture,
  }));
}

/* ─── S00 · faits et anomalies ───────────────────────────────── */

const TYPES_RECALCULES = ['produit_sans_cout', 'produit_sans_poids', 'produit_sans_ean', 'produit_sans_sku', 'stock_sans_piece',
  'encaissement_inexplique', 'test_mode_reel', 'ecart_encaissement', 'vente_sans_encaissement'];

const faitsEtAnomalies: Tache = async (ctx) => {
  const debut = new Date();
  const auj = jourDe(ctx.maintenant);
  const veille = ajouterJours(auj, -1);
  const [produits, mouvements, commandes, classes, params, depensesMois, usageIa, agregats, eurParUsd] = await Promise.all([
    toutLire((de, a) => supabaseAdmin.from('products').select('*').eq('boutique_id', ctx.boutique).order('id').range(de, a), 'produits'),
    toutLire((de, a) => supabaseAdmin.from('stock_movements').select('id, product_id, delta, quantity, type, reason, reference, created_at').order('id').range(de, a), 'mouvements de stock'),
    commandesPayees(ctx.boutique, moisPrecedent(auj), auj),
    classesStockees(ctx.boutique, ajouterJours(auj, -90)),
    lireParametres(ctx.boutique),
    // Sources connectées (mission du 7/12, § 5) : dépenses tenues par le back-office, journal IA, agrégats Odoo.
    toutLire((de, a) => supabaseAdmin.from('accounting_entries').select('id, category, amount, is_personal').eq('type', 'expense')
      .gte('date', debutMois(auj)).lte('date', auj).order('id').range(de, a), 'dépenses du mois'),
    toutLire((de, a) => growthDb().from('ai_usage').select('id, cost_usd, status').eq('boutique_id', ctx.boutique).eq('mois', debutMois(auj))
      .order('id').range(de, a), 'journal IA').catch((e): any[] | null => { if (tableAbsente(e)) return null; throw e; }),
    lireAgregatsOdoo(ctx.boutique),
    tauxBce('USD'),
  ]);

  const anomalies: Anomalie[] = [];
  anomalies.push(...produitsIncomplets(produits.map((p: any) => ({
    id: p.id, sku: p.sku || null, ean: p.ean || null, actif: !!p.is_active,
    coutEur: Number(p.cost_price) > 0 ? Number(p.cost_price) : null, poidsBrutG: poidsBrutGrammes(p),
  }))));
  const cout = new Map<string, number | null>(produits.map((p: any) => [p.id, Number(p.cost_price) > 0 ? Number(p.cost_price) : null]));
  const mvts: MouvementStock[] = mouvements.filter((m: any) => m.product_id).map((m: any) => ({
    id: String(m.id), productId: m.product_id, jour: jourDe(m.created_at),
    delta: m.delta != null ? Number(m.delta) : (m.type === 'out' ? -(Number(m.quantity) || 0) : Number(m.quantity) || 0),
    categorie: categoriser(m.reason) as MouvementStock['categorie'], reference: m.reference || null,
  }));
  anomalies.push(...mouvementsSansPiece(mvts, cout));
  anomalies.push(...anomaliesStripe(classes));

  // Rapprochement des ventes web sur les 60 derniers jours (hors les deux derniers, encore en cours d'encaissement),
  // jamais avant le lendemain du premier jour lu chez Stripe : sinon, de fausses « ventes sans encaissement ».
  const premierLu = await supplyDb().from('mouvements_stripe').select('jour').eq('boutique_id', ctx.boutique).order('jour', { ascending: true }).limit(1);
  if (premierLu.error) throw new Error('mouvements Stripe : ' + premierLu.error.message);
  const debutLu = premierLu.data?.[0]?.jour ? ajouterJours(String(premierLu.data[0].jour).slice(0, 10), 1) : null;
  const depuisRap = debutLu === null ? null : (debutLu > ajouterJours(auj, -60) ? debutLu : ajouterJours(auj, -60));
  const web = depuisRap === null || depuisRap > ajouterJours(auj, -2) ? []
    : ventesRetenues((await commandesPayees(ctx.boutique, depuisRap, ajouterJours(auj, -2))).filter(c => c.canal === 'web'));
  const expliques = params['stripe.ecarts_expliques'] && typeof params['stripe.ecarts_expliques'] === 'object' ? params['stripe.ecarts_expliques'] : {};
  const rap = rapprocherVentesWeb(classes, web, expliques);
  anomalies.push(...rap.ecarts);
  if (rap.sansEncaissement.length) {
    anomalies.push({
      cle: cleAnomalie('vente_sans_encaissement', mois(auj)), type: 'vente_sans_encaissement', gravite: 'basse',
      objet: `${rap.sansEncaissement.length} vente(s) web sans encaissement Stripe retrouvé (paiement hors Stripe ?)`,
      montantMinor: web.filter(v => rap.sansEncaissement.includes(v.numero)).reduce((s, v) => s + v.totalMinor, 0),
      preuve: { commandes: rap.sansEncaissement.slice(0, 30) },
    });
  }

  // Faits : chiffre d'affaires (commandes payées), encaissements Stripe, valeur du stock au coût.
  const somme = (l: Commande[]) => versMinor(l.reduce((s, o) => s + o.total, 0));
  const duMois = commandes.filter(o => o.jour >= debutMois(auj));
  const moisAvant = commandes.filter(o => o.jour >= moisPrecedent(auj) && o.jour < debutMois(auj));
  const encaisseMois = classes.filter(c => c.date >= debutMois(auj) && (c.categorie === 'vente_web' || c.categorie === 'vente_caisse'));
  const fraisMois = classes.filter(c => c.date >= debutMois(auj) && c.categorie !== 'devise_etrangere')
    .reduce((s, c) => s + (c.categorie === 'frais' ? Math.abs(c.montantMinor) : c.fraisMinor), 0);
  let valeurStock = 0, unitesSansCout = 0;
  for (const p of produits as any[]) {
    const q = Number(p.stock) || 0;
    if (q <= 0 || !p.track_stock) continue;
    const c = cout.get(p.id);
    if (c) valeurStock += versMinor(q * c); else unitesSansCout += q;
  }
  const faits: FaitNouveau[] = [
    { domaine: 'ventes', cle: 'ventes.ca.veille', valeur: reel(somme(commandes.filter(o => o.jour === veille)), 'commandes payées'), periodeDebut: veille, periodeFin: veille },
    { domaine: 'ventes', cle: 'ventes.ca.mois', valeur: reel(somme(duMois), 'commandes payées'), periodeDebut: debutMois(auj), periodeFin: auj, detail: { commandes: duMois.length } },
    { domaine: 'ventes', cle: 'ventes.ca.mois_precedent', valeur: reel(somme(moisAvant), 'commandes payées'), periodeDebut: moisPrecedent(auj), periodeFin: ajouterJours(debutMois(auj), -1), detail: { commandes: moisAvant.length } },
    { domaine: 'encaissements', cle: 'encaissements.stripe.mois', valeur: reel(encaisseMois.reduce((s, c) => s + c.montantMinor, 0), 'stripe'), periodeDebut: debutMois(auj), periodeFin: auj },
    { domaine: 'charges', cle: 'charges.frais_stripe.mois', valeur: reel(fraisMois, 'stripe'), periodeDebut: debutMois(auj), periodeFin: auj },
    // Coût moyen pondéré du catalogue : une estimation (C), avec les unités sans coût à part, jamais valorisées à 0.
    { domaine: 'stock', cle: 'stock.valeur_cout', valeur: estime(valeurStock, 'products.cost_price (PMP)', 'C'), periodeFin: auj, detail: { unites_sans_cout: unitesSansCout } },
    mesure('encaissements', 'stripe.ventes_web_rapprochees_60j', rap.rapprochees, 'stripe × commandes', 'A', { ecarts: rap.ecarts.length, sans_encaissement: rap.sansEncaissement.length, depuis: depuisRap }, auj),
  ];
  // Dépenses du mois déjà connues sans saisie. Chacune garde sa source ; le tableau de bord ne les additionne
  // pas à l'aveugle (les achats du back-office sont aussi dans les charges Odoo).
  const achatsMois = depensesMois.filter((e: any) => !e.is_personal && ['achat_marchandise', 'frais_logistique'].includes(e.category));
  const abonnements = abonnementsContrats(eurParUsd);
  const ia = coutIaDuMois(usageIa, eurParUsd);
  const odoo = chargesOdooDuMois(agregats, mois(auj));
  const periode = { periodeDebut: debutMois(auj), periodeFin: auj };
  faits.push(
    { domaine: 'achats', cle: 'charges.achats_marchandises.mois', ...periode,
      valeur: reel(versMinor(achatsMois.reduce((s: number, e: any) => s + Math.abs(Number(e.amount) || 0), 0)), 'back-office (réceptions, frais d’approche)', 'B'),
      detail: { ecritures: achatsMois.length } },
    { domaine: 'charges', cle: 'charges.abonnements.mois', ...periode, valeur: abonnements.valeur, detail: abonnements.detail },
    { domaine: 'charges', cle: 'charges.ia.mois', ...periode, valeur: ia.valeur, detail: ia.detail },
    { domaine: 'charges', cle: 'charges.odoo.mois', ...periode,
      valeur: odoo ? reel(odoo.totalMinor, 'Odoo (agrégats du connecteur)', 'B') : manquant('Odoo : charges du mois pas encore remontées'),
      detail: odoo ? { par_famille_minor: odoo.parFamille, comptes: odoo.comptes, au: odoo.au } : {} },
  );
  const compteurs = { anomalies: anomalies.length, faits: faits.length };
  if (ctx.simulation) return { statut: 'ok', message: 'simulation : rien écrit', compteurs };
  await ecrireFaits(ctx.boutique, faits, ctx.maintenant);
  await ecrireAnomalies(ctx.boutique, TYPES_RECALCULES, anomalies, debut);
  return { statut: 'ok', compteurs };
};

/* ─── S07 · trésorerie ───────────────────────────────────────── */

const tresorerie: Tache = async (ctx) => {
  const auj = jourDe(ctx.maintenant);
  const debut90 = ajouterJours(auj, -90);
  const [params, commandes, horsStats, rembourses, soldeStripe, classes, produits, releveImporte, banque, piecesOdoo, facturesOdoo, agregats] = await Promise.all([
    lireParametres(ctx.boutique),
    commandesPayees(ctx.boutique, debut90 < moisPrecedent(auj) ? debut90 : moisPrecedent(auj), auj),
    // Même fenêtre que les commandes payées : un remboursement de ce mois sur une commande plus ancienne compte (N7).
    commandesHorsStats(ctx.boutique, debut90 < moisPrecedent(auj) ? debut90 : moisPrecedent(auj)),
    // Lu par date de création : 30 jours de marge pour une commande créée bien avant son paiement.
    commandesRemboursees(ctx.boutique, ajouterJours(debut90 < moisPrecedent(auj) ? debut90 : moisPrecedent(auj), -30)),
    soldeStripeAu(ajouterJours(auj, 1)),
    classesStockees(ctx.boutique, ajouterJours(auj, -90)),
    toutLire((de, a) => supabaseAdmin.from('products').select('id, price, cost_price, stock, track_stock').eq('boutique_id', ctx.boutique).order('id').range(de, a), 'produits'),
    dernierSoldeImporte(ctx.boutique),
    lireBanque(ctx.boutique),
    // Sources connectées (mission du 7/12, § 5) : retour quotidien du connecteur Odoo, sans saisie.
    toutLire((de, a) => supabaseAdmin.from('odoo_envois').select('id, numero, date_piece, montant, odoo_etat, odoo_paiement, odoo_vu_le')
      .eq('type_piece', 'achat').order('id').range(de, a), 'pièces d’achat Odoo'),
    toutLire((de, a) => supabaseAdmin.from('odoo_factures_fournisseurs').select('odoo_id, numero, odoo_numero, type_piece, date_facture, montant_eur, montant, etat, paiement')
      .order('odoo_id').range(de, a), 'factures fournisseurs Odoo'),
    lireAgregatsOdoo(ctx.boutique),
  ]);
  const taux = params['cotisations.taux'] || {};
  const tauxCotisations = (Number(taux.urssaf) || 0) + (Number(taux.cfp) || 0);
  /* Assiette URSSAF (estimée, C), en recettes encaissées : chaque commande comptée (payées, y compris
     celles exclues des statistiques) entre au mois de son paiement pour ce qui a été encaissé, et
     chaque remboursement est retiré au mois où il a été fait (contre-audits N1 et N7 du 7/12) :
     · commande modifiée : le remboursement order_modified, déjà retiré de orders.total, est rajouté
       à l'encaissé d'origine puis retiré à sa date, une seule fois ;
     · commande annulée puis remboursée : hors assiette, son remboursement aussi.
     Sans historique daté et cohérent (ou hors euro) : règle de la boutique (netEurCommande), au mois
     de la commande. Non comptés : virements B2B hors commande. Un remboursement Stripe sans commande
     n'est pas retiré (sens prudent : provision plus haute). */
  const assiette = new Map<string, number>();
  const ajouter = (m: string, eur: number) => assiette.set(m, (assiette.get(m) || 0) + eur);
  for (const o of [...commandes, ...horsStats]) {
    const r = rembourses.get(o.order_number);
    if (!r) { ajouter(mois(o.jour), o.total); continue; }
    const hist = historiqueRemboursements(r.refunds);
    const deja = hist.filter(x => x.order_modified).reduce((s, x) => s + (Number(x.amount) || 0), 0);
    const autres = hist.filter(x => !x.order_modified).reduce((s, x) => s + (Number(x.amount) || 0), 0);
    const coherent = String(r.currency || 'EUR').toUpperCase() === 'EUR' && hist.length > 0
      && hist.every(x => typeof x.date === 'string' && /^\d{4}-\d{2}/.test(x.date))
      && Math.abs((Number(r.refunded_amount) || 0) - deja - autres) < 0.01;
    if (!coherent) {
      const n = netEurCommande(r);
      ajouter(mois(o.jour), n === null ? o.total : n);
      continue;
    }
    ajouter(mois(o.jour), (Number(r.total) || 0) + deja);
    // Historique daté en UTC : le mois se lit à l'heure de Paris, comme le jour des commandes (contre-audit N8).
    for (const x of hist) ajouter(mois(jourDe(String(x.date))), -(Number(x.amount) || 0));
  }
  const caMois = (m: string) => Math.max(0, versMinor(assiette.get(m) || 0));
  const precedent = mois(moisPrecedent(auj));
  // Paiements déjà faits : lus dans le relevé importé (paiement en M → CA de M − 1) ; une saisie du titulaire
  // (cotisations.urssaf_payees) pour un mois l'emporte sur la banque.
  const payees = params['cotisations.urssaf_payees'] && typeof params['cotisations.urssaf_payees'] === 'object' ? params['cotisations.urssaf_payees'] : {};
  const parBanque = urssafParPeriode(banque);
  // Puis Odoo (comptes 645/646) pour un mois que ni la saisie ni le relevé importé ne couvrent.
  const parOdoo = urssafPayeeOdoo(agregats);
  const paye = [
    ...Object.entries(payees).map(([m, eur]) => ({ mois: m, minor: versMinor(Number(eur) || 0) })),
    ...Object.entries(parBanque).filter(([m]) => !(m in payees)).map(([m, minor]) => ({ mois: m, minor })),
    ...Object.entries(parOdoo).filter(([m]) => !(m in payees) && !(m in parBanque)).map(([m, minor]) => ({ mois: m, minor })),
  ];
  const prov = provisionUrssaf([{ mois: precedent, caMinor: caMois(precedent) }, { mois: mois(auj), caMinor: caMois(mois(auj)) }], tauxCotisations, paye)
    .filter(p => p.echeance >= auj);
  const provTotal = prov.reduce((s, p) => s + p.resteMinor, 0);
  const reserveEur = Number(params['tresorerie.reserve_eur']) || 0;

  // Banque : le plus récent du relevé importé, du solde du journal Banque remonté d'Odoo (314) et du solde
  // saisi à la main (même vieillissement A → B → D). À date égale : importé, puis Odoo, puis saisie.
  const saisi = params['tresorerie.banque_releve'];
  const agBanque = agregats.find(a => a.cle === 'banque.solde');
  const banqueRetenue = soldeBanqueLePlusRecent([
    releveImporte ? { libelle: 'Banque (relevé importé)', minor: releveImporte.minor, au: releveImporte.au } : null,
    agBanque ? { libelle: 'Banque (journal Odoo)', minor: agBanque.montant_minor, au: agBanque.au } : null,
    saisi && Number.isSafeInteger(saisi.minor) && typeof saisi.au === 'string' ? { libelle: 'Banque (relevé saisi)', minor: saisi.minor, au: String(saisi.au).slice(0, 10) } : null,
  ]);
  const SOURCE_BANQUE: Record<string, string> = { 'Banque (relevé importé)': 'releve_importe', 'Banque (journal Odoo)': 'journal_odoo', 'Banque (relevé saisi)': 'releve_banque' };
  // Dettes fournisseurs : Odoo d'abord ; la saisie du titulaire ne sert qu'en secours, quand Odoo n'a jamais répondu.
  const restes = new Map(agregats.filter(a => a.cle.startsWith('achat_reste:')).map(a => [a.cle.slice('achat_reste:'.length), a.montant_minor] as [string, number]));
  const dettes = dettesFournisseurs(piecesOdoo as PieceAchatOdoo[], facturesOdoo as FactureFournisseurOdoo[], restes, auj);
  const composantes = [
    banqueRetenue
      ? { libelle: banqueRetenue.libelle, valeur: valeurSaisie({ minor: banqueRetenue.minor, au: banqueRetenue.au }, SOURCE_BANQUE[banqueRetenue.libelle], auj), signe: 1 as const }
      : { libelle: 'Banque (relevé saisi)', valeur: valeurSaisie(saisi, 'releve_banque', auj), signe: 1 as const },
    { libelle: 'Solde Stripe', valeur: reel(versMinor(soldeStripe), 'stripe', 'A', auj), signe: 1 as const },
    { libelle: `Provision URSSAF (${(tauxCotisations * 100).toFixed(1)} % du CA)`, valeur: estime(provTotal, 'S07 provision', 'C'), signe: -1 as const },
    dettes.valeur.statut !== 'manquant'
      ? { libelle: 'Dettes fournisseurs (Odoo, non soldées)', valeur: dettes.valeur, signe: -1 as const }
      : { libelle: 'Factures fournisseurs ouvertes (saisie)', valeur: valeurSaisie(params['tresorerie.dettes_fournisseurs'], 'dettes_fournisseurs', auj, 30), signe: -1 as const },
    { libelle: reserveEur ? 'Réserve de sécurité (réglage)' : 'Réserve de sécurité (non réglée : 0)', valeur: reel(versMinor(reserveEur), 'parametres', 'A'), signe: -1 as const },
  ];
  const dispo = disponiblePrudent(composantes);

  // Projection : ventes prévues (base prudente 28 j / 90 j) avec leurs cotisations, leur envoi et leur réachat.
  const dans = (j: number) => commandes.filter(o => o.jour > ajouterJours(auj, -j));
  const ca28 = versMinor(dans(28).reduce((s, o) => s + o.total, 0));
  const ca90 = versMinor(dans(90).reduce((s, o) => s + o.total, 0));
  const premiere = dans(90).reduce<string | null>((m, o) => (m === null || o.jour < m ? o.jour : m), null);
  const jours90 = premiere === null ? 0 : Math.max(28, Math.min(90, ecartJours(premiere, auj) + 1));
  const base = caJourPrudent(ca28, ca90, jours90);
  const commandesWebJour = base.base === '28j'
    ? dans(28).filter(o => o.canal === 'web').length / 28
    : (jours90 > 0 ? dans(90).filter(o => o.canal === 'web').length / jours90 : 0);
  const web = classes.filter(c => c.categorie === 'vente_web');
  const encWeb = web.reduce((s, c) => s + c.montantMinor, 0);
  const tauxFrais = encWeb > 0 ? web.reduce((s, c) => s + c.fraisMinor, 0) / encWeb : 0;
  let auCout = 0, auPrix = 0;
  for (const p of produits as any[]) {
    const q = Number(p.stock) || 0;
    if (q > 0 && p.track_stock && Number(p.cost_price) > 0 && Number(p.price) > 0) { auCout += q * Number(p.cost_price); auPrix += q * Number(p.price); }
  }
  const ratioCout = auPrix > 0 ? auCout / auPrix : null;
  const envoi = params['tresorerie.cout_envoi_commande_eur'];
  const { flux, limites } = fluxProjection({
    auj, horizonJours: 90, provisions: prov, caJourMinor: base.caJourMinor, commandesWebJour, tauxFrais,
    delaiVersementJours: 3, tauxCotisations, ratioCout,
    coutEnvoiCommandeMinor: envoi === undefined || envoi === null || !Number.isFinite(Number(envoi)) ? null : versMinor(Number(envoi)),
  });
  limites.push('virements B2B hors commande absents de l’assiette URSSAF');
  // La provision est déjà retirée du disponible : la projection part d'avant elle et la retire à son échéance (une seule fois).
  const projection = dispo.minor === null ? []
    : projeter(dispo.minor + provTotal, auj, flux).map(p => ({ ...p, base_ventes: base.base, limites }));
  const budget = budgetAchat(dispo.minor === null ? null : dispo.minor / 100, 0);
  const compteurs = { composantes: composantes.length, manquants: dispo.manquants.length, flux: flux.length };
  if (ctx.simulation) return { statut: 'ok', message: 'simulation : rien écrit', compteurs };

  verifier(await supplyDb().from('tresorerie_instantanes').upsert({
    boutique_id: ctx.boutique, au: auj, disponible_minor: dispo.minor, partiel_minor: dispo.partielMinor, statut: dispo.statut, fiabilite: dispo.fiabilite,
    composantes: composantes.map(c => ({ libelle: c.libelle, signe: c.signe, statut: c.valeur.statut, fiabilite: c.valeur.fiabilite, minor: c.valeur.minor, source: c.valeur.source, ref: c.valeur.ref ?? null })),
    manquants: dispo.manquants, projection, calcule_le: new Date().toISOString(),
  }, { onConflict: 'boutique_id,au' }), 'instantané de trésorerie');
  const calcule = new Date();
  const lignesFlux = flux.map((f, i) => ({ boutique_id: ctx.boutique, cle: `${f.source}:${f.date}:${i}`.slice(0, 120), le: f.date, montant_minor: f.minor,
    certitude: f.certitude, libelle: f.libelle, source: f.source, calcule_le: calcule.toISOString() }));
  verifier(await supplyDb().from('flux_prevus').upsert(lignesFlux, { onConflict: 'boutique_id,cle' }), 'flux prévus');
  verifier(await supplyDb().from('flux_prevus').delete().eq('boutique_id', ctx.boutique).lt('calcule_le', calcule.toISOString()), 'anciens flux');

  const dispoValeur: Valeur = dispo.minor === null ? manquant('S07 disponible prudent') : dispo.statut === 'reel'
    ? reel(dispo.minor, 'S07 disponible prudent', dispo.fiabilite === 'A' ? 'A' : 'B') : estime(dispo.minor, 'S07 disponible prudent', dispo.fiabilite === 'D' ? 'D' : 'C');
  await ecrireFaits(ctx.boutique, [
    { domaine: 'tresorerie', cle: 'tresorerie.disponible_prudent', valeur: dispoValeur, periodeFin: auj, detail: { partiel_minor: dispo.partielMinor, manquants: dispo.manquants } },
    { domaine: 'tresorerie', cle: 'tresorerie.solde_stripe', valeur: reel(versMinor(soldeStripe), 'stripe', 'A'), periodeFin: auj },
    { domaine: 'cotisations', cle: 'cotisations.provision', valeur: estime(provTotal, 'S07 provision', 'C'), periodeFin: auj, detail: { taux: tauxCotisations, mois: prov.map(p => p.mois) } },
    { domaine: 'achats', cle: 'achats.budget', valeur: budget === null ? manquant('S03 budget (trésorerie incomplète)') : estime(Math.round(budget * 100), 'S03 budget', 'C'), periodeFin: auj },
    { domaine: 'achats', cle: 'achats.dettes_fournisseurs', valeur: dettes.valeur, periodeFin: auj, detail: dettes.detail },
    { domaine: 'tresorerie', cle: 'tresorerie.solde_banque', valeur: composantes[0].valeur, periodeFin: banqueRetenue?.au ?? auj,
      detail: { source: composantes[0].libelle, au: banqueRetenue?.au ?? null } },
  ], ctx.maintenant);
  return { statut: 'ok', compteurs };
};

/* ─── S13 · bloc du rapport du matin ─────────────────────────── */

const blocRapportMatin: Tache = async (ctx) => {
  const auj = jourDe(ctx.maintenant);
  // Faits de la version de règle courante seulement : une ancienne version ne doit pas se mêler au bloc (contre-revue Growth du 7/12).
  const [faits, anomalies] = await Promise.all([
    toutLire((de, a) => supplyDb().from('faits').select('id, cle, montant_minor, quantite, statut, source, maj_le').eq('boutique_id', ctx.boutique)
      .eq('regle_version', REGLE_VERSION).order('id').range(de, a), 'faits'),
    toutLire((de, a) => supplyDb().from('anomalies').select('gravite').eq('boutique_id', ctx.boutique).eq('etat', 'ouverte').order('id').range(de, a), 'anomalies'),
  ]);
  const parCle = new Map<string, FaitCite>(faits.map((f: any) => [f.cle, faitCite(f)]));
  // Ruptures et dormants sont lus dans les faits par blocMatin : absents ou périmés → null, jamais 0.
  const bloc = blocMatin(auj, parCle, {
    anomaliesHautes: anomalies.filter((a: any) => a.gravite === 'haute').length, anomaliesMoyennes: anomalies.filter((a: any) => a.gravite === 'moyenne').length,
  }, ctx.maintenant);
  if (ctx.simulation) return { statut: 'ok', message: 'simulation : rien écrit', compteurs: { manquants: bloc.manquants.length } };
  verifier(await supplyDb().from('rapports').upsert({ boutique_id: ctx.boutique, jour: auj, bloc, calcule_le: new Date().toISOString() }, { onConflict: 'boutique_id,jour' }), 'bloc du matin');
  return { statut: 'ok', compteurs: { manquants: bloc.manquants.length } };
};

export const TACHES_SUPPLY_FINANCE: Record<string, Tache> = {
  'supply.stripe_lecture': stripeLecture,
  'supply.faits_et_anomalies': faitsEtAnomalies,
  'supply.tresorerie': tresorerie,
  'supply.bloc_rapport_matin': blocRapportMatin,
};

export type { ContexteTache };
