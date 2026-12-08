import { supabaseAdmin } from '@/lib/supabase';
import { ouvrirAlerte, resoudreAlerte } from '../sources';
import type { Tache } from '../types';

/* ═══════════════════════════════════════════════════════════════
   ENTRETIEN DE LA MESURE DES PANIERS (orc.paniers_entretien)

   Un appel par jour à paniers_mesure_entretien_v1 (migration
   20261207010000_paniers_mesure), qui applique les durées validées par le
   titulaire le 6/12, même sans trafic :
   - paniers sans activité depuis 30 jours comptés abandonnés, puis effacés ;
   - cumuls journaliers recalculés sur 40 jours ;
   - compteurs horaires au-delà de 25 mois et cumuls au-delà de 10 ans purgés ;
   - détail sous consentement (live_carts) au-delà de 7 jours purgé (même
     règle que chaque écriture de la vitrine) ;
   - heures anormales (envois forgés possibles) signalées dans
     system_events, et ici en alerte Growth.
   Puis paniers_op_purger_v1 : paniers en direct au-delà de 7 jours ou d'une
   base que PANIERS_OP_MODE n'autorise plus, effacés ; envois refusés par les
   plafonds sur 24 h (system_events) remontés en alerte Growth.
   Aucune donnée ne sort de la base ; aucune IA ; aucun coût.
   ═══════════════════════════════════════════════════════════════ */

const ALERTE = 'paniers_mesure_anomalie';
const nombre = (v: unknown) => Number(v) || 0;
const fonctionAbsente = (error: { code?: string; message?: string }, nom: string) =>
  error.code === 'PGRST202' || (error.code === '42883' && new RegExp(nom).test(error.message || ''));

/* Paniers en direct (migration 20261207050000_paniers_operationnels) : 7 jours
   après la dernière modification (réglable de 1 à 7 jours depuis 20261208200000,
   table paniers_op_reglages, lue par la base à chaque purge), et effacement de toute base que
   PANIERS_OP_MODE n'autorise plus (variable absente = voie fermée = tout est
   effacé). Même règle que /api/paniers/live et /api/admin/paniers. */
function basesOperationnelles(): string[] {
  const mode = String(process.env.PANIERS_OP_MODE || '').trim().toLowerCase();
  return mode === 'tous' ? ['accord', 'sans_accord'] : mode === 'accord' ? ['accord'] : [];
}

async function purgerPaniersDirect(): Promise<number | null> {
  const { data, error } = await supabaseAdmin.rpc('paniers_op_purger_v1', { p_boutique: null, p_bases: basesOperationnelles() });
  if (error) {
    if (fonctionAbsente(error, 'paniers_op_purger_v1')) return null;  // voie pas encore installée
    throw new Error(`Entretien des paniers en direct : ${error.message}`);
  }
  return nombre(data);
}

/* Chaque passage de la purge est journalisé dans system_events (fiche du
   titulaire du 8/12, « Paniers en cours ») : nombre de paniers effacés et
   bases autorisées, jamais un identifiant ni un contenu de panier. Ligne
   d'information, marquée résolue (ce n'est pas une erreur). Un journal
   indisponible ne bloque pas l'entretien. La durée appliquée (1 à 7 jours,
   paniers_op_reglages) est relue par la base elle-même à chaque purge. */
async function journaliserPurge(purges: number, maintenant: Date): Promise<void> {
  try {
    await supabaseAdmin.from('system_events').insert({
      level: 'info', source: 'paniers-op-purge', resolved: true, resolved_at: maintenant.toISOString(),
      message: `Paniers en cours : purge quotidienne, ${purges} panier(s) effacé(s)`,
      context: { purges, bases: basesOperationnelles(), portee: 'toutes les boutiques' },
      fingerprint: 'paniers-op-purge-' + maintenant.toISOString().slice(0, 10),
    });
  } catch { /* journal indisponible : l'entretien continue */ }
}

/* Refus « plafond » de la voie opérationnelle sur les dernières 24 h : une ligne
   par heure et par boutique dans system_events (paniers_op_noter_plafond_v1),
   sans identifiant de panier. Des refus veulent dire que de vrais paniers
   peuvent manquer à l'écran (envois forgés possibles) : alerte Growth.
   Journal illisible : null, ni alerte inventée ni entretien bloqué. */
const ALERTE_OP = 'paniers_op_plafond';
async function refusPaniersDirect(boutique: string, maintenant: Date): Promise<number | null> {
  const depuis = new Date(maintenant.getTime() - 24 * 3_600_000).toISOString();
  const { data, error } = await supabaseAdmin.from('system_events').select('context')
    .eq('source', 'paniers-op').gte('created_at', depuis).limit(200);
  if (error) return null;
  return (Array.isArray(data) ? data : [])
    .filter((e: any) => e?.context?.boutique === boutique)
    .reduce((s: number, e: any) => s + nombre(e?.context?.refus), 0);
}

const entretien: Tache = async ({ boutique, maintenant }) => {
  const { data, error } = await supabaseAdmin.rpc('paniers_mesure_entretien_v1');
  // Migration P1 pas encore appliquée : rien à entretenir. Seule la fonction
  // elle-même absente compte ; une table absente À L'INTÉRIEUR de la fonction
  // (42P01) est une vraie panne et doit se voir (contre-audit Conversion).
  if (error && !fonctionAbsente(error, 'paniers_mesure_entretien_v1')) {
    throw new Error(`Entretien des paniers : ${error.message}`);
  }
  // La durée des paniers en direct s'applique même sans la mesure P1 (compteur absent si la voie n'est pas installée).
  const purge = await purgerPaniersDirect();
  const direct: Record<string, number> = purge === null ? {} : { paniers_direct_purges: purge };
  if (purge !== null) {
    await journaliserPurge(purge, maintenant instanceof Date ? maintenant : new Date());
    const refus = await refusPaniersDirect(boutique, maintenant instanceof Date ? maintenant : new Date());
    if (refus !== null) {
      direct.paniers_direct_refus = refus;
      if (refus > 0) {
        await ouvrirAlerte(boutique, {
          severity: 'attention', source: 'ORC', dedupe_key: ALERTE_OP,
          message: `Paniers en direct : ${refus} envoi(s) refusé(s) par les plafonds sur les dernières 24 h (envois forgés possibles). De vrais paniers peuvent manquer à l'écran ; les ventes ne sont pas touchées. Détail dans le journal des événements.`,
        });
      } else {
        await resoudreAlerte(boutique, ALERTE_OP);
      }
    }
  }
  if (error) {
    return { statut: 'ignoré', message: 'Mesure des paniers non installée', compteurs: direct };
  }
  const r = (data || {}) as Record<string, any>;
  const anormales = Array.isArray(r.heures_anormales) ? r.heures_anormales : [];
  const miennes = anormales.filter(h => h?.boutique === boutique);
  if (miennes.length) {
    await ouvrirAlerte(boutique, {
      severity: 'attention', source: 'ORC', dedupe_key: ALERTE,
      message: `Mesure des paniers : ${miennes.length} heure(s) anormale(s) sur les dernières 24 h (envois forgés possibles). Les plafonds en base limitent l'effet ; détail dans le journal des événements.`,
    });
  } else {
    await resoudreAlerte(boutique, ALERTE);
  }
  return {
    statut: 'ok',
    compteurs: {
      expires: nombre(r.expires), jours_recalcules: nombre(r.jours_recalcules), heures_purgees: nombre(r.heures_purgees),
      jours_purges: nombre(r.jours_purges), detail_consentement_purge: nombre(r.detail_consentement_purge),
      heures_anormales: miennes.length, ...direct,
    },
  };
};

export const TACHES_PANIERS: Record<string, Tache> = {
  'orc.paniers_entretien': entretien,
};
