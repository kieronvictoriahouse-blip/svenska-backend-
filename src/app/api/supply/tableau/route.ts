import { NextRequest } from 'next/server';
import { estReponse, garde, reponse } from '@/lib/supply/api';
import { REGLE_VERSION } from '@/lib/supply/commun';
import { supplyDb, toutLire, verifier } from '@/lib/supply/db';
import { TACHES_SUPPLY, validerTaches } from '@/lib/supply/interfaces/orchestrateur';
import { verifierRegistre } from '@/lib/supply/taches';

export const dynamic = 'force-dynamic';

/* Vue d'ensemble du moteur Supply pour le back-office : lecture seule du
   schéma supply. Agrégats et références uniquement. */
export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const b = g.boutique;
  try {
    const [sources, parametres, faits, anomalies, tresorerie, dispo, scenarios, propositions, hypotheses, rapport] = await Promise.all([
      supplyDb().from('sources').select('code, systeme, etat, fiabilite_defaut').eq('boutique_id', b).order('code'),
      supplyDb().from('parametres').select('cle, valeur').eq('boutique_id', b).order('cle'),
      supplyDb().from('faits').select('id, domaine, cle, montant_minor, quantite, statut, fiabilite, source, periode_debut, periode_fin, detail, maj_le')
        .eq('boutique_id', b).eq('regle_version', REGLE_VERSION).order('domaine').order('cle'),
      supplyDb().from('anomalies').select('id, cle, type, gravite, objet, montant_minor, preuve, etat, explication, vue_premiere, vue_derniere')
        .eq('boutique_id', b).in('etat', ['ouverte', 'expliquee']).order('vue_derniere', { ascending: false }).limit(200),
      supplyDb().from('tresorerie_instantanes').select('*').eq('boutique_id', b).order('au', { ascending: false }).limit(1),
      toutLire((de, a) => supplyDb().from('disponibilite').select('product_id, debut, fin, etat, jours').eq('boutique_id', b).order('product_id').order('debut').range(de, a), 'disponibilité'),
      supplyDb().from('scenarios_demande').select('product_id, horizon_j, prudent, central, optimiste, confiance, censure').eq('boutique_id', b).eq('horizon_j', 30).order('central', { ascending: false }).limit(60),
      supplyDb().from('propositions_achat').select('id, calcule_le, statut, budget_minor, depense_minor, motif, decide_par, decide_le').eq('boutique_id', b).order('id', { ascending: false }).limit(10),
      supplyDb().from('hypotheses_fiscales').select('*').order('cle'),
      supplyDb().from('rapports').select('jour, bloc').eq('boutique_id', b).order('jour', { ascending: false }).limit(1),
    ]);
    for (const [r, n] of [[sources, 'sources'], [parametres, 'paramètres'], [faits, 'faits'], [anomalies, 'anomalies'], [tresorerie, 'trésorerie'],
      [scenarios, 'scénarios'], [propositions, 'propositions'], [hypotheses, 'hypothèses'], [rapport, 'rapport']] as const) verifier(r as any, n);

    // Disponibilité : état actuel par produit et jours par état sur 90 jours.
    const actuel: Record<string, string> = {};
    const jours: Record<string, number> = { available: 0, out_of_stock: 0, not_listed: 0, unknown: 0 };
    const depuis = new Date(Date.now() - 89 * 86_400_000).toISOString().slice(0, 10);
    for (const i of dispo as any[]) {
      actuel[i.product_id] = i.etat;
      if (i.fin >= depuis) {
        const d0 = i.debut > depuis ? i.debut : depuis;
        jours[i.etat] += Math.round((Date.parse(i.fin) - Date.parse(d0)) / 86_400_000) + 1;
      }
    }
    const etatsActuels: Record<string, number> = {};
    for (const e of Object.values(actuel)) etatsActuels[e] = (etatsActuels[e] || 0) + 1;

    // Noms des produits cités (scénarios), lus dans le catalogue.
    const ids = Array.from(new Set((scenarios.data || []).map((s: any) => s.product_id)));
    const noms: Record<string, string> = {};
    if (ids.length) {
      const { supabaseAdmin } = await import('@/lib/supabase');
      const { data } = await supabaseAdmin.from('products').select('id, name_fr, stock').in('id', ids);
      for (const p of data || []) noms[(p as any).id] = (p as any).name_fr;
    }

    return reponse({
      boutique: b,
      sources: sources.data, parametres: parametres.data, faits: faits.data, anomalies: anomalies.data,
      tresorerie: (tresorerie.data || [])[0] || null,
      disponibilite: { etatsActuels, jours90: jours, produits: Object.keys(actuel).length },
      scenarios: (scenarios.data || []).map((s: any) => ({ ...s, nom: noms[s.product_id] || s.product_id })),
      propositions: propositions.data, hypotheses: hypotheses.data, rapport: (rapport.data || [])[0] || null,
      taches: TACHES_SUPPLY, controles: [...validerTaches(), ...verifierRegistre()],
    });
  } catch (e: any) {
    // Schéma supply absent (migrations non appliquées) ou non exposé : le dire, sans planter l'écran.
    return reponse({ error: String(e?.message || e), indisponible: true }, 503);
  }
}
