import { NextRequest } from 'next/server';
import { growthDb } from '@/lib/growth/db';
import { jourDe } from '@/lib/growth/moteurs/pie/commun';
import { estReponse, garde, reponse } from '@/lib/supply/api';
import { REGLE_VERSION } from '@/lib/supply/commun';
import { supplyDb } from '@/lib/supply/db';
import { construireDirection } from '@/lib/supply/direction/tableau';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* Tableau de bord de direction (mission du 7/12, § 9) : lecture seule,
   assemblée des faits du moteur. Une source illisible n'empêche pas la
   lecture du reste : elle est dite « manquante », jamais 0. */

const FAITS = [
  'ventes.ca.veille', 'ventes.ca.mois', 'ventes.ca.mois_precedent', 'resultat.contribution.mois', 'rentabilite.couverture_commandes',
  'tresorerie.disponible_prudent', 'tresorerie.solde_banque', 'tresorerie.solde_stripe', 'cotisations.provision',
  'achats.budget', 'achats.dettes_fournisseurs',
  'charges.achats_marchandises.mois', 'charges.frais_stripe.mois', 'charges.transport_sortant.mois', 'charges.abonnements.mois', 'charges.ia.mois', 'charges.odoo.mois',
  'stock.ruptures_imminentes', 'stock.dormants_60j', 'stock.valeur_dormante_60j', 'stock.lancements_epuises',
];

export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const maintenant = new Date();
  const [faits, tres, anomalies, prop, mie, decisions, jobs, alertes] = await Promise.all([
    supplyDb().from('faits').select('cle, montant_minor, quantite, statut, fiabilite, source, source_ref, periode_debut, periode_fin, detail, maj_le')
      .eq('boutique_id', g.boutique).eq('regle_version', REGLE_VERSION).in('cle', FAITS),
    supplyDb().from('tresorerie_instantanes').select('au, projection, manquants').eq('boutique_id', g.boutique).order('au', { ascending: false }).limit(1),
    supplyDb().from('anomalies').select('gravite, type, objet, montant_minor').eq('boutique_id', g.boutique).eq('etat', 'ouverte').limit(200),
    supplyDb().from('propositions_achat').select('id, statut, calcule_le, budget_minor, depense_minor, parametres').eq('boutique_id', g.boutique)
      .order('id', { ascending: false }).limit(1),
    growthDb().from('v_opportunites_appro_v1').select('opportunite_id, version_contrat, type, sujet, product_id, demande_niveau, confiance, marge_unitaire_estimee_eur')
      .eq('boutique_id', g.boutique).limit(200),
    supplyDb().from('decisions_opportunites').select('opportunite_id, decision').eq('boutique_id', g.boutique),
    growthDb().from('jobs').select('code, engine, enabled, last_run_at, last_status, last_message').eq('boutique_id', g.boutique),
    // Alertes ouvertes de l'orchestrateur (orc.sante_infra : RLS, sauvegarde, taille de base, tâches en échec ou en retard).
    growthDb().from('alerts').select('severity, source, message, opened_at').eq('boutique_id', g.boutique).is('resolved_at', null)
      .order('opened_at', { ascending: false }).limit(50),
  ]);
  if (faits.error) return reponse({ error: 'faits : ' + faits.error.message }, 500);
  const decision = new Map((decisions.data || []).map((d: any) => [d.opportunite_id, d.decision]));
  const direction = construireDirection({
    maintenant, auj: jourDe(maintenant),
    faits: (faits.data || []) as any[],
    tresorerie: tres.error ? null : (tres.data?.[0] as any) ?? null,
    anomalies: anomalies.error ? [] : (anomalies.data || []) as any[],
    proposition: prop.error ? null : (prop.data?.[0] as any) ?? null,
    opportunitesMie: mie.error ? null : (mie.data || []).filter((o: any) => o.version_contrat === 1)
      .map((o: any) => ({ ...o, confiance: o.confiance === null ? null : Number(o.confiance), decision: decision.get(o.opportunite_id) ?? null })),
    moteurs: jobs.error ? [] : (jobs.data || []) as any[],
    alertes: alertes.error ? [] : (alertes.data || []) as any[],
  });
  const illisibles = [tres.error && 'trésorerie', anomalies.error && 'anomalies', prop.error && 'propositions', decisions.error && 'décisions', jobs.error && 'tâches',
    alertes.error && 'alertes'].filter(Boolean);
  return reponse({ ...direction, sources_illisibles: illisibles });
}
