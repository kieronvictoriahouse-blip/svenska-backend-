import { estPerime } from './questions';

/* ═══════════════════════════════════════════════════════════════
   TABLEAU DE BORD DE DIRECTION (mission du titulaire du 7/12, § 9)

   Une lecture du matin, sur téléphone. Aucun calcul nouveau qui
   engagerait quoi que ce soit : on assemble les faits datés du moteur
   (supply.faits), la dernière trésorerie, les anomalies, la dernière
   proposition d'achat, les opportunités MIE et l'état des tâches.
   Chaque chiffre garde son statut (réel, estimé, manquant) et sa source ;
   un manquant n'est jamais 0, un fait de plus de 36 h est « périmé ».
   Les seules estimations ajoutées ici sont dites telles :
   · projection du CA du mois : rythme des jours écoulés, linéaire ;
   · bénéfice : contribution du mois − charges fixes connues.
   Paliers de CA mensuel 3 500 / 5 000 / 10 000 / 25 000 € (objectif du
   titulaire ; lecture « CA » retenue comme hypothèse provisoire).
   ═══════════════════════════════════════════════════════════════ */

export const PALIERS_EUR = [3500, 5000, 10000, 25000] as const;

export type FaitLu = {
  cle: string; montant_minor: number | null; quantite: number | null; statut: 'reel' | 'estime' | 'manquant'; fiabilite: string;
  source: string; source_ref?: string | null; periode_debut?: string | null; periode_fin?: string | null; detail?: any; maj_le: string;
};
export type Chiffre = {
  minor: number | null; statut: 'reel' | 'estime' | 'manquant'; fiabilite: string; source: string; au: string | null;
  perime?: boolean; partielMinor?: number | null; note?: string;
};
export type EntreeDirection = {
  maintenant: Date; auj: string;
  faits: FaitLu[];
  tresorerie: { au: string; projection: any[] | null; manquants?: string[] | null } | null;
  anomalies: Array<{ gravite: string; type: string; objet: string; montant_minor: number | null }>;
  proposition: { id: number; statut: string; calcule_le: string; budget_minor: number | null; depense_minor: number; parametres: any } | null;
  /** null : vue MIE absente (lot non appliqué). */
  opportunitesMie: Array<{ opportunite_id: string; type: string; sujet: string | null; product_id: string | null; demande_niveau: string | null;
    confiance: number | null; marge_unitaire_estimee_eur: number | null; decision: string | null }> | null;
  moteurs: Array<{ code: string; engine: string; enabled: boolean; last_run_at: string | null; last_status: string | null; last_message: string | null }>;
  /** Alertes ouvertes de l'orchestrateur (growth.alerts, resolved_at nul : santé de l'infra, tâches en échec ou en retard). */
  alertes?: Array<{ severity: string; source: string; message: string; opened_at: string }>;
  /** Objectifs de CA mensuel réglés par le titulaire (« direction.paliers_eur ») ; absents : PALIERS_EUR. */
  paliers?: number[] | null;
};
export type Action = { priorite: 'haute' | 'moyenne' | 'info'; texte: string; ou: string };

const manque = (source: string, note?: string): Chiffre => ({ minor: null, statut: 'manquant', fiabilite: 'M', source, au: null, ...(note ? { note } : {}) });
const jourFin = (f: FaitLu) => (f.periode_fin ? String(f.periode_fin).slice(0, 10) : String(f.maj_le).slice(0, 10));

function chiffre(f: FaitLu | undefined, maintenant: Date, quand = 'fait absent (tâche pas encore passée)'): Chiffre {
  if (!f) return manque(quand);
  const perime = estPerime(f, maintenant);
  if (f.statut === 'manquant') {
    const partiel = f.detail && Number.isFinite(Number(f.detail.partiel_minor)) ? Number(f.detail.partiel_minor) : null;
    return { minor: null, statut: 'manquant', fiabilite: 'M', source: f.source, au: jourFin(f), perime, partielMinor: partiel };
  }
  return { minor: f.montant_minor === null ? null : Number(f.montant_minor), statut: f.statut, fiabilite: f.fiabilite, source: f.source, au: jourFin(f), perime };
}

/** Somme prudente : manquante dès qu'un terme manque (le partiel est gardé), estimée dès qu'un terme l'est. */
export function sommer(termes: Array<{ c: Chiffre; signe: 1 | -1 }>, source: string): Chiffre {
  let total = 0, manquant = false, estime = false;
  for (const { c, signe } of termes) {
    if (c.statut === 'manquant' || c.minor === null) { manquant = true; continue; }
    if (c.statut === 'estime' || c.perime) estime = true;
    total += signe * c.minor;
  }
  if (manquant) return { minor: null, statut: 'manquant', fiabilite: 'M', source, au: null, partielMinor: total };
  return { minor: total, statut: estime ? 'estime' : 'reel', fiabilite: estime ? 'C' : 'B', source, au: null };
}

const NIVEAU: Record<string, number> = { haute: 3, forte: 3, moyenne: 2, basse: 1, faible: 1 };
const FAMILLES_FIXES = ['publicite', 'deplacements', 'fournitures', 'impots', 'autres'];

export function construireDirection(e: EntreeDirection) {
  const parCle = new Map(e.faits.map(f => [f.cle, f]));
  const f = (cle: string) => parCle.get(cle);
  const c = (cle: string) => chiffre(f(cle), e.maintenant);
  const q = (cle: string): number | null => {
    const x = f(cle);
    return !x || x.statut === 'manquant' || x.quantite === null || estPerime(x, e.maintenant) ? null : Number(x.quantite);
  };

  // ─── Ventes et projection du mois (estimation linéaire, dite telle)
  const caMois = c('ventes.ca.mois');
  const finCa = f('ventes.ca.mois')?.periode_fin ? String(f('ventes.ca.mois')!.periode_fin).slice(0, 10) : e.auj;
  const ecoules = Number(finCa.slice(8, 10)) - 1;
  const [an, mo] = finCa.split('-').map(Number);
  const joursMois = new Date(Date.UTC(an, mo, 0)).getUTCDate();
  const projection: Chiffre = caMois.minor === null ? manque('CA du mois manquant')
    : ecoules < 3 ? manque('moins de 3 jours écoulés dans le mois', 'projection trop tôt pour être lue')
      : { minor: Math.round((caMois.minor / ecoules) * joursMois), statut: 'estime', fiabilite: 'C', au: finCa,
          source: `rythme des ${ecoules} jours écoulés × ${joursMois} jours`, note: 'linéaire, sans saison' };

  // ─── Bénéfice : contribution du mois − charges fixes connues
  const contribution = c('resultat.contribution.mois');
  const odoo = f('charges.odoo.mois');
  const odooFamilles: Record<string, number> | null = odoo && odoo.statut !== 'manquant' && odoo.detail?.par_famille_minor ? odoo.detail.par_famille_minor : null;
  const fixes: Array<{ libelle: string; c: Chiffre }> = [
    { libelle: 'Abonnements (contrats)', c: c('charges.abonnements.mois') },
    { libelle: 'IA (journal)', c: c('charges.ia.mois') },
  ];
  if (odooFamilles) {
    const m = FAMILLES_FIXES.reduce((s, k) => s + (Number(odooFamilles[k]) || 0), 0);
    fixes.push({ libelle: 'Autres charges Odoo (publicité, déplacements, fournitures, impôts, divers)', c: { ...chiffre(odoo, e.maintenant), minor: m } });
  }
  const chargesFixes = sommer(fixes.map(x => ({ c: x.c, signe: 1 as const })), 'charges fixes connues');
  const beneficeBrut = sommer([{ c: contribution, signe: 1 }, { c: chargesFixes, signe: -1 }], 'contribution − charges fixes');
  const benefice: Chiffre = beneficeBrut.statut === 'manquant' ? beneficeBrut
    : { ...beneficeBrut, statut: 'estime', fiabilite: 'C', note: odooFamilles ? undefined : 'charges Odoo non remontées : publicité et autres charges absentes' };
  const caM = caMois.minor;
  const tauxMarge = contribution.minor !== null && caM ? contribution.minor / caM : null;

  // ─── Trésorerie
  const j30 = (e.tresorerie?.projection || []).find((p: any) => p && p.horizon === 30) || null;
  const dettes = f('achats.dettes_fournisseurs');

  // ─── Dépenses du mois : chaque ligne avec sa source ; le total Odoo quand il existe, sinon la somme connue
  const depenses = [
    { libelle: 'Achats de marchandises (back-office)', c: c('charges.achats_marchandises.mois') },
    { libelle: 'Frais Stripe', c: c('charges.frais_stripe.mois') },
    { libelle: 'Transport sortant (étiquettes)', c: c('charges.transport_sortant.mois') },
    ...fixes,
  ];
  const transport = f('charges.transport_sortant.mois');
  if (transport?.statut === 'manquant' && transport.detail) {
    depenses[2].c = { ...depenses[2].c, partielMinor: Number(transport.detail.partiel_minor) || 0,
      note: `${transport.detail.sans_cout} expédition(s) sur ${transport.detail.expeditions} sans coût réel` };
  }
  const totalDepenses = odoo && odoo.statut !== 'manquant'
    ? { ...chiffre(odoo, e.maintenant), source: 'Odoo (toutes charges du mois)' }
    : sommer(depenses.map(x => ({ c: x.c, signe: 1 as const })), 'somme des dépenses connues');

  // ─── Stock, achats, opportunités
  const rupturesFait = f('stock.ruptures_imminentes');
  const lancementsFait = f('stock.lancements_epuises');
  const lancementsTous: any[] = lancementsFait && !estPerime(lancementsFait, e.maintenant) && Array.isArray(lancementsFait.detail?.produits) ? lancementsFait.detail.produits : [];
  // Un lancement dont la saison est passée (Noël en janvier) n'est plus une opportunité de réassort.
  const lancements = lancementsTous.filter(l => !l?.saison?.passee);
  // § 10.4 : clients inscrits à « prévenez-moi » sur des produits sans stock (comptes, aucune adresse). Absent ou périmé → null.
  const nbAttente = q('stock.demande_en_attente');
  const attenteDetail: any = nbAttente === null ? null : f('stock.demande_en_attente')?.detail || {};
  const mie = e.opportunitesMie === null ? null : e.opportunitesMie
    .filter(o => !o.decision || o.decision === 'a_etudier')
    .sort((a, b) => (NIVEAU[b.demande_niveau || ''] || 0) - (NIVEAU[a.demande_niveau || ''] || 0) || (Number(b.confiance) || 0) - (Number(a.confiance) || 0));
  const budget = c('achats.budget');
  const prop = e.proposition;
  const joursProp = prop ? Math.floor((e.maintenant.getTime() - Date.parse(prop.calcule_le)) / 86_400_000) : null;

  // ─── Moteurs (tâches de l'orchestrateur)
  const actifs = e.moteurs.filter(m => m.enabled);
  const enErreur = actifs.filter(m => m.last_status === 'erreur');
  const moteurs = {
    actifs: actifs.length, ok: actifs.filter(m => m.last_status === 'ok').length, partiels: actifs.filter(m => m.last_status === 'partiel').length,
    erreurs: enErreur.length, jamais: actifs.filter(m => !m.last_run_at).length,
    dernierPassage: actifs.map(m => m.last_run_at).filter(Boolean).sort().pop() || null,
    enErreur: enErreur.slice(0, 10).map(m => ({ code: m.code, moteur: m.engine, le: m.last_run_at, message: (m.last_message || '').slice(0, 160) })),
    parMoteur: Object.entries(actifs.reduce<Record<string, { ok: number; total: number }>>((acc, m) => {
      const x = acc[m.engine] || { ok: 0, total: 0 };
      x.total++; if (m.last_status === 'ok') x.ok++;
      acc[m.engine] = x; return acc;
    }, {})).map(([moteur, v]) => ({ moteur, ...v })).sort((a, b) => a.moteur.localeCompare(b.moteur)),
  };

  // ─── Paliers de CA mensuel
  const precedent = c('ventes.ca.mois_precedent');
  const base = projection.minor !== null ? { c: projection, libelle: 'CA projeté du mois' } : { c: precedent, libelle: 'CA du mois précédent' };
  const cibles: readonly number[] = Array.isArray(e.paliers) && e.paliers.length ? e.paliers : PALIERS_EUR;
  const paliers = cibles.map(p => ({ cible_eur: p, pct: base.c.minor === null ? null : Math.min(100, Math.round((base.c.minor / (p * 100)) * 1000) / 10),
    atteint: base.c.minor !== null && base.c.minor >= p * 100 }));
  const prochain = base.c.minor === null ? null : cibles.find(p => base.c.minor! < p * 100) ?? null;

  // ─── Anomalies et faits périmés
  const hautes = e.anomalies.filter(a => a.gravite === 'haute');
  const perimes = e.faits.filter(x => estPerime(x, e.maintenant)).map(x => x.cle);

  // ─── Alertes ouvertes de l'orchestrateur (infra, tâches) : critiques d'abord
  const RANG: Record<string, number> = { critique: 0, attention: 1, info: 2 };
  const alertes = (e.alertes || []).slice().sort((a, b) => (RANG[a.severity] ?? 3) - (RANG[b.severity] ?? 3) || (a.opened_at < b.opened_at ? 1 : -1));

  // ─── Actions recommandées : règles fixes, chacune dit d'où elle vient
  const actions: Action[] = [];
  const critiques = alertes.filter(a => a.severity === 'critique');
  if (critiques.length) actions.push({ priorite: 'haute', texte: `${critiques.length} alerte(s) critique(s) ouverte(s) : ${critiques.slice(0, 2).map(a => a.message.slice(0, 80)).join(' ; ')}${critiques.length > 2 ? '…' : ''}`, ou: 'Croissance › Vue d’ensemble' });
  const attention = alertes.filter(a => a.severity === 'attention').length;
  if (attention) actions.push({ priorite: 'moyenne', texte: `${attention} alerte(s) à surveiller (infra, tâches)`, ou: 'Croissance › Vue d’ensemble' });
  if (moteurs.erreurs) actions.push({ priorite: 'haute', texte: `${moteurs.erreurs} tâche(s) en erreur au dernier passage`, ou: 'Croissance › Vue d’ensemble' });
  if (hautes.length) actions.push({ priorite: 'haute', texte: `${hautes.length} anomalie(s) haute(s) à traiter (${hautes.slice(0, 2).map(a => a.objet).join(' ; ')}${hautes.length > 2 ? '…' : ''})`, ou: 'Supply › Anomalies' });
  const dispo = c('tresorerie.disponible_prudent');
  if (dispo.statut === 'manquant') actions.push({ priorite: 'haute', texte: `Trésorerie incomplète${e.tresorerie?.manquants?.length ? ' : manque ' + e.tresorerie.manquants.join(', ') : ''}`, ou: 'Supply › Synthèse' });
  if (prop && prop.statut === 'proposee') actions.push({ priorite: 'moyenne', texte: `Proposition d’achat n° ${prop.id} en attente de votre décision`, ou: 'Supply › Achats' });
  const nbRuptures = q('stock.ruptures_imminentes');
  if (nbRuptures && budget.minor && budget.minor > 0 && (joursProp === null || joursProp > 7)) {
    actions.push({ priorite: 'moyenne', texte: `${nbRuptures} produit(s) en rupture ou sous 7 jours : calculer une proposition d’achat`, ou: 'Supply › Achats' });
  }
  if (lancements.length) actions.push({ priorite: 'moyenne', texte: `${lancements.length} lancement(s) épuisé(s) en 14 jours ou moins : réassort à envisager`, ou: 'Supply › Achats' });
  const attenteSansRoute = Number(attenteDetail?.sans_route?.demandes) || 0;
  if (attenteSansRoute > 0) {
    actions.push({ priorite: 'moyenne', texte: `${attenteSansRoute} demande(s) « prévenez-moi » en attente sur ${Number(attenteDetail.sans_route.produits) || 0} produit(s) sans stock ni réassort en route`, ou: 'Supply › Achats' });
  }
  const aLettrer = Number(dettes?.detail?.a_lettrer) || 0;
  if (aLettrer > 0) actions.push({ priorite: 'moyenne', texte: `Lettrer ${aLettrer} pièce(s) d’achat dans Odoo (non soldées depuis plus de 30 jours)`, ou: 'Odoo › Achats' });
  if (transport?.statut === 'manquant' && transport.detail?.sans_cout > 0) actions.push({ priorite: 'info', texte: `${transport.detail.sans_cout} expédition(s) du mois sans coût réel d’étiquette`, ou: 'Commandes' });
  if (perimes.length) actions.push({ priorite: 'moyenne', texte: `${perimes.length} chiffre(s) de plus de 36 h : tâches du moteur à vérifier`, ou: 'Supply › Tâches' });
  // Charges Odoo absentes, ou lues une seule fois (7/12, à la main, hors dépôt) sans envoi quotidien depuis : l'action reste visible.
  const odooAu = typeof odoo?.detail?.au === 'string' ? odoo.detail.au.slice(0, 10) : null;
  const odooAge = odooAu ? Math.round((Date.parse(e.auj) - Date.parse(odooAu)) / 86_400_000) : null;
  if (!odoo || odoo.statut === 'manquant') actions.push({ priorite: 'info', texte: 'Charges Odoo pas encore remontées (accord attendu pour étendre la tâche du connecteur)', ou: 'Demande unique de Growth' });
  else if (odooAge !== null && odooAge > 3) actions.push({ priorite: 'info', texte: `Charges Odoo arrêtées au ${odooAu.split('-').reverse().join('/')} : la tâche quotidienne ne les remonte pas encore (accord attendu)`, ou: 'Demande unique de Growth' });
  const couverture = q('rentabilite.couverture_commandes');
  if (couverture !== null && couverture < 80) actions.push({ priorite: 'info', texte: `Coûts complets connus pour ${couverture.toLocaleString('fr-FR')} % des commandes : contribution partielle`, ou: 'Supply › Rentabilité' });

  return {
    version: 1, au: e.auj, genere_le: e.maintenant.toISOString(),
    actions,
    ventes: { veille: c('ventes.ca.veille'), mois: { ...caMois, commandes: f('ventes.ca.mois')?.detail?.commandes ?? null }, moisPrecedent: precedent, projection },
    benefice: { contribution, chargesFixes, benefice, tauxMarge, couverturePct: couverture,
      inclus: ['contribution des commandes du mois (marchandises, port, frais Stripe, cotisations, emballage)', ...fixes.map(x => x.libelle)],
      exclus: odooFamilles ? ['rémunération du titulaire'] : ['publicité et autres charges (Odoo non remonté)', 'rémunération du titulaire'] },
    tresorerie: {
      disponible: dispo, banque: { ...c('tresorerie.solde_banque'), libelle: f('tresorerie.solde_banque')?.detail?.source ?? null },
      stripe: c('tresorerie.solde_stripe'), dettes: { ...chiffre(dettes, e.maintenant), aLettrer: dettes?.detail?.a_lettrer ?? 0, pieces: dettes?.detail?.pieces ?? 0 },
      provision: c('cotisations.provision'),
      j30: j30 ? { certainMinor: j30.soldeCertainMinor ?? null, probableMinor: j30.soldeProbableMinor ?? null, creuxMinor: j30.creuxMinor ?? null, creuxLe: j30.creuxLe ?? null, au: e.tresorerie?.au ?? null } : null,
    },
    depenses: { lignes: depenses, total: totalDepenses, odooParFamille: odooFamilles },
    stock: {
      ruptures: { nombre: nbRuptures, produits: rupturesFait && !estPerime(rupturesFait, e.maintenant) ? (rupturesFait.detail?.produits || []).slice(0, 10) : [] },
      dormants: q('stock.dormants_60j'), valeurDormante: c('stock.valeur_dormante_60j'),
      attente: { demandes: nbAttente, produits: Array.isArray(attenteDetail?.produits) ? attenteDetail.produits.slice(0, 10)
        .map((x: any) => ({ product_id: x.product_id, nom: x.nom ?? null, demandes: Number(x.demandes) || 0, masque: !!x.masque, en_route: Number(x.en_route) || 0 })) : [],
        horsSuivi: attenteDetail === null ? null : Number(attenteDetail.hors_suivi?.demandes) || 0 },
    },
    achats: { budget, dettes: chiffre(dettes, e.maintenant), derniere: prop ? { id: prop.id, statut: prop.statut, le: prop.calcule_le, jours: joursProp,
      depenseMinor: prop.depense_minor, budgetMinor: prop.budget_minor, lancements: Array.isArray(prop.parametres?.lancements_epuises) ? prop.parametres.lancements_epuises.length : 0 } : null },
    opportunites: {
      nouveaux: mie === null ? null : mie.filter(o => !o.product_id).slice(0, 6),
      mieAbsente: mie === null,
    },
    aDevelopper: {
      lancements: lancements.slice(0, 6).map(l => ({ product_id: l.product_id, nom: l.nom ?? null, quantite: l.quantite, jours: l.joursExposes, parJour: l.plancherJour,
        saison: l.saison?.nom ?? null })),
      saisonPassee: lancementsTous.filter(l => l?.saison?.passee).slice(0, 6).map(l => ({ product_id: l.product_id, nom: l.nom ?? null, saison: l.saison.nom })),
      demande: mie === null ? [] : mie.filter(o => o.product_id).slice(0, 6),
    },
    moteurs: { ...moteurs, alertes: alertes.slice(0, 10).map(a => ({ gravite: a.severity, source: a.source, message: a.message.slice(0, 200), le: a.opened_at })) },
    paliers: { base: { ...base.c, libelle: base.libelle }, paliers, prochain_eur: prochain,
      ecartProchainMinor: prochain === null || base.c.minor === null ? null : prochain * 100 - base.c.minor,
      origine: cibles === PALIERS_EUR ? 'defaut' : 'titulaire',
      note: cibles === PALIERS_EUR ? 'paliers de chiffre d’affaires mensuel (hypothèse provisoire : CA, pas bénéfice)' : 'objectifs de chiffre d’affaires mensuel réglés par le titulaire (CA, pas bénéfice)' },
    perimes,
  };
}

export type Direction = ReturnType<typeof construireDirection>;
