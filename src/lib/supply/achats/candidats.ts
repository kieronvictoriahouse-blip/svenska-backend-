import type { AnalyseProduit } from '@/lib/growth/moteurs/pie/analyse';
import { ecartJours } from '../commun';
import type { CandidatSupply, Enveloppe } from './budget';

/* ═══════════════════════════════════════════════════════════════
   S03 · CANDIDATS D'ACHAT ET CYCLE DE VIE D'UNE PROPOSITION

   Candidats : les produits pour lesquels PIE recommande une quantité
   (quantite.finale > 0), avec la demande et la position de PIE. Le
   classement en enveloppe est une règle fixe, documentée :
   · tests      : produit de moins de 45 jours, ou moins de 3 unités vendues en 90 jours ;
   · réassort   : au moins 6 unités vendues en 90 jours ET des ventes sur au
                  moins 3 jours distincts (demande prouvée : une seule commande
                  de 6 unités ne suffit pas, contre-audit Growth du 6/12) ;
   · croissance : le reste.
   Sans le nombre de jours de vente (appel sans `joursVente`), seule la
   règle des unités s'applique.

   États : le moteur PROPOSE ; seul le titulaire valide, transmet à
   l'assistant d'achat, déclare la commande passée ou abandonne. Aucun
   état ne déclenche une commande fournisseur.
   ═══════════════════════════════════════════════════════════════ */

export const SEUIL_TESTS_VENTES = 3;
export const SEUIL_REASSORT_VENTES = 6;
export const SEUIL_REASSORT_JOURS = 3;
export const JOURS_NOUVEAUTE = 45;

export function enveloppeDe(a: Pick<AnalyseProduit, 'unites_90j' | 'cree_le'>, aujourdhui: string, joursVente90: number | null = null): Enveloppe {
  const recent = a.cree_le ? ecartJours(a.cree_le.slice(0, 10), aujourdhui) < JOURS_NOUVEAUTE : false;
  if (recent || a.unites_90j < SEUIL_TESTS_VENTES) return 'tests';
  if (a.unites_90j >= SEUIL_REASSORT_VENTES && (joursVente90 === null || joursVente90 >= SEUIL_REASSORT_JOURS)) return 'reassort';
  return 'croissance';
}

export function candidatsSupply(produits: AnalyseProduit[], aujourdhui: string, joursVente?: Record<string, number>): CandidatSupply[] {
  return produits
    .filter(a => a.quantite.finale > 0)
    .map(a => ({
      id: a.id, pack: a.pack, coutAchat: a.cout_achat, margeUnit: a.marge_unit,
      moyenne: a.prevision.moyenne_horizon, vmr: a.prevision.vmr, position: a.position, qteMax: a.quantite.finale,
      enveloppe: enveloppeDe(a, aujourdhui, joursVente ? joursVente[a.id] ?? 0 : null),
    }));
}

export type StatutProposition = 'proposee' | 'attendre' | 'budget_inconnu' | 'validee_titulaire' | 'envoyee_assistant' | 'commandee_manuellement' | 'abandonnee';

const TRANSITIONS: Record<StatutProposition, StatutProposition[]> = {
  proposee: ['validee_titulaire', 'abandonnee'],
  attendre: ['validee_titulaire', 'abandonnee'],
  budget_inconnu: ['abandonnee'],
  validee_titulaire: ['envoyee_assistant', 'commandee_manuellement', 'abandonnee'],
  envoyee_assistant: ['commandee_manuellement', 'abandonnee'],
  commandee_manuellement: [],
  abandonnee: [],
};

/** Transition décidée par le titulaire. Le moteur n'en déclenche aucune. */
export function transitionAutorisee(de: string, vers: string): boolean {
  return (TRANSITIONS as Record<string, string[]>)[de]?.includes(vers) ?? false;
}
