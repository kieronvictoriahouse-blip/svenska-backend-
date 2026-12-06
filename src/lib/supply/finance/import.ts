import { type Anomalie, versMinor } from '../commun';
import { classerLigne, type LigneClassee, lireReleve, ouvertureDeduite, type RegleTitulaire, releveIncoherent, soldeBanque, type SoldeBanque } from './banque';
import { type LigneCompta, lireEcritures } from './compta';

/* ═══════════════════════════════════════════════════════════════
   S07 / S10 · PRÉPARATION D'UN IMPORT (pur, testable sans base)

   Le fichier n'est jamais gardé tel quel : seules les lignes lues et
   pseudonymisées sont écrites, avec l'empreinte du fichier pour qu'il
   ne soit pas lu deux fois.
   ═══════════════════════════════════════════════════════════════ */

export const TAILLE_MAX_IMPORT = 3 * 1024 * 1024;

export type ImportBanque = {
  format: 'revolut_csv' | 'odoo_csv';
  lignes: LigneClassee[];
  rejets: string[];
  du: string | null;
  au: string | null;
  ouvertureMinor: number | null;
  solde: SoldeBanque | null;
  anomalies: Anomalie[];
};

/**
 * Relevé bancaire. Ouverture : celle saisie (solde avant la première
 * ligne du fichier), sinon celle que le relevé Revolut permet de
 * déduire. Sans ouverture ni colonne de solde, le solde reste inconnu.
 */
export function preparerImportBanque(texte: string, opts: { ouvertureEur?: number | null; regles?: RegleTitulaire[] } = {}): ImportBanque {
  if (texte.length > TAILLE_MAX_IMPORT) throw new Error('Fichier trop lourd (3 Mo au plus)');
  const lu = lireReleve(texte);
  if (!lu.lignes.length) throw new Error('Aucune ligne lisible dans le relevé' + (lu.rejets.length ? ` (${lu.rejets.length} rejetée(s))` : ''));
  const saisie = opts.ouvertureEur === undefined || opts.ouvertureEur === null ? null : Number(opts.ouvertureEur);
  if (saisie !== null && (!Number.isFinite(saisie) || Math.abs(saisie) > 10_000_000)) throw new Error('Solde d’ouverture invalide');
  const ouverture = saisie !== null ? versMinor(saisie) : ouvertureDeduite(lu.lignes);
  const lignes = lu.lignes.map(l => classerLigne(l, opts.regles || []));
  const jours = lignes.map(l => l.jour).sort();
  const solde = soldeBanque(lu.lignes, ouverture);
  return { format: lu.format, lignes, rejets: lu.rejets, du: jours[0], au: jours[jours.length - 1], ouvertureMinor: ouverture, solde, anomalies: releveIncoherent(solde) };
}

export type ImportCompta = { lignes: LigneCompta[]; rejets: string[]; du: string | null; au: string | null; desequilibreMinor: number };

/** Export des lignes d'écritures Odoo. Un export déséquilibré (débit ≠ crédit) est refusé : il est incomplet. */
export function preparerImportCompta(texte: string): ImportCompta {
  if (texte.length > TAILLE_MAX_IMPORT) throw new Error('Fichier trop lourd (3 Mo au plus)');
  const { lignes, rejets } = lireEcritures(texte);
  if (!lignes.length) throw new Error('Aucune ligne d’écriture lisible');
  const desequilibre = lignes.reduce((s, l) => s + l.debitMinor - l.creditMinor, 0);
  if (desequilibre !== 0) throw new Error(`Export déséquilibré de ${(Math.abs(desequilibre) / 100).toFixed(2)} € : exporter toutes les lignes des écritures (aucun filtre sur le compte)`);
  const jours = lignes.map(l => l.jour).sort();
  return { lignes, rejets, du: jours[0], au: jours[jours.length - 1], desequilibreMinor: 0 };
}
