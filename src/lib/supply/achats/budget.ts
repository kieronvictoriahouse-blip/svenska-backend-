import { type Candidat, optimiser } from '@/lib/growth/moteurs/pie/optimisation';

/* ═══════════════════════════════════════════════════════════════
   S03 · BUDGET D'ACHAT SOUS CONTRAINTE DE TRÉSORERIE

   Budget = disponible prudent (S07) − réserve. Il est réparti en trois
   enveloppes (65 % réassort prouvé, 25 % croissance, 10 % tests : réglage
   supply.parametres « achats.repartition »). Chaque enveloppe est
   optimisée par le glouton PIE (optimisation.ts), sans le recopier. Ce
   qu'une enveloppe n'utilise pas descend vers la suivante
   (tests → croissance → réassort), jamais au-delà du total.

   Sortie : une PROPOSITION. Le moteur ne passe jamais de commande.
   Sous le minimum de tournée (S05), la proposition devient « attendre ».
   ═══════════════════════════════════════════════════════════════ */

export type Repartition = { reassort: number; croissance: number; tests: number };
export type Enveloppe = keyof Repartition;
export const REPARTITION_DEFAUT: Repartition = { reassort: 0.65, croissance: 0.25, tests: 0.10 };

export function validerRepartition(r: Partial<Repartition> | null | undefined): Repartition {
  const x = { ...REPARTITION_DEFAUT, ...(r || {}) };
  const vals = [x.reassort, x.croissance, x.tests];
  const somme = vals.reduce((s, v) => s + v, 0);
  if (vals.some(v => !Number.isFinite(v) || v < 0) || Math.abs(somme - 1) > 1e-6) return REPARTITION_DEFAUT;
  return x;
}

/** Budget d'achat en euros ; jamais négatif ; null si le disponible est inconnu. */
export function budgetAchat(disponiblePrudentEur: number | null, reserveEur: number): number | null {
  if (disponiblePrudentEur === null || !Number.isFinite(disponiblePrudentEur)) return null;
  return Math.max(0, Math.round((disponiblePrudentEur - Math.max(0, reserveEur)) * 100) / 100);
}

export type CandidatSupply = Candidat & { enveloppe: Enveloppe; opportunite?: 'lancement_epuise'; /** nom de la saison (calendrier), pour la décision du titulaire */ saison?: string };

export type Proposition = {
  statut: 'proposee' | 'attendre' | 'budget_inconnu';
  budget: number | null;
  depense: number;
  enveloppes: Record<Enveloppe, { budget: number; depense: number; lignes: number }>;
  choix: Array<{ id: string; quantite: number; cout: number | null; margeAttendue: number | null; enveloppe: Enveloppe }>;
  exclus: Array<{ id: string; quantite: number; motif: string; enveloppe: Enveloppe }>;
  motif: string | null;
};

export function proposer(
  candidats: CandidatSupply[],
  budget: number | null,
  repartition: Repartition,
  minimumTournee: number,
): Proposition {
  const vide = { budget: 0, depense: 0, lignes: 0 };
  const env: Proposition['enveloppes'] = { reassort: { ...vide }, croissance: { ...vide }, tests: { ...vide } };
  if (budget === null) {
    return { statut: 'budget_inconnu', budget: null, depense: 0, enveloppes: env, choix: [], exclus: [], motif: 'trésorerie inconnue : aucune proposition chiffrée' };
  }
  const choix: Proposition['choix'] = [];
  const exclus: Proposition['exclus'] = [];
  let report = 0;
  let total = 0;
  for (const e of ['tests', 'croissance', 'reassort'] as Enveloppe[]) {
    // Arrondi vers le bas (contre-audit Growth du 6/12) : la somme des enveloppes ne dépasse jamais le budget.
    const b = Math.floor((budget * repartition[e] + report) * 100 + 1e-6) / 100;
    const r = optimiser(candidats.filter(c => c.enveloppe === e), b);
    env[e] = { budget: b, depense: r.depense, lignes: r.choix.length };
    choix.push(...r.choix.map(c => ({ ...c, enveloppe: e })));
    exclus.push(...r.exclus.map(x => ({ ...x, enveloppe: e })));
    report = Math.max(0, b - r.depense);
    total += r.depense;
  }
  total = Math.round(total * 100) / 100;
  if (total > budget + 1e-6) throw new Error('Proposition au-delà du budget : ' + total + ' > ' + budget);
  if (total < minimumTournee) {
    return { statut: 'attendre', budget, depense: total, enveloppes: env, choix, exclus,
      motif: `panier optimal ${total.toFixed(2)} € sous le minimum de tournée ${minimumTournee.toFixed(2)} €` };
  }
  return { statut: 'proposee', budget, depense: total, enveloppes: env, choix, exclus, motif: null };
}
