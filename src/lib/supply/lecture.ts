import { lireReglages } from '@/lib/growth/config';
import { growthDb } from '@/lib/growth/db';
import { analyser } from '@/lib/growth/moteurs/pie/analyse';
import { jourDe, reglagesPie } from '@/lib/growth/moteurs/pie/commun';
import { chargerDonneesPie } from '@/lib/growth/moteurs/pie/donnees';
import { supabaseAdmin } from '@/lib/supabase';
import { proposer, REPARTITION_DEFAUT, validerRepartition } from './achats/budget';
import { candidatsSupply, lancementsDuFait } from './achats/candidats';
import { ajouterJours, REGLE_VERSION, versMinor } from './commun';
import { lireParametres, supplyDb, toutLire } from './db';
import { estPerime, faitCite, type FaitCite, reconnaitre, repondre } from './direction/questions';
import { construireDirection } from './direction/tableau';
import { validerParametre } from './parametres';
import { agregerLignes, type AxeEconomie, type LigneEconomie, resumeEconomie } from './rentabilite/economie';
import { joursDeVente90, mouvementsParProduit } from './stock/calcul';
import { lireBanque } from './taches/compta';
import { AVANT_ACHAT_JOURS, bonAchatLu, bonsHorsTournee, ecartModele, etiquettesContreCommandes, rattacherVoyages, scenariosTournee, tourneesReelles, VOYAGE_FUTUR_MAX_JOURS, VOYAGE_PASSE_SANS_BON_JOURS } from './transport/reel';
import { paramsTournee, partManquante, validerVoyage } from './transport/tournee';

/* ═══════════════════════════════════════════════════════════════
   LECTURES SUPPLY PARTAGÉES — routes /api/supply et serveur MCP

   Le chargement des données de chaque vue, sorti des routes pour être
   appelé tel quel par le serveur MCP (mission du titulaire du 7/12 :
   « utilisation des calculs métier existants, sans duplication »). Les
   routes gardent leur garde administrateur, leurs écritures (proposition,
   journal des questions) et leurs réponses HTTP.

   · LECTURE SEULE : aucune insertion, mise à jour ni suppression ici.
   · AUCUNE GARDE ICI : l'appelant authentifie et fixe la boutique.
   · Rien d'inventé : un manquant reste manquant, un fait de plus de 36 h
     est périmé (estPerime), les statuts réel / estimé / manquant des
     faits passent tels quels.
   · Aucune ligne bancaire brute en sortie : lireTransport n'en rend que
     des totaux mensuels.
   ═══════════════════════════════════════════════════════════════ */

/** Entrée refusée (réponse 400 côté route). */
export class ErreurEntree extends Error {
  constructor(message: string) { super(message); this.name = 'ErreurEntree'; }
}
/** Lecture de la base en erreur (réponse 500 côté route). */
export class ErreurLecture extends Error {
  constructor(message: string) { super(message); this.name = 'ErreurLecture'; }
}
/** Statut HTTP d'une erreur de ce module ; null pour une autre erreur (à relancer). */
export function statutErreur(e: unknown): 400 | 500 | null {
  return e instanceof ErreurEntree ? 400 : e instanceof ErreurLecture ? 500 : null;
}

/* ─── Direction (§ 9) ─────────────────────────────────────────── */

const FAITS_DIRECTION = [
  'ventes.ca.veille', 'ventes.ca.mois', 'ventes.ca.mois_precedent', 'resultat.contribution.mois', 'rentabilite.couverture_commandes',
  'tresorerie.disponible_prudent', 'tresorerie.solde_banque', 'tresorerie.solde_stripe', 'cotisations.provision',
  'achats.budget', 'achats.dettes_fournisseurs',
  'charges.achats_marchandises.mois', 'charges.frais_stripe.mois', 'charges.transport_sortant.mois', 'charges.abonnements.mois', 'charges.ia.mois', 'charges.odoo.mois',
  'stock.ruptures_imminentes', 'stock.dormants_60j', 'stock.valeur_dormante_60j', 'stock.lancements_epuises', 'stock.demande_en_attente',
];

/** Tableau de direction, assemblé des faits du moteur. Une source illisible est listée, jamais comptée 0. */
export async function lireDirection(boutique: string, maintenant: Date = new Date()) {
  const [faits, tres, anomalies, prop, mie, decisions, jobs, alertes, reglages] = await Promise.all([
    supplyDb().from('faits').select('cle, montant_minor, quantite, statut, fiabilite, source, source_ref, periode_debut, periode_fin, detail, maj_le')
      .eq('boutique_id', boutique).eq('regle_version', REGLE_VERSION).in('cle', FAITS_DIRECTION),
    supplyDb().from('tresorerie_instantanes').select('au, projection, manquants').eq('boutique_id', boutique).order('au', { ascending: false }).limit(1),
    supplyDb().from('anomalies').select('gravite, type, objet, montant_minor').eq('boutique_id', boutique).eq('etat', 'ouverte').limit(200),
    supplyDb().from('propositions_achat').select('id, statut, calcule_le, budget_minor, depense_minor, parametres').eq('boutique_id', boutique)
      .order('id', { ascending: false }).limit(1),
    growthDb().from('v_opportunites_appro_v1').select('opportunite_id, version_contrat, type, sujet, product_id, demande_niveau, confiance, marge_unitaire_estimee_eur')
      .eq('boutique_id', boutique).limit(200),
    supplyDb().from('decisions_opportunites').select('opportunite_id, decision').eq('boutique_id', boutique),
    growthDb().from('jobs').select('code, engine, enabled, last_run_at, last_status, last_message').eq('boutique_id', boutique),
    // Alertes ouvertes de l'orchestrateur (orc.sante_infra : RLS, sauvegarde, taille de base, tâches en échec ou en retard).
    growthDb().from('alerts').select('severity, source, message, opened_at').eq('boutique_id', boutique).is('resolved_at', null)
      .order('opened_at', { ascending: false }).limit(50),
    // Objectifs de CA réglés par le titulaire ; illisibles : les paliers par défaut, dits tels.
    supplyDb().from('parametres').select('valeur').eq('boutique_id', boutique).eq('cle', 'direction.paliers_eur').maybeSingle(),
  ]);
  if (faits.error) throw new ErreurLecture('faits : ' + faits.error.message);
  const decision = new Map((decisions.data || []).map((d: any) => [d.opportunite_id, d.decision]));
  const paliersRegles = reglages.error ? null : validerParametre('direction.paliers_eur', (reglages.data as any)?.valeur, jourDe(maintenant));
  const direction = construireDirection({
    maintenant, auj: jourDe(maintenant),
    faits: (faits.data || []) as any[],
    tresorerie: tres.error ? null : (tres.data?.[0] as any) ?? null,
    anomalies: anomalies.error ? [] : (anomalies.data || []) as any[],
    proposition: prop.error ? null : (prop.data?.[0] as any) ?? null,
    opportunitesMie: mie.error ? null : (mie.data || []).filter((o: any) => o.version_contrat === 1)
      .map((o: any) => ({ ...o, confiance: o.confiance === null ? null : Number(o.confiance), decision: decision.get(o.opportunite_id) ?? null })),
    moteurs: jobs.error ? [] : (jobs.data || []) as any[],
    alertes: alertes.error ? [] : (alertes.data || []) as any[],
    paliers: paliersRegles?.ok ? (paliersRegles.valeur as number[]) : null,
  });
  const illisibles = [tres.error && 'trésorerie', anomalies.error && 'anomalies', prop.error && 'propositions', decisions.error && 'décisions', jobs.error && 'tâches',
    alertes.error && 'alertes'].filter(Boolean) as string[];
  return { ...direction, sources_illisibles: illisibles };
}

/* ─── Question de direction (S13) ─────────────────────────────── */

/** Tous les faits de la règle courante, au format cité. */
export async function faitsCites(boutique: string): Promise<FaitCite[]> {
  const { data, error } = await supplyDb().from('faits').select('id, cle, montant_minor, quantite, statut, source, maj_le')
    .eq('boutique_id', boutique).eq('regle_version', REGLE_VERSION);
  if (error) throw new ErreurLecture(error.message);
  return (data || []).map(faitCite);
}

/** Réponse calculée à partir des faits, citée et datée (rien n'est écrit ; le texte de la question n'est pas gardé). */
export async function repondreQuestion(boutique: string, question: unknown, maintenant: Date = new Date()) {
  const q = String(question || '').slice(0, 500);
  if (q.trim().length < 3) throw new ErreurEntree('question vide');
  const intention = reconnaitre(q);
  // Un fait de plus de 36 heures est signalé « périmé » et n'entre pas dans la réponse.
  return { intention, reponse: repondre(intention, await faitsCites(boutique), maintenant) };
}

/* ─── Achats (S03) ────────────────────────────────────────────── */

/** Dernières propositions enregistrées, avec leurs lignes. */
/** Nombre de propositions lues : entier de 1 à LIMITE_PROPOSITIONS_MAX (le MCP le reçoit du client). */
export const LIMITE_PROPOSITIONS_MAX = 100;

export async function lirePropositions(boutique: string, limite: number = 20) {
  if (!Number.isInteger(limite) || limite < 1 || limite > LIMITE_PROPOSITIONS_MAX) {
    throw new ErreurEntree(`limite invalide (entier de 1 à ${LIMITE_PROPOSITIONS_MAX})`);
  }
  const { data: props, error } = await supplyDb().from('propositions_achat').select('*').eq('boutique_id', boutique).order('id', { ascending: false }).limit(limite);
  if (error) throw new ErreurLecture(error.message);
  const ids = (props || []).map((p: any) => p.id);
  const { data: lignes, error: e2 } = ids.length
    ? await supplyDb().from('proposition_lignes').select('*').in('proposition_id', ids)
    : { data: [], error: null };
  if (e2) throw new ErreurLecture(e2.message);
  return (props || []).map((p: any) => ({ ...p, lignes: (lignes || []).filter((l: any) => l.proposition_id === p.id) }));
}

export type EntreeAchat = {
  /** Budget en euros ; absent : le fait « achats.budget » de S07, sinon inconnu (jamais inventé). */
  budget_eur?: unknown;
  repartition?: unknown;
  minimum_tournee_eur?: unknown;
  /** Un seul fournisseur (magasin) : coûts et conditionnements de ce fournisseur, produits qu'il ne fournit pas écartés. */
  fournisseur_id?: unknown;
};

/**
 * PROPOSITION d'achat sous le budget, calculée sans être enregistrée : aucune
 * commande, aucune écriture. La route POST /api/supply/achats l'enregistre
 * ensuite pour la décision du titulaire.
 */
export async function simulerAchat(boutique: string, c: EntreeAchat | null | undefined, maintenant: Date = new Date()) {
  const params = await lireParametres(boutique);
  // Budget : saisi pour cette proposition, sinon le fait « achats.budget » de S07 ; jamais inventé.
  let budget: number | null = null;
  let origine = 'saisi';
  if (c?.budget_eur != null) {
    const b = Number(c.budget_eur);
    if (!Number.isFinite(b) || b < 0 || b > 50_000) throw new ErreurEntree('budget invalide');
    budget = b;
  } else {
    // Version de règle courante (une ligne par version) ; erreur de lecture rendue, pas confondue avec « inconnu » (contre-revue Growth du 7/12).
    const { data, error: eb } = await supplyDb().from('faits').select('montant_minor, statut, maj_le')
      .eq('boutique_id', boutique).eq('cle', 'achats.budget').eq('regle_version', REGLE_VERSION).maybeSingle();
    if (eb) throw new ErreurLecture(eb.message);
    // Un budget calculé il y a plus de 36 heures n'est pas repris : budget inconnu, la proposition le dit.
    budget = data && data.statut !== 'manquant' && data.montant_minor !== null && !estPerime(data, maintenant) ? Number(data.montant_minor) / 100 : null;
    origine = data && estPerime(data, maintenant) ? 'S07 (périmé)' : 'S07';
  }
  const repartition = validerRepartition((c?.repartition ?? params['achats.repartition'] ?? REPARTITION_DEFAUT) as any);
  const minimum = Number(c?.minimum_tournee_eur ?? params['achats.minimum_tournee_eur'] ?? 575);
  // Même borne que le réglage (parametres.ts) ; avant le 7/12, une valeur négative passait.
  if (!Number.isFinite(minimum) || minimum < 0 || minimum > 20_000) throw new ErreurEntree('minimum de tournée invalide (0 à 20 000 €)');
  const fournisseur = c?.fournisseur_id == null || c.fournisseur_id === '' ? null : String(c.fournisseur_id);

  const r = reglagesPie(await lireReglages(boutique));
  const d = await chargerDonneesPie(boutique, maintenant);
  const res = analyser(d, r, { budget: null, fournisseur });
  const produits = fournisseur ? res.produits.filter(a => a.fournisseur_id === fournisseur) : res.produits;
  const joursVente = joursDeVente90(mouvementsParProduit(d), res.aujourdhui);
  // Lancements vite épuisés (S01) : des opportunités, pas des tests (mission du 7/12, § 5). Fait absent ou périmé : aucun.
  const { data: fl, error: efl } = await supplyDb().from('faits').select('detail, statut, maj_le')
    .eq('boutique_id', boutique).eq('cle', 'stock.lancements_epuises').eq('regle_version', REGLE_VERSION).maybeSingle();
  if (efl) throw new ErreurLecture(efl.message);
  const lancements = fl && fl.statut !== 'manquant' && !estPerime(fl, maintenant) ? lancementsDuFait(fl.detail) : new Map();
  const candidats = candidatsSupply(produits, res.aujourdhui, joursVente, lancements);
  const prop = proposer(candidats, budget, repartition, minimum);
  const opportunites = candidats.filter(x => x.opportunite === 'lancement_epuise').map(x => x.id);
  const saisonDe = new Map(candidats.filter(x => x.saison).map(x => [x.id, x.saison as string]));
  // Lancements de saison déjà passée : écartés du réassort forcé, gardés en note pour le titulaire.
  const saisonsPassees = Array.from(lancements.values()).filter(l => l.saison?.passee).map(l => ({ product_id: l.product_id, saison: l.saison!.nom }));
  const noms: Record<string, string> = {};
  for (const a of res.produits) noms[a.id] = a.nom;
  return { prop, origine, repartition, minimum, fournisseur, opportunites, saisonDe, saisonsPassees, noms };
}

/** Lignes choisies d'une simulation, avec le nom du produit, l'opportunité et la saison. */
export function choixLisibles(s: Awaited<ReturnType<typeof simulerAchat>>) {
  const lancement = new Set(s.opportunites);
  return s.prop.choix.map(x => ({ ...x, nom: s.noms[x.id] || x.id, ...(lancement.has(x.id) ? { opportunite: 'lancement_epuise' as const } : {}),
    ...(s.saisonDe.has(x.id) ? { saison: s.saisonDe.get(x.id) } : {}) }));
}

/* ─── Rentabilité (S06) ───────────────────────────────────────── */

const AXES = new Set<AxeEconomie>(['produit', 'categorie', 'fournisseur', 'canal', 'mois']);
const JOUR = /^\d{4}-\d{2}-\d{2}$/;

export type FiltreRentabilite = { axe?: string | null; du?: string | null; au?: string | null; canal?: string | null };

/** Contribution avant acquisition (C06 v1) par axe, lue dans supply.economie_lignes ; une commande sans contribution est comptée à part. */
export async function lireRentabilite(boutique: string, f: FiltreRentabilite = {}) {
  const axe = (f.axe || 'produit') as AxeEconomie;
  if (!AXES.has(axe)) throw new ErreurEntree('axe invalide');
  const du = f.du ?? null, au = f.au ?? null;
  if ((du && !JOUR.test(du)) || (au && !JOUR.test(au))) throw new ErreurEntree('période invalide');
  const canal = f.canal ?? null;
  if (canal && !['web', 'market', 'unknown'].includes(canal)) throw new ErreurEntree('canal invalide');
  let lignes: LigneEconomie[];
  try {
    lignes = await toutLire((de, a) => {
      let q = supplyDb().from('economie_lignes').select('order_id, ligne, product_id, jour, canal, recette_minor, contribution_minor, etat, postes_manquants, categorie_id, fournisseur_id')
        .eq('boutique_id', boutique);
      if (du) q = q.gte('jour', du);
      if (au) q = q.lte('jour', au);
      if (canal) q = q.eq('canal', canal);
      return q.order('jour').order('order_id').order('ligne').range(de, a);
    }, 'économie') as LigneEconomie[];
  } catch (e: any) {
    if (/PGRST205|does not exist|Could not find the table/i.test(String(e?.message))) return { disponible: false as const, note: 'Migration 303 non appliquée' };
    throw new ErreurLecture(String(e?.message || e));
  }
  lignes = lignes.map(l => ({ ...l, recette_minor: Number(l.recette_minor), contribution_minor: l.contribution_minor === null ? null : Number(l.contribution_minor), jour: String(l.jour).slice(0, 10) }));
  const agregats = agregerLignes(lignes, axe).slice(0, 300);
  // Libellés lisibles pour les axes produit et catégorie (aucune donnée client).
  const libelles: Record<string, string> = {};
  if (axe === 'produit' || axe === 'categorie') {
    const ids = agregats.map(a => a.cle).filter(k => k !== 'non_renseigne');
    const table = axe === 'produit' ? 'products' : 'categories';
    for (let i = 0; i < ids.length; i += 150) {
      const r = await supabaseAdmin.from(table).select('id, name_fr').in('id', ids.slice(i, i + 150));
      for (const x of (r.data || []) as any[]) libelles[x.id] = x.name_fr;
    }
  }
  return {
    disponible: true as const, axe, du, au, canal,
    resume: resumeEconomie(lignes),
    agregats: agregats.map(a => ({ ...a, libelle: libelles[a.cle] || null })),
    note: 'Contribution avant acquisition (C06 v1). Valeurs « estimées » : coût catalogue courant et forfaits saisis.',
  };
}

/* ─── Transport (S05) ─────────────────────────────────────────── */

const nombre = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** Transport réel contre modèle : tournées (bons d'achat), scénarios, étiquettes de la banque en TOTAUX MENSUELS seulement. */
export async function lireTransport(boutique: string, auj: string = new Date().toISOString().slice(0, 10)) {
  const depuis = ajouterJours(auj, -365);
  try {
    const [bons, banque, payees, reglages] = await Promise.all([
      toutLire((de, a) => supabaseAdmin.from('purchase_orders').select('number, status, supplier_id, supplier_name, subtotal, shipping, currency, payment_date, created_at').order('created_at').range(de, a), 'bons d’achat'),
      lireBanque(boutique),
      toutLire((de, a) => growthDb().from('v_paid_orders').select('id, jour, canal').eq('boutique_id', boutique).gte('jour', depuis).order('id').range(de, a), 'commandes payées'),
      lireParametres(boutique),
    ]);
    // Paramètres de tournée réglés par le titulaire (« transport.parametres ») et type des voyages réels (« transport.voyages »).
    const params = paramsTournee(reglages['transport.parametres']);
    const voyages: Record<string, any> = reglages['transport.voyages'] && typeof reglages['transport.voyages'] === 'object' ? reglages['transport.voyages'] : {};
    const details = new Map<string, any>();
    const ids = payees.filter((o: any) => o.canal !== 'caisse').map((o: any) => String(o.id));
    for (let i = 0; i < ids.length; i += 150) {
      const r = await supabaseAdmin.from('orders').select('id, delivery_mode, transport_cost_real').in('id', ids.slice(i, i + 150));
      if (r.error) throw new Error('commandes : ' + r.error.message);
      for (const o of r.data || []) details.set(String(o.id), o);
    }
    const lus = bons.map(bonAchatLu);
    const tournees = tourneesReelles(lus);
    const horsTournee = bonsHorsTournee(lus);
    const derniereAvecPort = tournees.find(t => t.tauxPort !== null) || null;
    const etiquettes: Record<string, number> = {};
    for (const l of banque) if (l.famille === 'etiquette_transport') etiquettes[l.jour.slice(0, 7)] = (etiquettes[l.jour.slice(0, 7)] || 0) - l.montantMinor;
    const sortant = etiquettesContreCommandes(etiquettes, payees.filter((o: any) => o.canal !== 'caisse').map((o: any) => {
      const d = details.get(String(o.id)) || {};
      const t = nombre(d.transport_cost_real);
      return { jour: String(o.jour).slice(0, 10), expediee: d.delivery_mode !== 'pickup', transportMinor: t === null ? null : versMinor(t) };
    }), banque.length > 0);
    const recentes = tournees.slice(0, 24);
    const rattache = rattacherVoyages(recentes, Object.keys(voyages));
    const voyageLu = (date: string) => {
      const v = validerVoyage(voyages[date]);
      return v.ok ? { ...v.voyage, date, note: voyages[date]?.note ?? null, cout_trajet: partManquante(v.voyage) ? 'manquant' : 'calculable' } : null;
    };
    return {
      entrant: {
        tournees: recentes.map((t, i) => {
          // Voyage saisi par le titulaire, rattaché par date de saisie ou d'achat ; sinon « non classé » (jamais supposé).
          const r = rattache.parTournee[i];
          const v = r ? voyageLu(r.date) : null;
          return { ...t, modele: ecartModele(t, params), voyage: v ? { ...v, rattachement: r!.rattachement } : null };
        }),
        voyages_non_classes: rattache.parTournee.filter(r => !r || !voyageLu(r.date)).length,
        // Voyages saisis sans tournée : prévus (date future) ou bons pas encore saisis. Jamais perdus.
        voyages_en_attente: rattache.enAttente.map(date => ({ date, prevu: date > auj, voyage: voyageLu(date) })),
        // Bons reçus hors des tournées en Suède (fournisseur jamais payé en couronnes) : listés, jamais comptés comme tournée.
        bons_hors_tournee: horsTournee.map(b => ({ numero: b.numero, magasin: b.fournisseur, achete_le: b.payeLe ?? b.creeLe, devise: b.devise ?? null })),
        rattachement: { avant_premier_achat_jours: AVANT_ACHAT_JOURS, futur_max_jours: VOYAGE_FUTUR_MAX_JOURS, passe_sans_bon_jours: VOYAGE_PASSE_SANS_BON_JOURS },
        note: 'Tournées en Suède : bons en couronnes, ou chez un fournisseur déjà payé en couronnes ; les autres bons sont listés à part. Port saisi sur les bons d’achat (aucune facture de transporteur dans Odoo). Montants en euros. Type de voyage : « transport.voyages », par date de départ (rattachée aux dates d’achat de la tournée ; un voyage prévu attend ses bons).',
      },
      scenarios: {
        params,
        taux_port_reel: derniereAvecPort?.tauxPort ?? null,
        tournee_reference: derniereAvecPort ? { du: derniereAvecPort.du, marchandises_eur: derniereAvecPort.marchandisesEur, port_eur: derniereAvecPort.portEur } : null,
        lignes: scenariosTournee([300, 575, 750, 1000, 1500, 2500, 5000], params, derniereAvecPort?.tauxPort ?? null),
        note: `Rémunération ${params.remunerationSek} kr par déplacement, kilométrage à part (voyage professionnel, envoi par colis). Palette : aucun devis, donc manquante.`,
      },
      sortant: { mois: sortant.slice(0, 12), banque_importee: banque.length > 0 },
    };
  } catch (e: any) {
    throw new ErreurLecture(String(e?.message || e));
  }
}
