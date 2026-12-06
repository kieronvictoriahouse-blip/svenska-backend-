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
   Aucune donnée ne sort de la base ; aucune IA ; aucun coût.
   ═══════════════════════════════════════════════════════════════ */

const ALERTE = 'paniers_mesure_anomalie';
const nombre = (v: unknown) => Number(v) || 0;

const entretien: Tache = async ({ boutique }) => {
  const { data, error } = await supabaseAdmin.rpc('paniers_mesure_entretien_v1');
  if (error) {
    // Migration P1 pas encore appliquée : rien à entretenir. Seule la fonction
    // elle-même absente compte ; une table absente À L'INTÉRIEUR de la fonction
    // (42P01) est une vraie panne et doit se voir (contre-audit Conversion).
    if (error.code === 'PGRST202' || (error.code === '42883' && /paniers_mesure_entretien_v1/.test(error.message || ''))) {
      return { statut: 'ignoré', message: 'Mesure des paniers non installée' };
    }
    throw new Error(`Entretien des paniers : ${error.message}`);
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
      heures_anormales: miennes.length,
    },
  };
};

export const TACHES_PANIERS: Record<string, Tache> = {
  'orc.paniers_entretien': entretien,
};
