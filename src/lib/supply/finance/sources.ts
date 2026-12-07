import { ecartJours, estime, manquant, reel, type Valeur, versMinor } from '../commun';

/* ═══════════════════════════════════════════════════════════════
   SOURCES DÉJÀ CONNECTÉES (mission du titulaire du 7/12, § 5) :
   « Ne me demande pas de ressaisir manuellement une information déjà
   disponible dans une source connectée. »

   · Odoo, par le retour quotidien du connecteur (odoo_envois) : état de
     paiement des pièces d'achat → dettes fournisseurs, sans saisie ;
   · Odoo, par les agrégats que la même tâche peut remonter (314, sur
     accord du titulaire) : solde du journal Banque, charges mensuelles
     par compte 6xx, reste dû des pièces d'achat. Des SOMMES seulement :
     aucune ligne bancaire, aucun libellé de banque, aucun IBAN ;
   · contrats connus : Vercel Pro 20 $/mois, Supabase gratuit (décision du
     titulaire du 6/12, relayée par Growth) : « réel (contrat) ».
   Une saisie du titulaire ne sert plus qu'en secours, quand la source
   connectée est absente.
   ═══════════════════════════════════════════════════════════════ */

const PAYE = new Set(['paid', 'in_payment', 'reversed']);

export type PieceAchatOdoo = { numero: string | null; date_piece: string | null; montant: number | null; odoo_etat: string | null; odoo_paiement: string | null; odoo_vu_le: string | null };
export type FactureFournisseurOdoo = { numero: string | null; odoo_numero: string | null; type_piece: string | null; date_facture?: string | null; montant_eur: number | null; montant: number | null; etat: string | null; paiement: string | null };

/** Au-delà, une pièce « non payée » est plus probablement payée (ticket réglé en caisse) mais pas encore lettrée. */
export const JOURS_PIECE_ANCIENNE = 30;

/**
 * Dettes fournisseurs selon Odoo : pièces d'achat validées non soldées (non lettrées)
 * et factures fournisseurs reçues dans Odoo non payées. Reste dû connu (agrégat 314) → réel ;
 * « non payée » récente → montant total, réel ; « partiellement payée » sans reste connu, ou
 * « non payée » depuis plus de 30 jours (sans doute payée, non lettrée) → montant total, borne
 * haute ESTIMÉE (sens prudent). Aucune pièce jamais vue par Odoo → manquant.
 */
export function dettesFournisseurs(pieces: PieceAchatOdoo[], factures: FactureFournisseurOdoo[], restes: Map<string, number>, auj: string): { valeur: Valeur; detail: Record<string, unknown> } {
  const vues = pieces.filter(p => p.odoo_vu_le);
  if (!vues.length && !factures.length) return { valeur: manquant('Odoo : aucun retour du connecteur'), detail: {} };
  let minor = 0, estimees = 0, anciennes = 0;
  const lignes: Array<{ numero: string | null; date: string | null; minor: number; statut: 'reel' | 'estime'; paiement: string | null; a_lettrer?: true }> = [];
  const ajouter = (numero: string | null, date: string | null, total: number, paiement: string | null) => {
    const reste = numero ? restes.get(numero) : undefined;
    const ancienne = !!date && /^\d{4}-\d{2}-\d{2}/.test(date) && ecartJours(date.slice(0, 10), auj) > JOURS_PIECE_ANCIENNE;
    let m: number, statut: 'reel' | 'estime';
    if (reste !== undefined) { m = reste; statut = 'reel'; }
    else if (paiement === 'partial' || ancienne) { m = versMinor(total); statut = 'estime'; estimees++; }
    else { m = versMinor(total); statut = 'reel'; }
    if (m <= 0) return;
    minor += m;
    if (ancienne && reste === undefined) anciennes++;
    lignes.push({ numero, date: date ? date.slice(0, 10) : null, minor: m, statut, paiement, ...(ancienne && reste === undefined ? { a_lettrer: true as const } : {}) });
  };
  for (const p of vues) {
    if (p.odoo_etat !== 'posted' || PAYE.has(String(p.odoo_paiement)) || p.montant === null) continue;
    ajouter(p.numero, p.date_piece, Number(p.montant), p.odoo_paiement);
  }
  for (const f of factures) {
    if (f.type_piece === 'avoir' || f.etat !== 'posted' || PAYE.has(String(f.paiement))) continue;
    const total = f.montant_eur ?? f.montant;
    if (total === null || total === undefined) continue;
    ajouter(f.odoo_numero || f.numero, f.date_facture ?? null, Number(total), f.paiement);
  }
  const derniere = vues.map(p => String(p.odoo_vu_le)).sort().pop() || null;
  const age = derniere ? ecartJours(derniere.slice(0, 10), auj) : null;
  const source = 'Odoo (pièces non soldées)';
  // Retour Odoo de plus de 3 jours : la tâche quotidienne ne passe plus, la valeur vieillit.
  const valeur: Valeur = estimees || (age !== null && age > 3) ? estime(minor, source, age !== null && age > 3 ? 'D' : 'C') : reel(minor, source, 'B');
  return { valeur, detail: { pieces: lignes.length, bornes_hautes: estimees, a_lettrer: anciennes, dernier_retour_odoo: derniere, lignes: lignes.slice(0, 30),
    note: 'non soldé dans Odoo : à payer, ou payé mais pas encore lettré (pièces de plus de 30 jours : à lettrer dans Odoo)' } };
}

export type AgregatOdoo = { cle: string; montant_minor: number; au: string; libelle: string | null; recu_le: string };

/** Solde bancaire le plus récent parmi les sources connues ; chacune garde sa date. */
export function soldeBanqueLePlusRecent(sources: Array<{ libelle: string; minor: number; au: string } | null>): { libelle: string; minor: number; au: string } | null {
  return sources.filter((s): s is { libelle: string; minor: number; au: string } => !!s && Number.isFinite(s.minor) && /^\d{4}-\d{2}-\d{2}$/.test(s.au))
    .sort((a, b) => (a.au < b.au ? 1 : a.au > b.au ? -1 : 0))[0] ?? null;
}

/**
 * Familles de charges par compte du plan comptable (Odoo), pour la lecture du tableau de bord.
 * Variables (dans la contribution des commandes) : achats, emballages, transport, banque_paiement,
 * cotisations, remuneration. Fixes (déduites après la contribution) : les autres familles.
 * Les fournitures se testent AVANT les achats : 6064 tombait sinon dans « achats » (§ 3, 7/12).
 */
export function familleCompte(compte: string): string {
  // 6026 : emballages par définition du plan comptable. 6068 « autres matières et fournitures »
  // reste en achats : en décembre 2026, il porte un réassort de marchandises (contre-audit Growth
  // du 7/12, N3). Il ne compte en emballages que si le titulaire le confirme
  // (economie.comptes_emballages, voir postesComptables).
  if (/^6026/.test(compte)) return 'emballages';
  if (/^6061|^6063|^6064/.test(compte)) return 'fournitures';
  if (/^60[1-8]/.test(compte)) return 'achats';
  if (/^624/.test(compte)) return 'transport';
  if (/^651|^6156|^613/.test(compte)) return 'abonnements';
  if (/^623/.test(compte)) return 'publicite';
  if (/^625/.test(compte)) return 'deplacements';
  if (/^627/.test(compte)) return 'banque_paiement';
  if (/^64[5-6]/.test(compte)) return 'cotisations';
  if (/^641|^621/.test(compte)) return 'remuneration';
  if (/^635|^63/.test(compte)) return 'impots';
  return 'autres';
}

/**
 * Charges d'un mois : seulement celles du DERNIER envoi qui a couvert ce mois (revue Growth du 7/12, M1).
 * Les lignes « charges:AAAA-MM:compte » ne sont jamais effacées : une écriture reclassée dans Odoo
 * (606100 → 613200) ferait sinon compter deux fois la même charge, l'ancien compte n'étant plus
 * renvoyé une fois à zéro. Toutes les lignes d'un envoi partagent le même recu_le. Les autres clés
 * (banque, restes dus) passent telles quelles.
 */
export function agregatsCourants(agregats: AgregatOdoo[]): AgregatOdoo[] {
  const t = (a: AgregatOdoo) => Date.parse(a.recu_le) || 0;
  const dernier = new Map<string, number>();
  for (const a of agregats) {
    if (!a.cle.startsWith('charges:')) continue;
    const mois = a.cle.split(':')[1];
    dernier.set(mois, Math.max(dernier.get(mois) ?? 0, t(a)));
  }
  return agregats.filter(a => !a.cle.startsWith('charges:') || t(a) === dernier.get(a.cle.split(':')[1]));
}

/** Charges du mois par famille, depuis les agrégats Odoo « charges:AAAA-MM:compte » (dernier envoi seulement). */
export function chargesOdooDuMois(agregats: AgregatOdoo[], mois: string): { totalMinor: number; parFamille: Record<string, number>; comptes: number; au: string | null } | null {
  const du = agregatsCourants(agregats).filter(a => a.cle.startsWith(`charges:${mois}:`));
  if (!du.length) return null;
  const parFamille: Record<string, number> = {};
  for (const a of du) {
    const f = familleCompte(a.cle.split(':')[2]);
    parFamille[f] = (parFamille[f] || 0) + a.montant_minor;
  }
  return { totalMinor: du.reduce((s, a) => s + a.montant_minor, 0), parFamille, comptes: du.length, au: du.map(a => a.au).sort().pop() || null };
}

export type PosteDeduit = { minor: number; source: string };

/**
 * Postes par commande tirés de la comptabilité (§ 3, 7/12 : « je ne souhaite pas ressaisir des
 * informations déjà présentes dans la comptabilité ») : sur les mois que le dernier envoi Odoo
 * couvre dans la fenêtre, coût des emballages et de la main-d'œuvre salariée par commande payée
 * (tous canaux : hypothèse écrite dans la source, les fournitures d'emballage servent aussi au
 * retrait et au marché ; si le titulaire dit qu'elles ne servent qu'aux envois, le dénominateur
 * devient les commandes expédiées et le coût par colis monte), et absence d'autre coût variable
 * (contre-audit Growth du 7/12, N2) (chaque compte 6xx du plan est soit un poste
 * variable nommé, soit une charge fixe déduite après la contribution). Un forfait saisi par le
 * titulaire passe avant. Aucun mois couvert, ou aucune commande sur ces mois → null : hypothèse
 * provisoire signalée s'il y en a une, sinon le poste reste manquant.
 * Emballages : le compte 6026, plus les comptes que le titulaire confirme (`comptesEmballages`,
 * réglage economie.comptes_emballages ; 606800 n'y entre jamais d'office : N3 de Growth, 7/12).
 * Aucun compte d'emballage dans les mois couverts → null, jamais 0 : ne rien avoir passé en
 * emballage ne prouve pas que les emballages ne coûtent rien.
 * Des estimations : une répartition, pas une pièce par commande.
 */
export function postesComptables(agregats: AgregatOdoo[], commandesParMois: Record<string, number>, moisFenetre: string[], comptesEmballages: string[] = []): {
  emballage: PosteDeduit | null; preparation: PosteDeduit | null; autres: PosteDeduit | null;
  detail: { mois: string[]; commandes: number; emballages_minor: number; remuneration_minor: number; au: string | null; comptes_emballages: string[] };
} {
  const fenetre = new Set(moisFenetre);
  const lignes = agregatsCourants(agregats).filter(a => a.cle.startsWith('charges:') && fenetre.has(a.cle.split(':')[1]));
  const mois = Array.from(new Set(lignes.map(a => a.cle.split(':')[1]))).sort();
  const commandes = mois.reduce((s, m) => s + (commandesParMois[m] || 0), 0);
  const compte = (a: AgregatOdoo) => a.cle.split(':')[2];
  const somme = (famille: string) => lignes.filter(a => familleCompte(compte(a)) === famille).reduce((s, a) => s + a.montant_minor, 0);
  const estEmballage = (c: string) => familleCompte(c) === 'emballages' || comptesEmballages.some(p => c.startsWith(p));
  const lignesEmballage = lignes.filter(a => estEmballage(compte(a)));
  const emballages = Math.max(0, lignesEmballage.reduce((s, a) => s + a.montant_minor, 0));
  const remuneration = Math.max(0, somme('remuneration'));
  const detail = { mois, commandes, emballages_minor: emballages, remuneration_minor: remuneration, au: lignes.map(a => a.au).sort().pop() || null,
    comptes_emballages: Array.from(new Set(lignesEmballage.map(compte))).sort() };
  if (!mois.length || !(commandes > 0)) return { emballage: null, preparation: null, autres: null, detail };
  const periode = `${mois[0]}→${mois[mois.length - 1]}`;
  return {
    emballage: lignesEmballage.length ? { minor: Math.round(emballages / commandes), source: `odoo_emballages_par_commande_tous_canaux:${periode}` } : null,
    preparation: { minor: Math.round(remuneration / commandes), source: remuneration ? `odoo_personnel_par_commande:${periode}` : `odoo_aucune_charge_de_personnel:${periode}` },
    autres: { minor: 0, source: `odoo_aucun_autre_compte_variable:${periode}` },
    detail,
  };
}

/**
 * Cotisations payées selon Odoo (comptes 645/646, agrégats mensuels) : un paiement du mois M
 * est rattaché au chiffre d'affaires de M − 1 (déclaration mensuelle), comme pour la banque.
 */
export function urssafPayeeOdoo(agregats: AgregatOdoo[]): Record<string, number> {
  const parPeriode: Record<string, number> = {};
  for (const a of agregatsCourants(agregats)) {
    const [, m, compte] = a.cle.split(':');
    if (!a.cle.startsWith('charges:') || familleCompte(compte) !== 'cotisations' || !(a.montant_minor > 0)) continue;
    const [an, mo] = m.split('-').map(Number);
    const periode = new Date(Date.UTC(an, mo - 2, 1)).toISOString().slice(0, 7);
    parPeriode[periode] = (parPeriode[periode] || 0) + a.montant_minor;
  }
  return parPeriode;
}

/* Contrats connus (décision du titulaire du 6/12, relayée par Growth le 7/12) : montants
   contractuels « réel (contrat) ». La conversion du dollar reste une estimation. */
export const CONTRATS = [
  { cle: 'vercel', libelle: 'Vercel Pro', montant: 20, devise: 'USD', source: 'contrat (titulaire, 6/12)' },
  { cle: 'supabase', libelle: 'Supabase (offre gratuite)', montant: 0, devise: 'EUR', source: 'contrat (titulaire, 6/12)' },
] as const;

/** Abonnements connus du mois, en euros : réels pour l'euro, estimés pour le dollar (taux BCE : euros pour 1 $). */
export function abonnementsContrats(eurParUsd: number | null): { valeur: Valeur; detail: Record<string, unknown> } {
  let minor = 0, change = false, inconnu = false;
  const lignes = CONTRATS.map(c => {
    if (c.devise === 'EUR') { minor += versMinor(c.montant); return { ...c, eur: c.montant }; }
    if (!eurParUsd || !(eurParUsd > 0)) { inconnu = true; return { ...c, eur: null }; }
    change = true;
    const eur = Math.round(c.montant * eurParUsd * 100) / 100;
    minor += versMinor(eur);
    return { ...c, eur };
  });
  const detail = { contrats: lignes, hors_contrat: 'dépassements Vercel et autres abonnements : par les charges Odoo (agrégats), sinon manquants' };
  if (inconnu) return { valeur: manquant('abonnements : change USD inconnu'), detail };
  return { valeur: change ? estime(minor, 'contrats × change estimé', 'C') : reel(minor, 'contrats', 'A'), detail };
}

/** Coût IA du mois (journal growth.ai_usage, 113). Journal absent → manquant, jamais 0. */
export function coutIaDuMois(lignes: Array<{ cost_usd: number | string; status: string }> | null, eurParUsd: number | null): { valeur: Valeur; detail: Record<string, unknown> } {
  if (lignes === null) return { valeur: manquant('journal IA absent (migration 113 non appliquée)'), detail: {} };
  const usd = lignes.reduce((s, l) => s + (Number(l.cost_usd) || 0), 0);
  const appels = lignes.length;
  if (usd === 0) return { valeur: reel(0, 'journal IA', 'A'), detail: { usd: 0, appels } };
  if (!eurParUsd || !(eurParUsd > 0)) return { valeur: manquant('coût IA : change USD inconnu'), detail: { usd, appels } };
  return { valeur: estime(versMinor(usd * eurParUsd), 'journal IA × change BCE', 'C'), detail: { usd: Math.round(usd * 10000) / 10000, appels } };
}

/**
 * Transport sortant réel du mois (orders.transport_cost_real, rempli par le cron livraisons).
 * Une expédition sans coût → la somme est partielle : manquant, avec le partiel en détail.
 */
export function transportSortant(commandes: Array<{ delivery_mode: string | null; transport_cost_real: number | null }>): { valeur: Valeur; detail: Record<string, unknown> } {
  const expediees = commandes.filter(c => c.delivery_mode && c.delivery_mode !== 'pickup');
  const connues = expediees.filter(c => Number(c.transport_cost_real) > 0);
  const partiel = versMinor(connues.reduce((s, c) => s + Number(c.transport_cost_real), 0));
  const detail = { expeditions: expediees.length, avec_cout: connues.length, sans_cout: expediees.length - connues.length, partiel_minor: partiel };
  if (!expediees.length) return { valeur: reel(0, 'commandes (aucune expédition)', 'A'), detail };
  if (connues.length < expediees.length) return { valeur: manquant(`transport : ${expediees.length - connues.length} expédition(s) sans coût réel`), detail };
  return { valeur: reel(partiel, 'cron livraisons (coût réel)', 'A'), detail };
}

/** Âge en jours d'une date AAAA-MM-JJ par rapport à aujourd'hui. */
export const ageJours = (au: string, auj: string) => ecartJours(au, auj);
