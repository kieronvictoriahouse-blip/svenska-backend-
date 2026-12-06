import { supabaseAdmin } from '@/lib/supabase';
import { growthDb, toutLire, verifier } from '../db';
import { lireReglages } from '../config';
import { proposerOpportunite } from '../file';
import { cleContact } from '../contact-cle';
import { lignesConsentementsNewsletter, lignesOppositions, lignesTouchpoints } from '../moteurs/ret/sync';
import type { Tache } from '../types';

/* ═══════════════════════════════════════════════════════════════
   TÂCHES DU MOTEUR RET (Rétention, G05)

   - ret.sync_contacts (quotidienne) : désinscriptions, relances R1/R2
     déjà parties et inscrits à la newsletter, convertis en pseudonymes
     dans growth.* (oppositions, points de contact, preuves). Sans la
     clé commune, la tâche s'ignore : rien n'est écrit.
   - ret.analyse (hebdomadaire) : profils de réachat par produit ; propose
     des opportunités de rappel de réassort, jamais d'envoi.

   Aucun e-mail n'est envoyé par ce moteur dans G05.
   ═══════════════════════════════════════════════════════════════ */

const LOT = 500;
const FENETRE_TOUCHPOINTS_JOURS = 62;

async function upsert(table: string, lignes: any[], conflit: string, contexte: string) {
  for (let i = 0; i < lignes.length; i += LOT) {
    verifier(await growthDb().from(table).upsert(lignes.slice(i, i + LOT), { onConflict: conflit, ignoreDuplicates: true }), contexte);
  }
}

const syncContacts: Tache = async (ctx) => {
  const cle = cleContact();
  if (!cle) return { statut: 'ignoré', message: 'Clé commune CONVERSION_GROWTH_CONTACT_KEY_SECRET absente' };

  const optouts = await toutLire((de, a) => supabaseAdmin.from('email_optouts')
    .select('email, source, created_at').order('created_at', { ascending: true }).range(de, a), 'désinscriptions');
  const oppositions = lignesOppositions(cle, optouts as any[]);
  await upsert('contact_oppositions', oppositions, 'contact_key', 'oppositions');

  const depuis = new Date(ctx.maintenant.getTime() - FENETRE_TOUCHPOINTS_JOURS * 86400_000).toISOString();
  const brouillons = await toutLire((de, a) => supabaseAdmin.from('orders')
    .select('id, boutique_id, customer_email, is_test, recovery_1_sent_at, recovery_2_sent_at')
    .or(`recovery_1_sent_at.gte.${depuis},recovery_2_sent_at.gte.${depuis}`)
    .order('created_at', { ascending: true }).range(de, a), 'relances');
  const touchpoints = lignesTouchpoints(cle, brouillons as any[], ctx.boutique);
  await upsert('touchpoints', touchpoints, 'request_ref', 'points de contact');

  if (Date.now() > ctx.echeance) return { statut: 'partiel', message: 'Temps écoulé avant les preuves', cursor: { reprise: true } };
  const inscrits = await toutLire((de, a) => supabaseAdmin.from('contacts')
    .select('email, created_at, is_active')
    .or('tags.cs.{newsletter},company.eq."Inscrit newsletter"').not('email', 'is', null)
    .order('created_at', { ascending: true }).range(de, a), 'inscrits');
  const preuves = lignesConsentementsNewsletter(cle, inscrits as any[], ctx.boutique);
  await upsert('contact_consents', preuves, 'boutique_id,contact_key,consentement,preuve_ref', 'preuves');

  return { statut: 'ok', compteurs: { oppositions: oppositions.length, touchpoints: touchpoints.length, preuves: preuves.length } };
};

const analyse: Tache = async (ctx) => {
  const reglages = await lireReglages(ctx.boutique);
  const profils = verifier(await growthDb().from('v_replenishment_profiles')
    .select('product_id, reachats, intervalle_median_jours')
    .eq('boutique_id', ctx.boutique).gte('reachats', 3).order('reachats', { ascending: false }).limit(20), 'profils') as any[];
  let opportunites = 0;
  for (const p of profils) {
    await proposerOpportunite(ctx.boutique, {
      engine: 'RET', type: 'ret.rappel_reassort', subject_type: 'product', subject_ref: p.product_id,
      dedupe_key: `ret.rappel_reassort:${p.product_id}`,
      title: `Produit racheté ${p.reachats} fois, intervalle médian ${Math.round(Number(p.intervalle_median_jours))} j`,
      signals: { reachats: p.reachats, intervalle_median_jours: Number(p.intervalle_median_jours) },
      value_90d_eur: 0, confidence: 0.4, data_quality: 0.5, risk: 'R2',
    }, reglages);
    opportunites += 1;
  }
  return { statut: 'ok', compteurs: { profils: profils.length, opportunites } };
};

export const TACHES_RET: Record<string, Tache> = {
  'ret.sync_contacts': syncContacts,
  'ret.analyse': analyse,
};
