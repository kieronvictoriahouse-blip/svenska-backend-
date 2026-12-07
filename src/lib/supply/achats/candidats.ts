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

/** Premier lot d'un produit vendu à 100 % en 14 jours d'exposition ou moins (S01, fait stock.lancements_epuises). */
export type LancementEpuise = { product_id: string; quantite: number; joursExposes: number; plancherJour: number;
  /** Saison du produit (calendrier) : passée → plus de réassort forcé, PIE décide seule (revue Growth du 7/12, L4). */
  saison?: { code: string; nom: string; pic: string; passee: boolean } | null };

/**
 * Mission du titulaire du 7/12, § 5 : « un produit nouvellement référencé et rapidement épuisé
 * doit être reconnu comme une opportunité, même si son chiffre d'affaires historique est faible ».
 * Pour un tel produit : enveloppe « croissance » (et non « tests »), demande sur l'horizon au
 * moins égale au premier lot (vendu en ≤ 14 jours : un plancher, la demande était censurée) et
 * quantité au moins égale à ce lot, au conditionnement près. Il reste candidat même quand PIE,
 * trompée par la moyenne de 90 jours, ne recommande rien, pourvu qu'il soit épuisé (position ≤ 0).
 * C'est une PROPOSITION : le titulaire décide, rien n'est commandé.
 */
export function candidatsSupply(produits: AnalyseProduit[], aujourdhui: string, joursVente?: Record<string, number>, lancements?: Map<string, LancementEpuise>): CandidatSupply[] {
  const out: CandidatSupply[] = [];
  for (const a of produits) {
    const l = lancements?.get(a.id);
    const pack = Math.max(1, Math.floor(a.pack) || 1);
    // Saison passée (Noël vendu en décembre, proposé en janvier) : pas de réassort forcé ; PIE seule décide.
    if (l && !l.saison?.passee && (a.quantite.finale > 0 || a.position <= 0)) {
      const plancher = Math.ceil(l.quantite / pack) * pack;
      out.push({ id: a.id, pack: a.pack, coutAchat: a.cout_achat, margeUnit: a.marge_unit,
        moyenne: Math.max(a.prevision.moyenne_horizon, l.quantite), vmr: a.prevision.vmr, position: a.position,
        qteMax: Math.max(a.quantite.finale, plancher), enveloppe: 'croissance', opportunite: 'lancement_epuise',
        ...(l.saison ? { saison: l.saison.nom } : {}) });
      continue;
    }
    if (!(a.quantite.finale > 0)) continue;
    out.push({ id: a.id, pack: a.pack, coutAchat: a.cout_achat, margeUnit: a.marge_unit,
      moyenne: a.prevision.moyenne_horizon, vmr: a.prevision.vmr, position: a.position, qteMax: a.quantite.finale,
      enveloppe: enveloppeDe(a, aujourdhui, joursVente ? joursVente[a.id] ?? 0 : null) });
  }
  return out;
}

/** Lancements épuisés lus dans le fait de S01 (liste du détail), indexés par produit. */
export function lancementsDuFait(detail: unknown): Map<string, LancementEpuise> {
  const liste = detail && typeof detail === 'object' && Array.isArray((detail as any).produits) ? (detail as any).produits : [];
  const m = new Map<string, LancementEpuise>();
  for (const x of liste) {
    if (!x || typeof x.product_id !== 'string' || !(Number(x.quantite) > 0)) continue;
    const s = x.saison;
    const saison = s && typeof s === 'object' && typeof s.code === 'string' && typeof s.pic === 'string'
      ? { code: s.code, nom: String(s.nom || s.code), pic: s.pic, passee: s.passee === true } : null;
    m.set(x.product_id, { product_id: x.product_id, quantite: Number(x.quantite), joursExposes: Number(x.joursExposes) || 0, plancherJour: Number(x.plancherJour) || 0, saison });
  }
  return m;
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
