import { supabaseAdmin } from '@/lib/supabase';
import { toutLire, verifier } from '@/lib/growth/db';
import { type Anomalie, REGLE_VERSION, type Valeur } from './commun';

/* ═══════════════════════════════════════════════════════════════
   ACCÈS AU SCHÉMA PRIVÉ « supply », toujours avec la clé de service.

   Supply LIT public (commandes, produits, réceptions) et les vues de
   contrat de growth ; il n'ÉCRIT que dans supply. Le schéma doit figurer
   dans les schémas exposés de l'API Supabase (comme growth) ; aucun
   droit n'y est donné à anon ni à authenticated (migration 300).
   ═══════════════════════════════════════════════════════════════ */

export { toutLire, verifier };

export function supplyDb() {
  return supabaseAdmin.schema('supply');
}

export async function lireParametres(boutique: string): Promise<Record<string, any>> {
  const lignes = verifier(await supplyDb().from('parametres').select('cle, valeur').eq('boutique_id', boutique), 'paramètres') as any[];
  return Object.fromEntries((lignes || []).map(l => [l.cle, l.valeur]));
}

export type FaitNouveau = {
  domaine: 'ventes' | 'encaissements' | 'achats' | 'stock' | 'charges' | 'tresorerie' | 'cotisations' | 'fiscal' | 'transport' | 'rentabilite';
  cle: string;
  valeur: Valeur;
  quantite?: number | null;
  /** Fait qui est un compte ou une mesure, pas un montant : montant_minor reste NULL (jamais 0). */
  quantiteSeule?: boolean;
  periodeDebut?: string | null;
  periodeFin?: string | null;
  detail?: Record<string, unknown>;
};

/** Fait-mesure (compte, taux) : statut et fiabilité d'une valeur lue, sans montant. */
export function mesure(domaine: FaitNouveau['domaine'], cle: string, quantite: number, source: string, fiabilite: 'A' | 'B' | 'C' = 'B', detail: Record<string, unknown> = {}, periodeFin: string | null = null): FaitNouveau {
  return { domaine, cle, quantite, quantiteSeule: true, periodeFin, detail,
    valeur: fiabilite === 'C' ? { statut: 'estime', fiabilite, minor: 0, source } : { statut: 'reel', fiabilite, minor: 0, source } };
}

/** Lignes de supply.faits : un manquant n'a ni montant ni quantité (contrainte de 300). */
export function lignesFaits(boutique: string, faits: FaitNouveau[], maintenant: Date) {
  return faits.map(f => ({
    boutique_id: boutique, domaine: f.domaine, cle: f.cle,
    montant_minor: f.quantiteSeule ? null : f.valeur.minor,
    quantite: f.valeur.statut === 'manquant' ? null : (f.quantite ?? null),
    statut: f.valeur.statut, fiabilite: f.valeur.fiabilite,
    source: f.valeur.source.slice(0, 80), source_ref: f.valeur.ref ?? null,
    periode_debut: f.periodeDebut ?? null, periode_fin: f.periodeFin ?? null,
    regle_version: REGLE_VERSION, detail: f.detail || {}, maj_le: maintenant.toISOString(),
  }));
}

export async function ecrireFaits(boutique: string, faits: FaitNouveau[], maintenant = new Date()): Promise<number> {
  if (!faits.length) return 0;
  verifier(await supplyDb().from('faits').upsert(lignesFaits(boutique, faits, maintenant), { onConflict: 'boutique_id,cle,regle_version' }), 'faits');
  return faits.length;
}

/**
 * Anomalies idempotentes par clé. L'état posé par le titulaire (expliquée,
 * ignorée, corrigée) n'est jamais écrasé ; une anomalie disparue qui
 * revient redevient ouverte ; une ouverte que le calcul ne voit plus,
 * pour les types recalculés par ce passage, devient « disparue ».
 */
export async function ecrireAnomalies(boutique: string, types: string[], anomalies: Anomalie[], debutPassage: Date): Promise<number> {
  const maintenant = new Date().toISOString();
  if (anomalies.length) {
    verifier(await supplyDb().from('anomalies').upsert(anomalies.map(a => ({
      boutique_id: boutique, cle: a.cle, type: a.type, gravite: a.gravite, objet: a.objet.slice(0, 300),
      montant_minor: a.montantMinor, devise: a.montantMinor === null ? null : 'EUR', preuve: a.preuve, vue_derniere: maintenant,
    })), { onConflict: 'boutique_id,cle' }), 'anomalies');
    verifier(await supplyDb().from('anomalies').update({ etat: 'ouverte' })
      .eq('boutique_id', boutique).eq('etat', 'disparue').in('cle', anomalies.map(a => a.cle)), 'anomalies revenues');
  }
  if (types.length) {
    verifier(await supplyDb().from('anomalies').update({ etat: 'disparue' })
      .eq('boutique_id', boutique).eq('etat', 'ouverte').in('type', types).lt('vue_derniere', debutPassage.toISOString()), 'anomalies disparues');
  }
  return anomalies.length;
}

/** Remplace une table dérivée sans la vider d'abord : upsert du calcul, puis retrait de ce qu'il n'a pas reproduit. */
export async function remplacerDerivee(table: string, boutique: string, lignes: any[], conflit: string, debutPassage: Date) {
  const LOT = 500;
  for (let i = 0; i < lignes.length; i += LOT) {
    verifier(await supplyDb().from(table).upsert(lignes.slice(i, i + LOT), { onConflict: conflit }), table);
  }
  verifier(await supplyDb().from(table).delete().eq('boutique_id', boutique).lt('calcule_le', debutPassage.toISOString()), table + ' (anciennes lignes)');
}
