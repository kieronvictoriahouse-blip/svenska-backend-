import { growthDb, verifier } from '../db';
import { changerStatut } from '../file';
import { journaliser } from '../journal';
import { chargerEtatGarde } from '../etat-garde';
import { peutExecuter, politiqueApplicable, sourceFraiche } from '../garde';
import { ouvrirAlerte, resoudreAlerte } from '../sources';
import { EXECUTEURS } from './executeurs';
import type { ActionEnregistree, Tache } from '../types';

/* ═══════════════════════════════════════════════════════════════
   TÂCHES DE L'ORCHESTRATEUR

   - orc.fraicheur_sources : alerte quand une source configurée vieillit.
   - orc.expirer : ferme les opportunités et propositions périmées.
   - orc.executer : fait avancer les actions. Une proposition couverte
     par une politique active est approuvée au nom de la politique ;
     toute exécution passe par le garde-fou ; en simulation, rien ne
     sort du schéma growth.
   ═══════════════════════════════════════════════════════════════ */

const DUREE_PROPOSITION_JOURS = 30;

const fraicheurSources: Tache = async ({ boutique, maintenant }) => {
  const etat = await chargerEtatGarde(boutique, maintenant);
  let perimees = 0;
  for (const s of etat.sources.filter(x => x.configured)) {
    const cle = `source_perimee:${s.source}`;
    if (sourceFraiche(etat, s.source, maintenant) === 'ok') {
      await resoudreAlerte(boutique, cle);
    } else {
      perimees += 1;
      await ouvrirAlerte(boutique, {
        severity: 'attention', source: 'ORC', dedupe_key: cle,
        message: `La source ${s.source} n'a pas été relevée depuis plus de ${s.freshness_days} jours : les actions qui en dépendent sont suspendues.`,
      });
    }
  }
  return { statut: 'ok', compteurs: { sources: etat.sources.length, perimees } };
};

const expirer: Tache = async ({ boutique, maintenant }) => {
  const iso = maintenant.toISOString();
  const opp = verifier(await growthDb().from('opportunities').update({ status: 'expired', updated_at: iso })
    .eq('boutique_id', boutique).in('status', ['new', 'queued']).lt('expires_at', iso).select('id'), 'expiration') as any[];

  const limite = new Date(maintenant.getTime() - DUREE_PROPOSITION_JOURS * 86_400_000).toISOString();
  const vieilles = verifier(await growthDb().from('actions').select('id')
    .eq('boutique_id', boutique).eq('status', 'proposed').lt('created_at', limite).limit(200), 'expiration') as any[];
  let actions = 0;
  for (const a of vieilles || []) {
    if (await changerStatut(boutique, a.id, 'expired', 'job:orc.expirer', { motif: `Sans décision depuis ${DUREE_PROPOSITION_JOURS} jours` })) actions += 1;
  }
  return { statut: 'ok', compteurs: { opportunites: opp?.length || 0, actions } };
};

const executer: Tache = async ({ boutique, maintenant, echeance }) => {
  const etat = await chargerEtatGarde(boutique, maintenant);
  const compteurs = { auto_approuvees: 0, executees: 0, simulees: 0, bloquees: 0, sans_executeur: 0, echecs: 0 };

  // 1. Propositions couvertes par une politique active : approuvées au nom de la politique.
  const proposees = verifier(await growthDb().from('actions').select('id, engine, action_type')
    .eq('boutique_id', boutique).eq('status', 'proposed').order('created_at').limit(200), 'actions') as any[];
  for (const a of proposees || []) {
    const moteur = etat.moteurs.find(m => m.code === a.engine);
    const pol = politiqueApplicable(etat.politiques, a.engine, a.action_type, maintenant);
    if (!pol || !moteur || moteur.level < Math.max(3, pol.level_required)) continue;
    if (await changerStatut(boutique, a.id, 'approved', `policy:${pol.id}`, { politique: pol.id }, { policy_id: pol.id })) {
      compteurs.auto_approuvees += 1;
    }
  }

  // 2. Actions approuvées (ou programmées et échues) : garde-fou, puis exécuteur.
  const pretes = verifier(await growthDb().from('actions').select('*')
    .eq('boutique_id', boutique).in('status', ['approved', 'scheduled'])
    .order('approved_at', { ascending: true }).limit(100), 'actions') as ActionEnregistree[] & any[];

  for (const a of pretes || []) {
    if (Date.now() > echeance) return { statut: 'partiel', message: 'Temps écoulé', compteurs };
    if (a.status === 'scheduled' && a.scheduled_for && Date.parse(a.scheduled_for) > maintenant.getTime()) continue;

    const verdict = peutExecuter(etat, {
      engine: a.engine, action_type: a.action_type, risk: a.risk, reversible: a.reversible,
      estimated_cost_eur: Number(a.estimated_cost_eur) || 0, budget_id: a.budget_id,
      requires_sources: a.requires_sources || [], validee_par_humain: !!a.approved_by,
    }, maintenant);
    if (!verdict.ok) {
      compteurs.bloquees += 1;
      await journaliser({ boutique, action_id: a.id, actor: 'job:orc.executer', event: 'blocked_by_guard', details: { motif: verdict.motif, detail: verdict.detail } });
      continue;
    }

    const executeur = EXECUTEURS[a.action_type];
    if (!executeur) {
      compteurs.sans_executeur += 1;
      continue; // l'exécuteur arrive avec la PR du moteur concerné
    }

    if (!(await changerStatut(boutique, a.id, 'executing', 'job:orc.executer', { mode: verdict.mode }))) continue;
    const simulation = verdict.mode === 'simulation';
    try {
      const r = await executeur.executer(a, { simulation });
      await changerStatut(boutique, a.id, 'done', 'job:orc.executer', { mode: verdict.mode, detail: r.detail ?? null }, {
        executed_at: new Date().toISOString(), simulated: simulation,
        previous_state: r.previous_state ?? null,
      });
      if (simulation) compteurs.simulees += 1; else compteurs.executees += 1;
    } catch (e: any) {
      compteurs.echecs += 1;
      await changerStatut(boutique, a.id, 'failed', 'job:orc.executer', { erreur: String(e?.message || e).slice(0, 500) });
    }
  }
  return { statut: 'ok', compteurs };
};

export const TACHES_ORC: Record<string, Tache> = {
  'orc.fraicheur_sources': fraicheurSources,
  'orc.expirer': expirer,
  'orc.executer': executer,
};
