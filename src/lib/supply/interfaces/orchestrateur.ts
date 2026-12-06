/* ═══════════════════════════════════════════════════════════════
   INTERFACE AVEC L'ORCHESTRATEUR COMMUN (Growth)

   Supply ne crée ni cron ni registre parallèle. L'orchestrateur est
   celui de Growth : table growth.jobs (code, engine, cadence, priority)
   et registre lib/growth/jobs/index.ts (« chaque moteur ajoute UNE
   ligne d'import et UNE ligne d'étalement »). Supply fournit :
   · TACHES_SUPPLY : la déclaration (cadence au format de growth.jobs,
     moteur « SUP », priorités 400–499, après PIE 300–330) ;
   · lib/supply/taches/index.ts : les fonctions au type Tache de Growth ;
   · lignesJobsGrowth() : les lignes à insérer dans growth.jobs, par la
     migration de Growth, au moment qu'elle choisira.
   Tant que Growth ne les a pas branchées, rien n'est planifié : les
   tâches restent exécutables à la main depuis le back-office.

   Chaque tâche est idempotente : deux exécutions de suite donnent le
   même état (upsert par clé, anomalies par clé stable).
   ═══════════════════════════════════════════════════════════════ */

export type TacheSupply = {
  code: string;
  module: 'S00' | 'S01' | 'S02' | 'S03' | 'S04' | 'S06' | 'S07' | 'S10' | 'S11' | 'S13';
  /** Format de growth.jobs.cadence : daily, weekly:1..7, monthly:1..28. */
  cadence: string;
  priorite: number;
  dureeMaxSecondes: number;
  utiliseIA: boolean;
  description: string;
};

export const MOTEUR_SUPPLY = 'SUP';

export const TACHES_SUPPLY: TacheSupply[] = [
  { code: 'supply.stripe_lecture', module: 'S10', cadence: 'daily', priorite: 400, dureeMaxSecondes: 120, utiliseIA: false, description: 'Lit les mouvements Stripe récents, les classe et les rapproche des ventes' },
  { code: 'supply.prix_fournisseurs', module: 'S04', cadence: 'daily', priorite: 405, dureeMaxSecondes: 60, utiliseIA: false, description: 'Historique des prix en couronnes : tickets validés et relevés de l’assistant d’achat' },
  { code: 'supply.disponibilite', module: 'S01', cadence: 'daily', priorite: 410, dureeMaxSecondes: 120, utiliseIA: false, description: 'Intervalles de disponibilité et écoulement des lots' },
  { code: 'supply.scenarios_demande', module: 'S02', cadence: 'daily', priorite: 420, dureeMaxSecondes: 120, utiliseIA: false, description: 'Scénarios de demande 7–90 jours sur la prévision PIE' },
  { code: 'supply.economie_lignes', module: 'S06', cadence: 'daily', priorite: 425, dureeMaxSecondes: 120, utiliseIA: false, description: 'Contribution par ligne de vente (calcul C06 de Conversion), 400 jours' },
  { code: 'supply.faits_et_anomalies', module: 'S00', cadence: 'daily', priorite: 430, dureeMaxSecondes: 120, utiliseIA: false, description: 'Faits financiers et anomalies' },
  { code: 'supply.rapprochement_compta', module: 'S10', cadence: 'daily', priorite: 435, dureeMaxSecondes: 60, utiliseIA: false, description: 'Banque et comptabilité importées : soldes, attente, transit Stripe, doublons, justificatifs manquants' },
  { code: 'supply.tresorerie', module: 'S07', cadence: 'daily', priorite: 440, dureeMaxSecondes: 60, utiliseIA: false, description: 'Disponible prudent et projection 7/30/60/90 jours' },
  { code: 'supply.bloc_rapport_matin', module: 'S13', cadence: 'daily', priorite: 490, dureeMaxSecondes: 60, utiliseIA: false, description: 'Bloc Supply du rapport du matin (agrégats)' },
  { code: 'supply.erreurs_prevision', module: 'S02', cadence: 'weekly:1', priorite: 450, dureeMaxSecondes: 120, utiliseIA: false, description: 'Prévision de la semaine figée, réel de la semaine écoulée, WAPE et biais' },
];

/** Lignes growth.jobs à faire insérer par Growth (aucune écriture de Supply dans le schéma growth). */
export function lignesJobsGrowth(boutique = 'sc') {
  return TACHES_SUPPLY.map(t => ({ boutique_id: boutique, code: t.code, engine: MOTEUR_SUPPLY, cadence: t.cadence, priority: t.priorite }));
}

export function validerTaches(taches: TacheSupply[] = TACHES_SUPPLY): string[] {
  const erreurs: string[] = [];
  const vus = new Set<string>();
  const prios = new Set<number>();
  for (const t of taches) {
    if (!/^supply\.[a-z_]{3,40}$/.test(t.code)) erreurs.push(t.code + ' : code invalide');
    if (vus.has(t.code)) erreurs.push(t.code + ' : doublon');
    vus.add(t.code);
    if (!/^(daily|weekly:[1-7]|monthly:([1-9]|1[0-9]|2[0-8]))$/.test(t.cadence)) erreurs.push(t.code + ' : cadence hors format growth.jobs');
    if (!(t.priorite >= 400 && t.priorite <= 499)) erreurs.push(t.code + ' : priorité hors plage Supply 400–499');
    if (prios.has(t.priorite)) erreurs.push(t.code + ' : priorité en double');
    prios.add(t.priorite);
    if (!(t.dureeMaxSecondes > 0 && t.dureeMaxSecondes <= 300)) erreurs.push(t.code + ' : durée maximale hors bornes (Vercel)');
    if (t.utiliseIA) erreurs.push(t.code + ' : aucune tâche Supply ne dépend de l’IA');
  }
  return erreurs;
}
