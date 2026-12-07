import { growthDb, verifier } from '../db';
import { lireReglages, nombre } from '../config';
import { tacheDue } from '../cadence';
import { chargerEtatGarde } from '../etat-garde';
import { ouvrirAlerte, resoudreAlerte } from '../sources';
import type { Tache } from '../types';

/* ═══════════════════════════════════════════════════════════════
   orc.sante_infra — SANTÉ DE L'INFRASTRUCTURE, CHAQUE JOUR

   Lecture seule (growth.sante_infra_v1 et growth.jobs). Chaque contrôle
   ouvre une alerte quand il échoue et la referme quand il repasse :
     · infra.rls : table ouverte à anon/authenticated sans RLS (critique) ;
     · infra.taille_db : base au-delà de 80 % de son plafond ;
     · infra.sauvegarde : aucune sauvegarde écrite depuis 26 h, ou un
       échec plus récent que la dernière réussite (critique) ;
     · infra.job_erreur:<code> : dernière exécution en erreur ;
     · infra.job_retard:<code> : tâche due depuis plus de 26 h et jamais
       jouée (créneaux du cron manqués), moteur actif seulement.
   Les erreurs du site (Stripe, e-mails, transporteurs) remontent déjà à
   Sentry et dans system_events : cette tâche n'y touche pas.
   ═══════════════════════════════════════════════════════════════ */

const H = 3_600_000;

type Controle = { cle: string; ko: boolean; severity: 'attention' | 'critique'; message: string };

export function controlesInfra(
  r: any,
  jobs: Array<{ code: string; engine: string; cadence: string; last_run_at: string | null; last_status: string | null; cursor?: unknown }>,
  moteursActifs: Set<string>,
  reglages: Record<string, any>,
  maintenant: Date,
): Controle[] {
  const out: Controle[] = [];
  const exposees: string[] = Array.isArray(r?.exposees_sans_rls) ? r.exposees_sans_rls : [];
  out.push({
    cle: 'infra.rls', ko: exposees.length > 0, severity: 'critique',
    message: `Tables ouvertes au public sans RLS : ${exposees.slice(0, 10).join(', ')}${exposees.length > 10 ? '…' : ''}`,
  });

  const plafond = nombre(reglages, 'infra.db_plafond_mo', 500);
  const taille = Number(r?.taille_mo) || 0;
  out.push({
    cle: 'infra.taille_db', ko: taille >= plafond * nombre(reglages, 'infra.seuil_taille', 0.8), severity: 'attention',
    message: `Base à ${taille} Mo sur ${plafond} Mo : purger ou changer d'offre avant le blocage.`,
  });

  const maxH = nombre(reglages, 'infra.sauvegarde_max_heures', 26);
  const ok = r?.sauvegarde_ok_le ? Date.parse(r.sauvegarde_ok_le) : NaN;
  const ko = r?.sauvegarde_echec_le ? Date.parse(r.sauvegarde_echec_le) : NaN;
  const sansReussite = !Number.isFinite(ok) || maintenant.getTime() - ok > maxH * H;
  const echecRecent = Number.isFinite(ko) && (!Number.isFinite(ok) || ko > ok);
  out.push({
    cle: 'infra.sauvegarde', ko: sansReussite || echecRecent, severity: 'critique',
    message: echecRecent
      ? 'La dernière sauvegarde a échoué (voir system_events, source « sauvegarde »).'
      : `Aucune sauvegarde écrite depuis plus de ${maxH} h.`,
  });

  const ilYa26h = new Date(maintenant.getTime() - 26 * H);
  for (const j of jobs) {
    if (!moteursActifs.has(j.engine)) continue;
    out.push({
      cle: `infra.job_erreur:${j.code}`, ko: j.last_status === 'erreur', severity: 'attention',
      message: `La tâche ${j.code} a échoué à sa dernière exécution.`,
    });
    /* Due il y a 26 h déjà (et donc jamais rattrapée depuis) : les créneaux du cron sont manqués.
       Le curseur d'une tâche partielle n'entre pas en compte : elle a tourné. */
    out.push({
      cle: `infra.job_retard:${j.code}`, ko: tacheDue(j.cadence, j.last_run_at, ilYa26h), severity: 'attention',
      message: `La tâche ${j.code} n'a pas tourné à son échéance (dernier passage : ${j.last_run_at ? j.last_run_at.slice(0, 16).replace('T', ' ') : 'jamais'}).`,
    });
  }
  return out;
}

const santeInfra: Tache = async ({ boutique, maintenant }) => {
  const r = verifier(await growthDb().rpc('sante_infra_v1'), 'santé') as any;
  const reglages = await lireReglages(boutique);
  const etat = await chargerEtatGarde(boutique, maintenant);
  const jobs = verifier(await growthDb().from('jobs').select('code, engine, cadence, last_run_at, last_status, cursor')
    .eq('boutique_id', boutique).eq('enabled', true), 'tâches') as any[];
  const actifs = new Set(etat.moteurs.filter(m => m.enabled).map(m => m.code));

  const controles = controlesInfra(r, (jobs || []).filter(j => j.code !== 'orc.sante_infra'), actifs, reglages, maintenant);
  let alertes = 0;
  for (const c of controles) {
    if (c.ko) {
      alertes += 1;
      await ouvrirAlerte(boutique, { severity: c.severity, source: 'ORC', dedupe_key: c.cle, message: c.message.slice(0, 500) });
    } else {
      await resoudreAlerte(boutique, c.cle);
    }
  }
  return {
    statut: 'ok',
    message: `${alertes} alerte(s) ; base ${r?.taille_mo ?? '?'} Mo ; ${r?.sans_rls ?? '?'} table(s) sans RLS, ${(r?.exposees_sans_rls || []).length} exposée(s) ; ${(r?.definer_anon || []).length} fonction(s) definer ouvertes à anon`,
    compteurs: {
      alertes, controles: controles.length, taille_mo: Number(r?.taille_mo) || 0,
      exposees_sans_rls: (r?.exposees_sans_rls || []).length, definer_anon: (r?.definer_anon || []).length,
    },
  };
};

export const TACHES_INFRA: Record<string, Tache> = {
  'orc.sante_infra': santeInfra,
};
