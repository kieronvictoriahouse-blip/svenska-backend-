import { supabaseAdmin } from '@/lib/supabase';
import { growthDb, verifier } from '../db';
import { lireReglages } from '../config';
import { proposerOpportunite } from '../file';
import { analyser, type ResultatPie } from '../moteurs/pie/analyse';
import { reglagesPie, type ReglagesPie } from '../moteurs/pie/commun';
import { chargerDonneesPie } from '../moteurs/pie/donnees';
import { lignesAffinites, lignesPertes, lignesPrevisions, lignesScores, listeReassort, opportunitesRupture } from '../moteurs/pie/sorties';
import type { ContexteTache, ResultatTache, Tache } from '../types';

/* ═══════════════════════════════════════════════════════════════
   TÂCHES DU MOTEUR PIE (Product Intelligence)

   - pie.previsions (quotidienne) : prévisions, couvertures, ventes
     perdues ; propose au plus quelques opportunités de rupture.
   - pie.scores (quotidienne) : score d'opportunité produit.
   - pie.reassort (quotidienne) : liste de la prochaine tournée.
   - pie.affinites (hebdomadaire) : produits achetés ensemble.

   Rien ne sort du schéma growth : aucune commande fournisseur, aucune
   action exécutable, aucune écriture dans une table publique. Les
   calculs sont en mémoire (une centaine de produits) ; une tâche qui
   dépasse l'échéance rend la main avant d'écrire et reprend au passage
   suivant (écritures idempotentes par jour).
   ═══════════════════════════════════════════════════════════════ */

const LOT = 500;

async function inserer(table: string, lignes: any[], contexte: string, conflit?: string) {
  for (let i = 0; i < lignes.length; i += LOT) {
    const tranche = lignes.slice(i, i + LOT);
    const q = conflit ? growthDb().from(table).upsert(tranche, { onConflict: conflit }) : growthDb().from(table).insert(tranche);
    verifier(await q, contexte);
  }
}

async function preparer(ctx: ContexteTache): Promise<{ r: ReglagesPie; reglages: Record<string, any>; res: ResultatPie } | ResultatTache> {
  const reglages = await lireReglages(ctx.boutique);
  const r = reglagesPie(reglages);
  const donnees = await chargerDonneesPie(ctx.boutique, ctx.maintenant);
  if (Date.now() > ctx.echeance) return { statut: 'partiel', message: 'Temps écoulé après la lecture', cursor: { reprise: true } };
  return { r, reglages, res: analyser(donnees, r) };
}

const estResultat = (x: any): x is ResultatTache => x && typeof x.statut === 'string';

const previsions: Tache = async (ctx) => {
  const p = await preparer(ctx);
  if (estResultat(p)) return p;
  const { r, reglages, res } = p;
  await inserer('demand_forecasts', lignesPrevisions(res, ctx.boutique), 'prévisions', 'boutique_id,computed_on,product_id');
  // Les épisodes d'un jour se recalculent en entier : on remplace ceux du jour.
  verifier(await growthDb().from('lost_sales').delete().eq('boutique_id', ctx.boutique).eq('computed_on', res.aujourdhui), 'ventes perdues');
  const pertes = lignesPertes(res, ctx.boutique, r);
  await inserer('lost_sales', pertes, 'ventes perdues');
  if (Date.now() > ctx.echeance) return { statut: 'partiel', message: 'Temps écoulé avant les opportunités', cursor: { reprise: true } };
  let opportunites = 0;
  for (const o of opportunitesRupture(res, r)) {
    await proposerOpportunite(ctx.boutique, o, reglages);
    opportunites += 1;
  }
  return { statut: 'ok', compteurs: { produits: res.produits.length, episodes: pertes.length, opportunites } };
};

const scores: Tache = async (ctx) => {
  const p = await preparer(ctx);
  if (estResultat(p)) return p;
  const lignes = lignesScores(p.res, ctx.boutique);
  await inserer('product_scores', lignes, 'scores', 'boutique_id,computed_on,product_id');
  return { statut: 'ok', compteurs: { produits: lignes.length } };
};

const reassort: Tache = async (ctx) => {
  const p = await preparer(ctx);
  if (estResultat(p)) return p;
  const liste = listeReassort(p.res, ctx.boutique, p.r, 'auto');
  // Une liste automatique par jour : le brouillon du jour est remplacé.
  verifier(await growthDb().from('restock_lists').delete()
    .eq('boutique_id', ctx.boutique).eq('computed_on', p.res.aujourdhui).eq('origine', 'auto').eq('status', 'brouillon'), 'tournée');
  verifier(await growthDb().from('restock_lists').insert(liste), 'tournée');
  return { statut: 'ok', compteurs: { lignes: liste.nb_lignes, exclus: liste.exclus.length } };
};

const affinites: Tache = async (ctx) => {
  const p = await preparer(ctx);
  if (estResultat(p)) return p;
  // Box et produits non suivis comptent aussi : seule l'existence au catalogue est exigée.
  const vus = new Set<string>();
  for (const x of p.res.affinites) { vus.add(x.product_a); vus.add(x.product_b); }
  const lignes = lignesAffinites(p.res, ctx.boutique, p.r, await existants(Array.from(vus)));
  verifier(await growthDb().from('product_affinities').delete().eq('boutique_id', ctx.boutique).eq('computed_on', p.res.aujourdhui), 'associations');
  await inserer('product_affinities', lignes, 'associations');
  return { statut: 'ok', compteurs: { paires: lignes.length } };
};

/** Identifiants encore présents au catalogue (une ligne de commande peut viser un produit supprimé). */
async function existants(ids: string[]): Promise<Set<string>> {
  const ok = new Set<string>();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const valides = ids.filter(id => uuid.test(id));
  for (let i = 0; i < valides.length; i += 200) {
    const { data, error } = await supabaseAdmin.from('products').select('id').in('id', valides.slice(i, i + 200));
    if (error) throw new Error('catalogue : ' + error.message);
    for (const p of data || []) ok.add((p as any).id);
  }
  return ok;
}

export const TACHES_PIE: Record<string, Tache> = {
  'pie.previsions': previsions,
  'pie.scores': scores,
  'pie.reassort': reassort,
  'pie.affinites': affinites,
};
