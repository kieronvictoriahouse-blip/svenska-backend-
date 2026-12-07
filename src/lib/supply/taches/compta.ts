import { jourDe } from '@/lib/growth/moteurs/pie/commun';
import type { ContexteTache, ResultatTache, Tache } from '@/lib/growth/types';
import { supabaseAdmin } from '@/lib/supabase';
import { type Anomalie, ecartJours, estime, manquant, reel, type Valeur, versMinor } from '../commun';
import { ecrireAnomalies, ecrireFaits, type FaitNouveau, lireParametres, mesure, supplyDb, toutLire } from '../db';
import { type FamilleBanque, type LigneClassee, mouvementsInternesNonNuls, type RegleTitulaire, resumeParMois, urssafParPeriode, virementsAJustifier } from '../finance/banque';
import { COMPTES_DEFAUT, type ComptesCles, type FactureFournisseur, justificatifsManquants, type LigneCompta, type PieceJustificative, rapprocher, TYPES_S10 } from '../finance/compta';
import type { AgregatOdoo } from '../finance/sources';

/* ═══════════════════════════════════════════════════════════════
   TÂCHE S10 · RAPPROCHEMENT COMPTABILITÉ ↔ BANQUE ↔ PIÈCES

   Lecture : lignes bancaires et lignes d'écritures importées (supply),
   factures fournisseurs vues dans Odoo par le connecteur
   (public.odoo_factures_fournisseurs), dépenses justifiées
   (supply.depenses), tickets de caisse validés (public.purchase_tickets).
   Écriture : supply.anomalies et supply.faits. Rien vers Odoo ni la
   banque : chaque anomalie est une suggestion citée.
   ═══════════════════════════════════════════════════════════════ */

const PAYEE = new Set(['paid', 'in_payment', 'reversed']);

export type LigneBanqueLue = LigneClassee & { justificatifRef: string | null };

/** Table de 312 absente (lot pas encore appliqué) : la banque importée est simplement inconnue. */
export const tableAbsente = (e: unknown) => /PGRST205|does not exist|Could not find the table/i.test(String((e as any)?.message || e));

export async function lireBanque(boutique: string): Promise<LigneBanqueLue[]> {
  const lignes = await toutLire((de, a) => supplyDb().from('banque_lignes')
    .select('ref, jour, montant_minor, devise, libelle, famille, regle, rapprochee, solde_apres_minor, justificatif_ref')
    .eq('boutique_id', boutique).order('jour').order('ref').range(de, a), 'lignes bancaires')
    .catch(e => { if (tableAbsente(e)) return []; throw e; });
  return lignes.map((l: any) => ({
    ref: l.ref, jour: String(l.jour).slice(0, 10), montantMinor: Number(l.montant_minor), devise: l.devise, libelle: l.libelle,
    famille: l.famille as FamilleBanque, regle: l.regle, rapprochee: l.rapprochee, justificatifRef: l.justificatif_ref || null,
    soldeApresMinor: l.solde_apres_minor === null ? null : Number(l.solde_apres_minor),
  }));
}

/** Agrégats remontés d'Odoo (314) ; table absente (lot pas encore appliqué) → aucun. */
export async function lireAgregatsOdoo(boutique: string): Promise<AgregatOdoo[]> {
  const lignes = await toutLire((de, a) => supplyDb().from('odoo_agregats').select('cle, montant_minor, au, libelle, recu_le')
    .eq('boutique_id', boutique).order('cle').range(de, a), 'agrégats Odoo')
    .catch(e => { if (tableAbsente(e)) return []; throw e; });
  return lignes.map((l: any) => ({ cle: l.cle, montant_minor: Number(l.montant_minor), au: String(l.au).slice(0, 10), libelle: l.libelle ?? null, recu_le: String(l.recu_le) }));
}

/** Dernier solde bancaire importé (relevé ou ouverture + lignes du fichier), avec sa date. */
export async function dernierSoldeImporte(boutique: string): Promise<{ minor: number; au: string; format: string } | null> {
  const r = await supplyDb().from('imports_fichiers').select('solde_fin_minor, au, format')
    .eq('boutique_id', boutique).eq('nature', 'banque').not('solde_fin_minor', 'is', null).not('au', 'is', null)
    .order('au', { ascending: false }).order('id', { ascending: false }).limit(1);
  if (r.error && tableAbsente(r.error)) return null;
  if (r.error) throw new Error('imports : ' + r.error.message);
  const x = r.data?.[0];
  return x ? { minor: Number(x.solde_fin_minor), au: String(x.au).slice(0, 10), format: x.format } : null;
}

const ticketEur = (t: any): number | null => {
  const total = Number(t.total_lines ?? t.total_ocr);
  if (!(total > 0)) return null;
  if (!t.currency || t.currency === 'EUR') return total;
  const taux = Number(t.exchange_rate);
  return taux > 0 && taux < 1 ? total * taux : null;
};

const rapprochementCompta: Tache = async (ctx: ContexteTache): Promise<ResultatTache> => {
  const debut = new Date();
  const auj = jourDe(ctx.maintenant);
  const [banque, compta, factures, depenses, tickets, params, solde] = await Promise.all([
    lireBanque(ctx.boutique),
    toutLire((de, a) => supplyDb().from('compta_lignes').select('ref, piece, jour, journal, compte, debit_minor, credit_minor, libelle, lettrage')
      .eq('boutique_id', ctx.boutique).order('ref').range(de, a), 'lignes d’écritures'),
    toutLire((de, a) => supabaseAdmin.from('odoo_factures_fournisseurs')
      .select('odoo_id, type_piece, fournisseur, numero, odoo_numero, date_facture, montant, montant_eur, etat, paiement')
      .order('odoo_id').range(de, a), 'factures fournisseurs Odoo'),
    toutLire((de, a) => supplyDb().from('depenses').select('ref, fournisseur, le, montant_minor, justificatif_ref')
      .eq('boutique_id', ctx.boutique).order('id').range(de, a), 'dépenses'),
    toutLire((de, a) => supabaseAdmin.from('purchase_tickets').select('id, store, purchased_at, currency, exchange_rate, total_lines, total_ocr, status')
      .eq('status', 'validated').order('id').range(de, a), 'tickets de caisse'),
    lireParametres(ctx.boutique),
    dernierSoldeImporte(ctx.boutique),
  ]);
  if (!banque.length && !compta.length) {
    return { statut: 'ok', message: 'aucun relevé ni export comptable importé : rien à rapprocher', compteurs: { lignes_banque: 0, lignes_compta: 0 } };
  }

  const lignesCompta: LigneCompta[] = compta.map((l: any) => ({
    ref: l.ref, piece: l.piece, jour: String(l.jour).slice(0, 10), journal: l.journal, compte: l.compte,
    debitMinor: Number(l.debit_minor), creditMinor: Number(l.credit_minor), libelle: l.libelle, lettrage: l.lettrage,
  }));
  const ff: FactureFournisseur[] = factures.filter((f: any) => f.type_piece !== 'avoir' && f.date_facture && (f.montant_eur ?? f.montant) !== null)
    .map((f: any) => ({
      ref: f.odoo_numero || f.numero || 'odoo:' + f.odoo_id, fournisseur: f.fournisseur || '', date: String(f.date_facture).slice(0, 10),
      montantMinor: versMinor(Number(f.montant_eur ?? f.montant)), payee: PAYEE.has(f.paiement), etat: f.etat,
    }));
  const pieces: PieceJustificative[] = [
    ...ff.map(f => ({ ref: 'facture:' + f.ref, tiers: f.fournisseur, montantMinor: f.montantMinor, date: f.date })),
    ...depenses.filter((d: any) => d.justificatif_ref).map((d: any) => ({ ref: 'depense:' + d.ref, tiers: d.fournisseur, montantMinor: Number(d.montant_minor), date: String(d.le).slice(0, 10) })),
    ...tickets.map((t: any) => ({ t, eur: ticketEur(t) })).filter(x => x.eur !== null && x.t.purchased_at)
      .map(x => ({ ref: 'ticket:' + x.t.id, tiers: x.t.store || '', montantMinor: versMinor(x.eur as number), date: jourDe(x.t.purchased_at), tolerance: 0.03 })),
  ];
  const regles: RegleTitulaire[] = Array.isArray(params['banque.regles']) ? params['banque.regles'] : [];
  const comptes: ComptesCles = { ...COMPTES_DEFAUT, ...(params['compta.comptes'] && typeof params['compta.comptes'] === 'object' ? params['compta.comptes'] : {}) };
  // Franchise en base de TVA : régime déclaré de la micro-entreprise (réglage fiscal.franchise_tva pour en sortir).
  const franchise = params['fiscal.franchise_tva'] !== false;

  const r = lignesCompta.length
    ? rapprocher({ au: auj, lignesCompta, lignesBanque: banque, soldeReelBanque: solde, factures: ff, pieces, franchiseTva: franchise, comptes, regles })
    : null;
  const anomalies: Anomalie[] = [...(r?.anomalies || [])];
  // Sans export comptable : seuls les contrôles de la banque seule.
  if (!r) anomalies.push(...justificatifsManquants(banque, pieces));
  const justifiees = new Set(banque.filter(l => l.justificatifRef).map(l => l.ref));
  anomalies.push(...virementsAJustifier(banque, justifiees));
  anomalies.push(...mouvementsInternesNonNuls(banque));

  // Faits : chaque ensemble à part. Résultat selon Odoo (B, avant corrections), banque réelle (A/B selon l'âge).
  const faits: FaitNouveau[] = [];
  if (solde) {
    const age = ecartJours(solde.au, auj);
    const v: Valeur = age <= 2 ? reel(solde.minor, 'relevé importé', 'A', solde.au) : age <= 7 ? reel(solde.minor, 'relevé importé', 'B', solde.au)
      : estime(solde.minor, 'relevé importé (ancien)', 'D', solde.au);
    faits.push({ domaine: 'tresorerie', cle: 'tresorerie.banque_releve', valeur: v, periodeFin: solde.au, detail: { format: solde.format, age_jours: age } });
  } else {
    faits.push({ domaine: 'tresorerie', cle: 'tresorerie.banque_releve', valeur: manquant('relevé importé') });
  }
  const parFamille = resumeParMois(banque);
  const moisCourant = auj.slice(0, 7);
  const sorties = (f: FamilleBanque, m: string) => parFamille.filter(x => x.famille === f && x.mois === m).reduce((s, x) => s + x.sortiesMinor, 0);
  faits.push({ domaine: 'transport', cle: 'transport.etiquettes_banque.mois', valeur: reel(sorties('etiquette_transport', moisCourant), 'relevé importé', 'B'), periodeDebut: moisCourant + '-01', periodeFin: auj });
  const urssaf = urssafParPeriode(banque);
  faits.push({ domaine: 'cotisations', cle: 'cotisations.urssaf_payees_banque', valeur: reel(Object.values(urssaf).reduce((s, x) => s + x, 0), 'relevé importé', 'B'),
    periodeFin: auj, detail: { par_periode_minor: urssaf, hypothese: 'paiement du mois M rattaché au CA de M − 1' } });
  if (r && r.resultat.du) {
    const per = { periodeDebut: r.resultat.du, periodeFin: r.resultat.au };
    const det = { avant_corrections: true, anomalies_ouvertes: r.anomalies.length };
    faits.push(
      { domaine: 'ventes', cle: 'compta.ventes_marchandises_odoo', valeur: reel(r.resultat.ventesMarchandisesMinor, 'Odoo (export)', 'B'), ...per, detail: det },
      { domaine: 'achats', cle: 'compta.achats_marchandises_odoo', valeur: reel(r.resultat.achatsMarchandisesMinor, 'Odoo (export)', 'B'), ...per, detail: det },
      { domaine: 'charges', cle: 'compta.charges_odoo', valeur: reel(r.resultat.chargesMinor, 'Odoo (export)', 'B'), ...per, detail: det },
      { domaine: 'rentabilite', cle: 'compta.resultat_odoo', valeur: reel(r.resultat.resultatMinor, 'Odoo (export)', 'B'), ...per,
        detail: { ...det, note: 'résultat tel que tenu dans Odoo : ni arrêté, ni corrigé des anomalies citées' } },
    );
  }
  faits.push(mesure('tresorerie', 'banque.lignes_importees', banque.length, 'relevé importé', 'A', { derniere: banque[banque.length - 1]?.jour ?? null }, auj));

  const compteurs = { lignes_banque: banque.length, lignes_compta: lignesCompta.length, factures: ff.length, pieces: pieces.length, anomalies: anomalies.length };
  if (ctx.simulation) return { statut: 'ok', message: 'simulation : rien écrit', compteurs };
  await ecrireFaits(ctx.boutique, faits, ctx.maintenant);
  // Sans export comptable, les types qui en dépendent ne sont pas recalculés : ils gardent leur état.
  const types = lignesCompta.length ? TYPES_S10 : ['justificatif_manquant', 'virement_a_justifier', 'mouvement_interne_non_nul'];
  await ecrireAnomalies(ctx.boutique, types, anomalies, debut);
  return { statut: 'ok', compteurs };
};

export const TACHES_SUPPLY_COMPTA: Record<string, Tache> = {
  'supply.rapprochement_compta': rapprochementCompta,
};
