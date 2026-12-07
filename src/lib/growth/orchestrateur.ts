import { growthDb, verifier } from './db';
import { lireReglages, modeGlobal, nombre } from './config';
import { tacheDue } from './cadence';
import { chargerEtatGarde } from './etat-garde';
import { sourceFraiche } from './garde';
import { journaliser } from './journal';
import { TACHES } from './jobs';
import { logSystemEvent } from '@/lib/system-events';
import type { Tache } from './types';

/* ═══════════════════════════════════════════════════════════════
   ORCHESTRATEUR

   Un cron (/api/cron/growth) à trois créneaux par jour : 5 h 30, 6 h 30
   et 7 h 30 UTC. Chaque passage parcourt les tâches dues par priorité,
   dans un budget de temps de 250 s : ce qui ne tient pas reprend au
   créneau suivant (une tâche quotidienne déjà jouée n'est plus due ; une
   tâche partielle reprend grâce au curseur). Les deux créneaux suivants ne
   font donc rien quand le premier a tout terminé. Chaque tâche prend un
   verrou en base, si bien que deux passages simultanés ne la jouent pas
   deux fois.

   L'arrêt général suspend tout, observation comprise. Un moteur
   désactivé ou arrêté ne fait rien tourner. Une tâche qui dépend d'une
   source absente ou périmée est sautée (statut « ignoré »).
   ═══════════════════════════════════════════════════════════════ */

export type BilanPassage = {
  boutique: string;
  mode: 'simulation' | 'production';
  arretGeneral: boolean;
  taches: Array<{ code: string; statut: string; ms: number; message?: string; compteurs?: Record<string, number> }>;
  restantes: string[];
};

const MARGE_MS = 10_000;

/* Simulation d'une TÂCHE : elle suit le seul réglage du moteur. Une tâche
   calcule dans les tables de son moteur (ex. Supply : schéma supply) et
   n'agit pas au-dehors. Les ACTIONS externes (publication, prix, envoi,
   dépense) restent sous double verrou dans garde.ts : GROWTH_MODE=production
   ET moteur hors simulation. Réglage absent : simulation. */
export function simulationDeTache(moteur: { simulation?: boolean | null }): boolean {
  return moteur.simulation !== false;
}

export async function passage(boutique: string, opts: { maintenant?: Date; budgetMs?: number; taches?: Record<string, Tache> } = {}): Promise<BilanPassage> {
  const debut = Date.now();
  const maintenant = opts.maintenant ?? new Date();
  const registre = opts.taches ?? TACHES;
  const reglages = await lireReglages(boutique);
  const budgetMs = opts.budgetMs ?? nombre(reglages, 'orchestrateur.budget_ms', 250_000);
  const echeanceGlobale = debut + budgetMs;

  const etat = await chargerEtatGarde(boutique, maintenant);
  const bilan: BilanPassage = { boutique, mode: modeGlobal(), arretGeneral: false, taches: [], restantes: [] };
  if (etat.arrets.some(a => a.active && a.scope === 'global')) {
    bilan.arretGeneral = true;
    return bilan;
  }

  const jobs = verifier(await growthDb().from('jobs').select('*')
    .eq('boutique_id', boutique).eq('enabled', true).order('priority').order('code'), 'tâches') as any[];

  for (const job of jobs || []) {
    if (!tacheDue(job.cadence, job.last_run_at, maintenant, job.cursor)) continue;
    const restant = echeanceGlobale - Date.now();
    if (restant < MARGE_MS) { bilan.restantes.push(job.code); continue; }

    const moteur = etat.moteurs.find(m => m.code === job.engine);
    const arrete = etat.arrets.some(a => a.active && a.scope === `engine:${job.engine}`);
    if (!moteur?.enabled || arrete) continue;

    const t0 = Date.now();
    const fin = async (statut: 'ok' | 'partiel' | 'ignoré' | 'erreur', message?: string, cursor?: unknown, compteurs?: Record<string, number>) => {
      const ms = Date.now() - t0;
      verifier(await growthDb().from('jobs').update({
        last_run_at: new Date().toISOString(), last_status: statut, last_message: message?.slice(0, 500) ?? null,
        last_duration_ms: ms, cursor: statut === 'partiel' ? (cursor ?? null) : null, lock_until: null,
      }).eq('boutique_id', boutique).eq('code', job.code), 'tâche');
      bilan.taches.push({ code: job.code, statut, ms, message, compteurs });
    };

    const manquante = (job.requires_sources as string[] || []).find(s => sourceFraiche(etat, s, maintenant) !== 'ok');
    if (manquante) { await fin('ignoré', `Source ${manquante} absente ou périmée`); continue; }

    const tache = registre[job.code];
    if (!tache) { await fin('ignoré', 'Aucune tâche enregistrée pour ce code'); continue; }

    const verrou = verifier(await growthDb().rpc('prendre_verrou', {
      p_boutique: boutique, p_job: job.code, p_secondes: Math.ceil(restant / 1000) + 30,
    }), 'verrou');
    if (!verrou) continue; // un autre passage la joue déjà

    try {
      const r = await tache({
        boutique, maintenant, echeance: echeanceGlobale - MARGE_MS, cursor: job.cursor ?? null,
        simulation: simulationDeTache(moteur),
      });
      await fin(r.statut, r.message, r.cursor, r.compteurs);
    } catch (e: any) {
      const message = String(e?.message || e);
      await fin('erreur', message);
      await journaliser({ boutique, event: 'job_failed', actor: `job:${job.code}`, details: { erreur: message.slice(0, 500) } }).catch(() => {});
      await logSystemEvent({ level: 'error', source: 'growth', message: `Tâche ${job.code} en échec`, context: { erreur: message.slice(0, 500) } });
    }
  }
  return bilan;
}

/** Boutiques qui ont au moins un moteur actif. */
export async function boutiquesActives(): Promise<string[]> {
  const lignes = verifier(await growthDb().from('engines').select('boutique_id').eq('enabled', true), 'moteurs') as any[];
  return Array.from(new Set((lignes || []).map(l => l.boutique_id as string)));
}
