import type { DemandeExecution, EtatGarde, Politique, Verdict } from './types';

/* ═══════════════════════════════════════════════════════════════
   GARDE-FOU D'EXÉCUTION

   Toute exécution passe ici, sans exception : une action validée à la
   main comme une action couverte par une politique. La fonction est
   pure (aucun accès réseau ni base) : l'état est chargé une fois par
   passage, ce qui la rend testable à l'identique de la production.

   Ordre des contrôles : du plus général au plus particulier, pour que
   le motif de refus affiché soit le plus utile (un arrêt général
   l'emporte sur un quota).
   ═══════════════════════════════════════════════════════════════ */

const JOUR_MS = 86_400_000;

/** Une politique couvre-t-elle cette demande, à cet instant ? */
export function politiqueApplicable(politiques: Politique[], engine: string, actionType: string, maintenant: Date): Politique | null {
  const t = maintenant.getTime();
  for (const p of politiques) {
    if (!p.active || p.engine !== engine || p.action_type !== actionType) continue;
    if (!p.approved_by || !p.approved_at) continue;
    if (p.valid_from && Date.parse(p.valid_from) > t) continue;
    if (!p.valid_until || Date.parse(p.valid_until) <= t) continue;
    return p;
  }
  return null;
}

/** Une source est fraîche si son dernier succès date de moins de freshness_days. */
export function sourceFraiche(etat: EtatGarde, source: string, maintenant: Date): 'ok' | 'absente' | 'perimee' {
  const s = etat.sources.find(x => x.source === source);
  if (!s || !s.configured || !s.last_success_at) return 'absente';
  const age = maintenant.getTime() - Date.parse(s.last_success_at);
  return age <= s.freshness_days * JOUR_MS ? 'ok' : 'perimee';
}

export function peutExecuter(etat: EtatGarde, d: DemandeExecution, maintenant: Date = new Date()): Verdict {
  const refus = (motif: Extract<Verdict, { ok: false }>['motif'], detail: string): Verdict => ({ ok: false, motif, detail });

  // 1. Arrêts manuels.
  const arret = (scope: string) => etat.arrets.some(a => a.active && a.scope === scope);
  if (arret('global')) return refus('arret_general', 'Arrêt général actif');
  if (arret(`engine:${d.engine}`)) return refus('arret_moteur', `Moteur ${d.engine} arrêté`);
  if (arret(`action_type:${d.action_type}`)) return refus('arret_type', `Type ${d.action_type} arrêté`);

  // 2. Disjoncteurs automatiques.
  const coupe = etat.disjoncteurs.find(b => b.state === 'déclenché'
    && (b.scope === 'global' || b.scope === `engine:${d.engine}` || b.scope === `action_type:${d.action_type}`));
  if (coupe) return refus('disjoncteur', `Disjoncteur ${coupe.code} déclenché`);

  // 3. Moteur.
  const moteur = etat.moteurs.find(m => m.code === d.engine);
  if (!moteur) return refus('moteur_inconnu', `Moteur ${d.engine} inconnu`);
  if (!moteur.enabled) return refus('moteur_inactif', `Moteur ${d.engine} désactivé`);
  // Au niveau 1, rien ne s'exécute hors du schéma growth, même validé.
  if (moteur.level < 2) return refus('niveau_insuffisant', `${d.engine} est au niveau ${moteur.level} (observation)`);

  // 4. Risque R3 : jamais autonome.
  if (d.risk === 'R3' && !d.validee_par_humain) return refus('risque_r3', 'Une action R3 exige une validation humaine');

  // 5. Autorisation : validation humaine, ou politique active au bon niveau.
  let politique: Politique | null = null;
  if (!d.validee_par_humain) {
    politique = politiqueApplicable(etat.politiques, d.engine, d.action_type, maintenant);
    if (!politique) {
      const expiree = etat.politiques.some(p => p.active && p.engine === d.engine && p.action_type === d.action_type);
      return expiree
        ? refus('politique_expiree', `La politique de ${d.action_type} n'est pas en vigueur`)
        : refus('aucune_politique', `Aucune politique approuvée pour ${d.action_type}`);
    }
    if (moteur.level < 3 || moteur.level < politique.level_required) {
      return refus('niveau_insuffisant', `${d.engine} est au niveau ${moteur.level}, la politique ${politique.id} demande ${politique.level_required}`);
    }
    // Non réversible : seulement un envoi unitaire que la politique nomme expressément.
    if (!d.reversible && politique.constraints?.envoi_unitaire_non_reversible !== true) {
      return refus('non_reversible', `Action non réversible hors politique d'envoi unitaire (${politique.id})`);
    }
    // 6. Quotas de la politique.
    const fait = etat.executionsParPolitique[politique.id] || { jour: 0, semaine: 0 };
    if (politique.max_per_day != null && fait.jour >= politique.max_per_day) {
      return refus('quota_jour', `Quota du jour atteint pour ${politique.id} (${politique.max_per_day})`);
    }
    if (politique.max_per_week != null && fait.semaine >= politique.max_per_week) {
      return refus('quota_semaine', `Quota de la semaine atteint pour ${politique.id} (${politique.max_per_week})`);
    }
  }

  // 7. Budget : toute dépense passe par un budget approuvé et non épuisé.
  const cout = Number(d.estimated_cost_eur) || 0;
  if (cout > 0) {
    const budgetId = d.budget_id || politique?.budget_id;
    const budget = budgetId ? etat.budgets.find(b => b.id === budgetId) : undefined;
    if (!budget) return refus('budget_absent', 'Dépense sans budget rattaché');
    const reste = budget.cap_eur - budget.consumed_eur - budget.committed_eur;
    if (cout > reste + 1e-9) return refus('budget_insuffisant', `Budget ${budget.id} : reste ${Math.max(0, reste).toFixed(2)} €, demande ${cout.toFixed(2)} €`);
  }

  // 8. Sources : aucune action sur une donnée absente ou périmée.
  for (const s of d.requires_sources || []) {
    const f = sourceFraiche(etat, s, maintenant);
    if (f === 'absente') return refus('source_absente', `Source ${s} non configurée ou jamais relevée`);
    if (f === 'perimee') return refus('source_perimee', `Source ${s} périmée`);
  }

  const mode = etat.modeGlobal === 'production' && !moteur.simulation ? 'production' : 'simulation';
  return { ok: true, mode, politique: politique?.id };
}
