import { supabaseAdmin } from '@/lib/supabase';
import { growthDb, verifier } from '../../db';
import { lireReglages } from '../../config';
import { analyser } from './analyse';
import { jourDe, reglagesPie } from './commun';
import { chargerDonneesPie } from './donnees';
import { libelleMotif } from './libelles';
import { versCsv, type LigneReassort } from './optimisation';
import { agregerPertes, lignesPertes, lignesPrevisions, lignesScores, listeReassort } from './sorties';

/* ═══════════════════════════════════════════════════════════════
   PIE — ASSEMBLAGE DES ROUTES ADMIN (/api/growth/pie…)

   Hors des fichiers de route (Next.js y interdit les exports
   supplémentaires). Lecture des derniers résultats enregistrés par les
   tâches ; recalcul à la volée quand l'écran change le budget ou le
   fournisseur, ou quand aucune tâche n'a encore tourné. Le recalcul
   n'enregistre rien.
   ═══════════════════════════════════════════════════════════════ */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ParamsPie = { budget?: number | null; fournisseur?: string | null };

/** `budget` : vide = réglage, « aucun » = sans contrainte, nombre ≥ 0 sinon. */
export function lireParams(sp: URLSearchParams): { ok: true; params: ParamsPie; recalcul: boolean } | { ok: false; erreur: string } {
  const params: ParamsPie = {};
  const b = (sp.get('budget') || '').trim().replace(',', '.');
  if (b) {
    if (b === 'aucun' || b === 'null') params.budget = null;
    else {
      const n = Number(b);
      if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return { ok: false, erreur: 'Budget invalide' };
      params.budget = Math.round(n * 100) / 100;
    }
  }
  const f = (sp.get('fournisseur') || '').trim();
  if (f) {
    if (!UUID.test(f)) return { ok: false, erreur: 'Fournisseur invalide' };
    params.fournisseur = f;
  }
  return { ok: true, params, recalcul: !!b || !!f || sp.get('recalcul') === '1' };
}

async function nomsProduits(boutique: string) {
  const [{ data: ps, error: e1 }, { data: cs, error: e2 }] = await Promise.all([
    supabaseAdmin.from('products').select('id, name_fr, name_sv, category_id').eq('boutique_id', boutique),
    supabaseAdmin.from('categories').select('id, name_fr').eq('boutique_id', boutique),
  ]);
  if (e1) throw new Error('produits : ' + e1.message);
  if (e2) throw new Error('catégories : ' + e2.message);
  const cat: Record<string, string> = {};
  for (const c of cs || []) cat[(c as any).id] = (c as any).name_fr;
  const out: Record<string, { nom: string; nom_sv: string | null; rayon: string }> = {};
  for (const p of (ps || []) as any[]) out[p.id] = { nom: p.name_fr, nom_sv: p.name_sv && p.name_sv !== p.name_fr ? p.name_sv : null, rayon: cat[p.category_id] || '—' };
  return out;
}

async function fournisseursActifs() {
  const { data, error } = await supabaseAdmin.from('contacts')
    .select('id, company, first_name, last_name').eq('type', 'supplier').eq('is_active', true);
  if (error) throw new Error('fournisseurs : ' + error.message);
  return (data || []).map((c: any) => ({ id: c.id, nom: c.company || `${c.first_name || ''} ${c.last_name || ''}`.trim() || 'Fournisseur' }))
    .sort((a, b) => a.nom.localeCompare(b.nom));
}

async function recalculer(boutique: string, params: ParamsPie) {
  const r = reglagesPie(await lireReglages(boutique));
  const res = analyser(await chargerDonneesPie(boutique, new Date()), r, params);
  const produits: Record<string, { nom: string; nom_sv: string | null; rayon: string }> = {};
  for (const a of res.produits) produits[a.id] = { nom: a.nom, nom_sv: a.nom_sv, rayon: a.rayon };
  return {
    r, computed_on: res.aujourdhui, produits,
    previsions: lignesPrevisions(res, boutique),
    pertes: agregerPertes(lignesPertes(res, boutique, r)),
    scores: lignesScores(res, boutique),
    reassort: listeReassort(res, boutique, r, 'manuel'),
  };
}

/** Données de l'écran Croissance → Produits. */
export async function donneesEcranPie(boutique: string, params: ParamsPie, recalcul: boolean) {
  const fournisseurs = await fournisseursActifs();
  const derniere = verifier(await growthDb().from('demand_forecasts').select('computed_on')
    .eq('boutique_id', boutique).order('computed_on', { ascending: false }).limit(1), 'prévisions') as any[];
  const jour = derniere?.[0]?.computed_on as string | undefined;

  if (recalcul || !jour) {
    const v = await recalculer(boutique, params);
    return {
      boutique, live: true, computed_on: v.computed_on, fournisseurs, produits: v.produits,
      reglages: { budget_tournee_eur: v.r.budgetTournee, substitution: v.r.substitution, niveau_service: v.r.niveauService, periode_revue_jours: v.r.periodeRevueJours },
      previsions: v.previsions, pertes: v.pertes, scores: v.scores, reassort: v.reassort,
    };
  }

  const [previsions, pertes, scoresJour, liste, reglages, produits] = await Promise.all([
    growthDb().from('demand_forecasts').select('*').eq('boutique_id', boutique).eq('computed_on', jour),
    growthDb().from('lost_sales').select('*').eq('boutique_id', boutique).eq('computed_on', jour),
    growthDb().from('product_scores').select('computed_on').eq('boutique_id', boutique).order('computed_on', { ascending: false }).limit(1),
    growthDb().from('restock_lists').select('*').eq('boutique_id', boutique).eq('origine', 'auto')
      .order('computed_on', { ascending: false }).order('created_at', { ascending: false }).limit(1),
    lireReglages(boutique),
    nomsProduits(boutique),
  ]);
  const jourScores = (verifier(scoresJour, 'scores') as any[])?.[0]?.computed_on;
  const scores = jourScores
    ? verifier(await growthDb().from('product_scores').select('*').eq('boutique_id', boutique).eq('computed_on', jourScores), 'scores') as any[]
    : [];
  const r = reglagesPie(reglages);
  return {
    boutique, live: false, computed_on: jour, fournisseurs, produits,
    reglages: { budget_tournee_eur: r.budgetTournee, substitution: r.substitution, niveau_service: r.niveauService, periode_revue_jours: r.periodeRevueJours },
    previsions: verifier(previsions, 'prévisions') as any[],
    pertes: agregerPertes(verifier(pertes, 'ventes perdues') as any[]),
    scores,
    reassort: (verifier(liste, 'tournée') as any[])?.[0] || null,
  };
}

/** Export CSV de la liste de tournée (dernière enregistrée, ou recalculée). */
export async function csvReassort(boutique: string, params: ParamsPie, recalcul: boolean): Promise<{ csv: string; jour: string }> {
  let lignes: LigneReassort[] = [];
  let jour = jourDe(new Date());
  if (!recalcul) {
    const l = verifier(await growthDb().from('restock_lists').select('computed_on, lines').eq('boutique_id', boutique).eq('origine', 'auto')
      .order('computed_on', { ascending: false }).order('created_at', { ascending: false }).limit(1), 'tournée') as any[];
    if (l?.[0]) { lignes = l[0].lines || []; jour = l[0].computed_on; }
    else recalcul = true;
  }
  if (recalcul) {
    const v = await recalculer(boutique, params);
    lignes = v.reassort.lines;
    jour = v.computed_on;
  }
  return { csv: versCsv(lignes, m => libelleMotif(m, 'fr')), jour };
}
