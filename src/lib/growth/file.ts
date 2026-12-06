import { growthDb, verifier } from './db';
import { journaliser, type Acteur } from './journal';
import { erreursAction, STATUTS_OUVERTS, transitionPermise } from './etats';
import { COUT_PLANCHER_DEFAUT, FACTEUR_RISQUE_DEFAUT, scorePriorite } from './score';
import type { NouvelleAction, NouvelleOpportunite, StatutAction } from './types';

/* ═══════════════════════════════════════════════════════════════
   FILE D'OPPORTUNITÉS ET D'ACTIONS

   Les moteurs n'écrivent jamais directement dans les tables : ils
   passent par ces fonctions, qui dédupliquent, scorent, contrôlent les
   champs du registre et journalisent chaque changement d'état.
   ═══════════════════════════════════════════════════════════════ */

/** Crée ou rafraîchit l'opportunité ouverte de même clé. Renvoie son id. */
export async function proposerOpportunite(boutique: string, o: NouvelleOpportunite, reglages: Record<string, any> = {}): Promise<string> {
  const facteurs = { ...FACTEUR_RISQUE_DEFAUT, ...(reglages['score.facteur_risque'] || {}) };
  const plancher = Number(reglages['score.cout_plancher_eur']) || COUT_PLANCHER_DEFAUT;
  const priority_score = scorePriorite(o, facteurs, plancher);
  const ligne = {
    boutique_id: boutique, engine: o.engine, type: o.type, subject_type: o.subject_type,
    subject_ref: o.subject_ref ?? null, dedupe_key: o.dedupe_key, title: o.title,
    signals: o.signals ?? {}, value_90d_eur: o.value_90d_eur, cost_eur: o.cost_eur ?? 0,
    confidence: o.confidence, data_quality: o.data_quality, risk: o.risk,
    priority_score, expires_at: o.expires_at ?? null,
  };
  const existante = verifier(await growthDb().from('opportunities').select('id')
    .eq('boutique_id', boutique).eq('dedupe_key', o.dedupe_key).in('status', ['new', 'queued']).limit(1), 'opportunité') as any[];
  if (existante?.[0]) {
    verifier(await growthDb().from('opportunities')
      .update({ ...ligne, updated_at: new Date().toISOString() }).eq('id', existante[0].id), 'opportunité');
    return existante[0].id;
  }
  const cree = verifier(await growthDb().from('opportunities').insert(ligne).select('id').single(), 'opportunité') as any;
  return cree.id;
}

/** Propose une action. Une action ouverte identique (moteur, type, cible) n'est pas doublée. */
export async function proposerAction(boutique: string, a: NouvelleAction, acteur: Acteur = 'system'): Promise<{ id: string; nouvelle: boolean }> {
  const erreurs = erreursAction(a);
  if (erreurs.length) throw new Error(`Action incomplète (${erreurs.join(', ')})`);

  let doublon = growthDb().from('actions').select('id')
    .eq('boutique_id', boutique).eq('engine', a.engine).eq('action_type', a.action_type)
    .in('status', STATUTS_OUVERTS).limit(1);
  doublon = a.target_ref ? doublon.eq('target_ref', a.target_ref) : doublon.is('target_ref', null);
  const deja = verifier(await doublon, 'action') as any[];
  if (deja?.[0]) return { id: deja[0].id, nouvelle: false };

  const cree = verifier(await growthDb().from('actions').insert({
    boutique_id: boutique,
    opportunity_id: a.opportunity_id ?? null,
    engine: a.engine, action_type: a.action_type, target_ref: a.target_ref ?? null,
    title: a.title, rationale: a.rationale, objective: a.objective, kpi: a.kpi ?? null,
    baseline_value: a.baseline_value ?? null, expected_effect: a.expected_effect ?? null,
    min_effect: a.min_effect ?? null, measure_window_days: a.measure_window_days ?? null,
    measure_method: a.measure_method ?? null, control_ref: a.control_ref ?? null,
    estimated_cost_eur: a.estimated_cost_eur, budget_id: a.budget_id ?? null,
    risk: a.risk, confidence: a.confidence, reversible: a.reversible,
    requires_sources: a.requires_sources ?? [], expected_result: a.expected_result,
    payload: a.payload, proposed_by: acteur, status: 'proposed', simulated: true,
  }).select('id').single(), 'action') as any;

  if (a.opportunity_id) {
    verifier(await growthDb().from('opportunities').update({ status: 'converted', updated_at: new Date().toISOString() })
      .eq('id', a.opportunity_id).in('status', ['new', 'queued']), 'opportunité');
  }
  await journaliser({ boutique, action_id: cree.id, actor: acteur, event: 'proposed', details: { action_type: a.action_type, risque: a.risk } });
  return { id: cree.id, nouvelle: true };
}

const EVENEMENT: Partial<Record<StatutAction, Parameters<typeof journaliser>[0]['event']>> = {
  approved: 'approved', rejected: 'rejected', scheduled: 'scheduled', done: 'executed',
  failed: 'failed', rolled_back: 'rolled_back', expired: 'expired', closed: 'decided',
};

/**
 * Change le statut d'une action si la transition est permise. La mise à
 * jour est conditionnée au statut lu (concurrence optimiste) : deux
 * passages simultanés ne peuvent pas exécuter deux fois la même action.
 */
export async function changerStatut(
  boutique: string, id: string, vers: StatutAction, acteur: Acteur,
  details: Record<string, unknown> = {}, champs: Record<string, unknown> = {},
): Promise<boolean> {
  const lue = verifier(await growthDb().from('actions').select('status')
    .eq('boutique_id', boutique).eq('id', id).single(), 'action') as any;
  const de = lue.status as StatutAction;
  if (!transitionPermise(de, vers)) throw new Error(`Transition interdite : ${de} → ${vers}`);
  const maj = verifier(await growthDb().from('actions').update({ ...champs, status: vers })
    .eq('boutique_id', boutique).eq('id', id).eq('status', de).select('id'), 'action') as any[];
  if (!maj?.length) return false; // quelqu'un d'autre l'a déjà fait passer
  const evenement = EVENEMENT[vers];
  if (evenement) await journaliser({ boutique, action_id: id, actor: acteur, event: evenement, details: { de, vers, ...details } });
  return true;
}

export async function approuverAction(boutique: string, id: string, admin: string, commentaire?: string) {
  return changerStatut(boutique, id, 'approved', `admin:${admin}`, { commentaire: commentaire ?? null },
    { approved_by: admin, approved_at: new Date().toISOString() });
}

export async function rejeterAction(boutique: string, id: string, admin: string, motif: string) {
  if (!motif?.trim()) throw new Error('Motif de refus obligatoire');
  return changerStatut(boutique, id, 'rejected', `admin:${admin}`, { motif },
    { decision: 'arrêter', decided_at: new Date().toISOString(), decided_by: admin });
}
