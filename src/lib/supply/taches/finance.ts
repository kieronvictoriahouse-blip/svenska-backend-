import { growthDb } from '@/lib/growth/db';
import { jourDe } from '@/lib/growth/moteurs/pie/commun';
import type { ContexteTache, Tache } from '@/lib/growth/types';
import { categoriser } from '@/lib/mouvements';
import { lireMouvementsStripe, soldeStripeAu } from '@/lib/odoo/stripe-mouvements';
import { supabaseAdmin } from '@/lib/supabase';
import { type Anomalie, ajouterJours, cleAnomalie, estime, manquant, reel, type Valeur, versMinor } from '../commun';
import { blocMatin, type FaitCite } from '../direction/questions';
import { budgetAchat } from '../achats/budget';
import { ecrireAnomalies, ecrireFaits, type FaitNouveau, lireParametres, mesure, supplyDb, toutLire, verifier } from '../db';
import { anomaliesStripe, classerStripe, type FactureCaisse, type MouvementClasse, rapprocherVentesWeb, type VenteRetenue } from '../finance/stripe';
import { mouvementsSansPiece, produitsIncomplets, type MouvementStock } from '../socle/anomalies';
import { disponiblePrudent, type Flux, fluxVentesPrevues, projeter, provisionUrssaf, valeurSaisie } from '../tresorerie/tresorerie';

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
  const depuis = ajouterJours(auj, -35); // fenêtre glissante : les mouvements tardifs sont repris, l'upsert est idempotent
  const [mv, commandes, caisse] = await Promise.all([
    lireMouvementsStripe(depuis, ajouterJours(auj, 1)),
    commandesPayees(ctx.boutique, ajouterJours(depuis, -3), auj),
    facturesCaisse(depuis, auj),
  ]);
  const classes = classerStripe(mv.map(m => ({ id: m.id, date: m.date, type: m.type, devise: m.devise, montant: m.montant, frais: m.frais, commande: m.commande })),
    ventesRetenues(commandes), caisse);
  const parId = new Map(mv.map(m => [m.id, m]));
  const compteurs: Record<string, number> = { mouvements: classes.length };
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
  const [produits, mouvements, commandes, classes, params] = await Promise.all([
    toutLire((de, a) => supabaseAdmin.from('products').select('*').eq('boutique_id', ctx.boutique).order('id').range(de, a), 'produits'),
    toutLire((de, a) => supabaseAdmin.from('stock_movements').select('id, product_id, delta, quantity, type, reason, reference, created_at').order('id').range(de, a), 'mouvements de stock'),
    commandesPayees(ctx.boutique, moisPrecedent(auj), auj),
    classesStockees(ctx.boutique, ajouterJours(auj, -90)),
    lireParametres(ctx.boutique),
  ]);

  const anomalies: Anomalie[] = [];
  anomalies.push(...produitsIncomplets(produits.map((p: any) => ({
    id: p.id, sku: p.sku || null, ean: p.ean || null, actif: !!p.is_active,
    coutEur: Number(p.cost_price) > 0 ? Number(p.cost_price) : null, poidsTexte: p.weight ?? null,
  }))));
  const cout = new Map<string, number | null>(produits.map((p: any) => [p.id, Number(p.cost_price) > 0 ? Number(p.cost_price) : null]));
  const mvts: MouvementStock[] = mouvements.filter((m: any) => m.product_id).map((m: any) => ({
    id: String(m.id), productId: m.product_id, jour: jourDe(m.created_at),
    delta: m.delta != null ? Number(m.delta) : (m.type === 'out' ? -(Number(m.quantity) || 0) : Number(m.quantity) || 0),
    categorie: categoriser(m.reason) as MouvementStock['categorie'], reference: m.reference || null,
  }));
  anomalies.push(...mouvementsSansPiece(mvts, cout));
  anomalies.push(...anomaliesStripe(classes));

  // Rapprochement des ventes web sur les 60 derniers jours (hors les deux derniers, encore en cours d'encaissement).
  const web = ventesRetenues((await commandesPayees(ctx.boutique, ajouterJours(auj, -60), ajouterJours(auj, -2))).filter(c => c.canal === 'web'));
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
    mesure('encaissements', 'stripe.ventes_web_rapprochees_60j', rap.rapprochees, 'stripe × commandes', 'A', { ecarts: rap.ecarts.length, sans_encaissement: rap.sansEncaissement.length }, auj),
  ];
  const compteurs = { anomalies: anomalies.length, faits: faits.length };
  if (ctx.simulation) return { statut: 'ok', message: 'simulation : rien écrit', compteurs };
  await ecrireFaits(ctx.boutique, faits, ctx.maintenant);
  await ecrireAnomalies(ctx.boutique, TYPES_RECALCULES, anomalies, debut);
  return { statut: 'ok', compteurs };
};

/* ─── S07 · trésorerie ───────────────────────────────────────── */

const tresorerie: Tache = async (ctx) => {
  const auj = jourDe(ctx.maintenant);
  const [params, commandes, soldeStripe, classes, produits] = await Promise.all([
    lireParametres(ctx.boutique),
    commandesPayees(ctx.boutique, moisPrecedent(auj), auj),
    soldeStripeAu(ajouterJours(auj, 1)),
    classesStockees(ctx.boutique, ajouterJours(auj, -90)),
    toutLire((de, a) => supabaseAdmin.from('products').select('id, price, cost_price, stock, track_stock').eq('boutique_id', ctx.boutique).order('id').range(de, a), 'produits'),
  ]);
  const taux = params['cotisations.taux'] || {};
  const tauxCotisations = (Number(taux.urssaf) || 0) + (Number(taux.cfp) || 0);
  const caMois = (m: string) => versMinor(commandes.filter(o => mois(o.jour) === m).reduce((s, o) => s + o.total, 0));
  const precedent = mois(moisPrecedent(auj));
  // Paiements URSSAF inconnus tant que la banque n'est pas lue : le mois précédent reste dû jusqu'à son échéance.
  const prov = provisionUrssaf([{ mois: precedent, caMinor: caMois(precedent) }, { mois: mois(auj), caMinor: caMois(mois(auj)) }], tauxCotisations, [])
    .filter(p => p.echeance >= auj);
  const provTotal = prov.reduce((s, p) => s + p.resteMinor, 0);
  const reserveEur = Number(params['tresorerie.reserve_eur']) || 0;

  const composantes = [
    { libelle: 'Banque (relevé saisi)', valeur: valeurSaisie(params['tresorerie.banque_releve'], 'releve_banque', auj), signe: 1 as const },
    { libelle: 'Solde Stripe', valeur: reel(versMinor(soldeStripe), 'stripe', 'A', auj), signe: 1 as const },
    { libelle: `Provision URSSAF (${(tauxCotisations * 100).toFixed(1)} % du CA)`, valeur: estime(provTotal, 'S07 provision', 'C'), signe: -1 as const },
    { libelle: 'Factures fournisseurs ouvertes (saisie)', valeur: valeurSaisie(params['tresorerie.dettes_fournisseurs'], 'dettes_fournisseurs', auj, 30), signe: -1 as const },
    { libelle: reserveEur ? 'Réserve de sécurité (réglage)' : 'Réserve de sécurité (non réglée : 0)', valeur: reel(versMinor(reserveEur), 'parametres', 'A'), signe: -1 as const },
  ];
  const dispo = disponiblePrudent(composantes);

  // Projection : ventes prévues (moyenne des 28 derniers jours) moins leur réachat au ratio coût/prix du stock actuel.
  const ca28 = versMinor(commandes.filter(o => o.jour > ajouterJours(auj, -28)).reduce((s, o) => s + o.total, 0));
  const web = classes.filter(c => c.categorie === 'vente_web');
  const encWeb = web.reduce((s, c) => s + c.montantMinor, 0);
  const tauxFrais = encWeb > 0 ? web.reduce((s, c) => s + c.fraisMinor, 0) / encWeb : 0;
  let auCout = 0, auPrix = 0;
  for (const p of produits as any[]) {
    const q = Number(p.stock) || 0;
    if (q > 0 && p.track_stock && Number(p.cost_price) > 0 && Number(p.price) > 0) { auCout += q * Number(p.cost_price); auPrix += q * Number(p.price); }
  }
  const ratioCout = auPrix > 0 ? auCout / auPrix : null;
  const flux: Flux[] = [
    ...prov.map(p => ({ date: p.echeance, minor: -p.resteMinor, certitude: 'certain' as const, libelle: `URSSAF ${p.mois}`, source: 'S07 provision' })),
    ...fluxVentesPrevues(auj, 90, Math.round(ca28 / 28), tauxFrais, 3),
  ];
  if (ratioCout !== null) {
    for (let s = 7; s <= 90; s += 7) {
      flux.push({ date: ajouterJours(auj, s), minor: -Math.round(ca28 / 28 * 7 * ratioCout), certitude: 'probable', libelle: 'réachat des ventes prévues (ratio coût/prix du stock)', source: 'S07' });
    }
  }
  const projection = dispo.minor === null ? [] : projeter(dispo.minor, auj, flux);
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
  ], ctx.maintenant);
  return { statut: 'ok', compteurs };
};

/* ─── S13 · bloc du rapport du matin ─────────────────────────── */

const blocRapportMatin: Tache = async (ctx) => {
  const auj = jourDe(ctx.maintenant);
  const [faits, anomalies] = await Promise.all([
    toutLire((de, a) => supplyDb().from('faits').select('id, cle, montant_minor, quantite, statut, source, maj_le').eq('boutique_id', ctx.boutique).order('id').range(de, a), 'faits'),
    toutLire((de, a) => supplyDb().from('anomalies').select('gravite').eq('boutique_id', ctx.boutique).eq('etat', 'ouverte').order('id').range(de, a), 'anomalies'),
  ]);
  const parCle = new Map<string, FaitCite>(faits.map((f: any) => [f.cle, { id: f.id, cle: f.cle, minor: f.montant_minor === null ? null : Number(f.montant_minor), statut: f.statut, source: f.source, maj_le: f.maj_le }]));
  const quantite = (c: string) => Number(faits.find((f: any) => f.cle === c)?.quantite) || 0;
  const bloc = blocMatin(auj, parCle, {
    ruptures: quantite('stock.ruptures_imminentes'), dormants: quantite('stock.dormants_60j'),
    anomaliesHautes: anomalies.filter((a: any) => a.gravite === 'haute').length, anomaliesMoyennes: anomalies.filter((a: any) => a.gravite === 'moyenne').length,
  });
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
