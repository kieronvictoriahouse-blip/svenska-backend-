import { supabaseAdmin } from '@/lib/supabase';
import { growthDb, toutLire, verifier } from '../../db';
import { ajouterJours } from './calendrier';
import type { DonneesRapport } from './rapport';
import type { Brouillon, Creneau, EvenementCal, ProduitRed, SujetRecherche } from './types';

/* ═══════════════════════════════════════════════════════════════
   LECTURES ET ÉCRITURES DU MODULE RÉDACTION (migration 123)

   Lectures : champs publics du catalogue (jamais le coût), calendrier
   commercial de la MIE, propositions ouvertes, tables déjà tenues pour
   le rapport. Écritures : growth.calendrier_editorial, growth.brouillons,
   growth.rapports_quotidiens, et rien d'autre. Un créneau ou un
   brouillon déjà posé (même clé) n'est jamais réécrit : la décision du
   titulaire n'est pas écrasée et l'IA n'est pas payée deux fois.
   ═══════════════════════════════════════════════════════════════ */

/** Colonnes publiques du catalogue lues par la rédaction : ni coût ni prix d'achat. */
export const CHAMPS_PRODUIT = [
  'id', 'slug', 'name_fr', 'name_en', 'name_sv', 'subtitle_fr', 'desc_fr', 'desc_en', 'desc_sv', 'weight', 'origin_fr',
  'manufacturer', 'image_url', 'extra_images', 'tags', 'is_active', 'is_new', 'is_bestseller', 'stock', 'track_stock',
  'usage_fr', 'ingredients_fr', 'allergens_fr', 'storage_fr', 'ean', 'bundle_items', 'category_id', 'categories(slug)',
].join(', ');

export async function chargerProduits(boutique: string): Promise<ProduitRed[]> {
  const lignes = await toutLire<any>((de, a) => supabaseAdmin.from('products').select(CHAMPS_PRODUIT)
    .eq('boutique_id', boutique).order('id').range(de, a), 'produits');
  return lignes.map(({ categories, ...p }) => ({
    ...p, id: String(p.id), tags: Array.isArray(p.tags) ? p.tags.map(String) : [], categorie: categories?.slug ?? null,
  }));
}

/** Sources publiques dont une recherche peut devenir un titre d'article : jamais une demande de client. */
export const SOURCES_PUBLIQUES = ['gsc', 'trends_manuel', 'trends_api'];

/** Une proposition MIE ne nourrit un article que si toutes ses sources de demande sont publiques. */
export function sourcesPubliques(signals: any): boolean {
  const par = signals?.demande?.par_source;
  const cles = par && typeof par === 'object' ? Object.keys(par) : [];
  return cles.length > 0 && cles.every(k => SOURCES_PUBLIQUES.includes(k));
}

/** Angles de contenu : chaînes, ou objets { titre | angle | sujet } ramenés à leur texte. */
export function anglesTexte(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map(x => (typeof x === 'string' ? x : x && typeof x === 'object' ? String((x as any).titre ?? (x as any).angle ?? (x as any).sujet ?? '') : ''))
    .map(s => s.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 10);
}

/** Événements actifs dont le pic n'est pas passé et dont la fenêtre peut s'ouvrir avant `au`. */
export async function chargerEvenements(boutique: string, du: string, au: string): Promise<EvenementCal[]> {
  const lignes = verifier(await growthDb().from('calendar_events')
    .select('code, year, date_debut, date_pic, name_fr, lead_days, sujets, products_tags, content_angles')
    .eq('boutique_id', boutique).eq('actif', true).gte('date_pic', du).lte('date_debut', ajouterJours(au, 180))
    .order('date_debut').limit(200), 'calendrier commercial') as any[];
  return (lignes || []).map(e => ({
    code: String(e.code), year: Number(e.year), date_debut: String(e.date_debut).slice(0, 10), date_pic: String(e.date_pic).slice(0, 10),
    name_fr: String(e.name_fr), lead_days: Number(e.lead_days) || 0,
    sujets: Array.isArray(e.sujets) ? e.sujets.map(String) : [],
    products_tags: Array.isArray(e.products_tags) ? e.products_tags.map(String) : [],
    content_angles: anglesTexte(e.content_angles),
  }));
}

/** Recherches relevées par la MIE (recherché sans produit, intérêt culturel), des plus prioritaires aux moins. */
export async function chargerRecherches(boutique: string): Promise<SujetRecherche[]> {
  const lignes = verifier(await growthDb().from('opportunities').select('id, type, subject_ref, signals, priority_score')
    .eq('boutique_id', boutique).in('status', ['new', 'queued']).eq('subject_type', 'query')
    .in('type', ['mie.recherche_sans_produit', 'mie.contenu'])
    .order('priority_score', { ascending: false }).order('id').limit(30), 'recherches mie') as any[];
  const vus = new Set<string>();
  const out: SujetRecherche[] = [];
  for (const o of lignes || []) {
    if (!sourcesPubliques(o.signals)) continue; // suggestions, alertes, paniers : jamais dans un titre public
    const requete = String(o.signals?.sujet || o.subject_ref || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!requete || vus.has(requete.toLowerCase())) continue;
    vus.add(requete.toLowerCase());
    out.push({ requete, opportunite_id: String(o.id), type: String(o.type) });
  }
  return out;
}

export type LigneCalendrier = {
  id: string; jour: string; canal: string; theme: string; titre: string; evenement_code: string | null;
  produit_ids: string[]; angle: string | null; sujet_ref: string | null; dedupe_key: string; statut: string; brouillon_id: string | null;
};

const ligneCal = (l: any): LigneCalendrier => ({
  id: String(l.id), jour: String(l.jour).slice(0, 10), canal: String(l.canal), theme: String(l.theme), titre: String(l.titre),
  evenement_code: l.evenement_code ?? null, produit_ids: Array.isArray(l.produit_ids) ? l.produit_ids.map(String) : [],
  angle: l.angle ?? null, sujet_ref: l.sujet_ref ?? null, dedupe_key: String(l.dedupe_key), statut: String(l.statut), brouillon_id: l.brouillon_id ?? null,
});
const COLONNES_CAL = 'id, jour, canal, theme, titre, evenement_code, produit_ids, angle, sujet_ref, dedupe_key, statut, brouillon_id';

/** Créneaux posés depuis `depuis` (pour le repos des produits et les sujets déjà pris). */
export async function chargerCalendrier(boutique: string, depuis: string): Promise<LigneCalendrier[]> {
  const lignes = await toutLire<any>((de, a) => growthDb().from('calendrier_editorial').select(COLONNES_CAL)
    .eq('boutique_id', boutique).gte('jour', depuis).order('jour').order('dedupe_key').range(de, a), 'calendrier éditorial');
  return lignes.map(ligneCal);
}

/** Pose les nouveaux créneaux ; une clé déjà présente est ignorée (jamais réécrite). */
export async function ecrireCreneaux(boutique: string, creneaux: Creneau[]): Promise<number> {
  if (!creneaux.length) return 0;
  const r = verifier(await growthDb().from('calendrier_editorial').upsert(creneaux.map(c => ({
    boutique_id: boutique, jour: c.jour, canal: c.canal, theme: c.theme, titre: c.titre, evenement_code: c.evenement_code,
    produit_ids: c.produit_ids, angle: c.angle, sujet_ref: c.sujet_ref, dedupe_key: c.dedupe_key,
  })), { onConflict: 'boutique_id,dedupe_key', ignoreDuplicates: true }).select('id'), 'calendrier éditorial') as any[];
  return r?.length || 0;
}

/** Créneaux prévus sans brouillon, de `du` à `au`, les plus proches d'abord. */
export async function creneauxARediger(boutique: string, du: string, au: string, max: number): Promise<LigneCalendrier[]> {
  const lignes = verifier(await growthDb().from('calendrier_editorial').select(COLONNES_CAL)
    .eq('boutique_id', boutique).eq('statut', 'prevu').is('brouillon_id', null).gte('jour', du).lte('jour', au)
    .order('jour').order('dedupe_key').limit(Math.max(0, Math.min(max, 50))), 'créneaux à rédiger') as any[];
  return (lignes || []).map(ligneCal);
}

/** Clés de brouillons déjà présentes (tout statut) parmi celles demandées. */
export async function brouillonsPresents(boutique: string, cles: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (let i = 0; i < cles.length; i += 200) {
    const lot = cles.slice(i, i + 200);
    const r = verifier(await growthDb().from('brouillons').select('dedupe_key').eq('boutique_id', boutique).in('dedupe_key', lot), 'brouillons') as any[];
    for (const l of r || []) out.add(String(l.dedupe_key));
  }
  return out;
}

export type Redaction = { source: 'ia' | 'modele'; modele: string | null; cout_usd: number; usage_id: number | null };

/** Écrit un brouillon s'il n'existe pas encore ; renvoie son id (nouveau ou existant) et s'il est nouveau. */
export async function ecrireBrouillon(boutique: string, b: Brouillon, r: Redaction): Promise<{ id: string; nouveau: boolean }> {
  const ligne = {
    boutique_id: boutique, engine: b.engine, canal: b.canal, type: b.type.slice(0, 60), sujet_ref: b.sujet_ref, dedupe_key: b.dedupe_key,
    titre: b.titre.slice(0, 200), corps: b.corps.slice(0, 20000), langue: b.langue, meta: b.meta, source: r.source,
    modele: r.modele, cout_usd: Math.max(0, Number(r.cout_usd) || 0), usage_id: r.usage_id, prevu_le: b.prevu_le,
  };
  const cree = verifier(await growthDb().from('brouillons').upsert(ligne, { onConflict: 'boutique_id,dedupe_key', ignoreDuplicates: true })
    .select('id'), 'brouillon') as any[];
  if (cree?.[0]?.id) return { id: String(cree[0].id), nouveau: true };
  const lu = verifier(await growthDb().from('brouillons').select('id').eq('boutique_id', boutique).eq('dedupe_key', b.dedupe_key).single(), 'brouillon') as any;
  return { id: String(lu.id), nouveau: false };
}

/** Rattache le brouillon à son créneau (le créneau passe « brouillon »). */
export async function lierBrouillon(boutique: string, creneauId: string, brouillonId: string): Promise<void> {
  verifier(await growthDb().from('calendrier_editorial').update({ statut: 'brouillon', brouillon_id: brouillonId, updated_at: new Date().toISOString() })
    .eq('boutique_id', boutique).eq('id', creneauId).eq('statut', 'prevu'), 'calendrier éditorial');
}

/** Annule un créneau encore prévu (plus rien de présentable à mettre en avant). */
export async function annulerCreneau(boutique: string, creneauId: string): Promise<void> {
  verifier(await growthDb().from('calendrier_editorial').update({ statut: 'annule', updated_at: new Date().toISOString() })
    .eq('boutique_id', boutique).eq('id', creneauId).eq('statut', 'prevu'), 'calendrier éditorial');
}

export type OpportuniteOuverte = { id: string; engine: string; type: string; subject_type: string; subject_ref: string | null; title: string; signals: Record<string, any> };

/** Propositions ouvertes des types donnés, les plus prioritaires d'abord. */
export async function chargerOpportunites(boutique: string, types: string[], max = 300): Promise<OpportuniteOuverte[]> {
  const lignes = verifier(await growthDb().from('opportunities').select('id, engine, type, subject_type, subject_ref, title, signals')
    .eq('boutique_id', boutique).in('status', ['new', 'queued']).in('type', types)
    .order('priority_score', { ascending: false }).order('id').limit(max), 'propositions') as any[];
  return (lignes || []).map(o => ({
    id: String(o.id), engine: String(o.engine), type: String(o.type), subject_type: String(o.subject_type),
    subject_ref: o.subject_ref ?? null, title: String(o.title), signals: o.signals && typeof o.signals === 'object' ? o.signals : {},
  }));
}

/* ─── Rapport quotidien ───────────────────────────────────────── */

const enEuros = (l: any) => String(l.currency || 'eur').toLowerCase() === 'eur';
const euros = (lignes: any[]) => Math.round(lignes.reduce((s, l) => s + (Number(l.total) || 0), 0) * 100) / 100;

/** Commandes payées en euros d'une période, au total et par canal (web, caisse) : nombre et montant
 *  portent sur le même ensemble ; les commandes dans une autre devise sont comptées à part. */
export function bilanVentes(lignes: any[]) {
  const eur = lignes.filter(enEuros);
  const de = (canal: string) => eur.filter(l => (l.canal === 'caisse' ? 'caisse' : 'web') === canal);
  return {
    commandes: eur.length, total_eur: euros(eur),
    web: { commandes: de('web').length, total_eur: euros(de('web')) },
    caisse: { commandes: de('caisse').length, total_eur: euros(de('caisse')) },
    hors_eur: lignes.length - eur.length,
  };
}
export const PERIMETRE_VENTES = 'Commandes payées en euros (web et caisse), remboursements non déduits ; les autres devises sont comptées à part.';

/** Photo du jour : uniquement des tables déjà tenues, en lectures courtes (comptes, colonnes utiles). */
export async function chargerDonneesRapport(boutique: string, jour: string, reglages: Record<string, any>): Promise<DonneesRapport> {
  const hier = ajouterJours(jour, -1);
  const db = growthDb();
  const [ventes, opps, actions, brouillons, jobs, sources, bilan] = await Promise.all([
    toutLire<any>((de, a) => db.from('v_paid_orders').select('id, jour, total, currency, canal').eq('boutique_id', boutique)
      .gte('jour', ajouterJours(hier, -6)).lte('jour', hier).order('id').range(de, a), 'ventes'),
    toutLire<any>((de, a) => db.from('opportunities').select('id, engine, detected_at').eq('boutique_id', boutique)
      .in('status', ['new', 'queued']).order('id').range(de, a), 'propositions'),
    db.from('actions').select('id', { count: 'exact', head: true }).eq('boutique_id', boutique).eq('status', 'proposed'),
    db.from('brouillons').select('canal').eq('boutique_id', boutique).eq('statut', 'brouillon').limit(2000),
    db.from('jobs').select('code, enabled, last_status, last_message, last_run_at').eq('boutique_id', boutique).order('priority').order('code'),
    db.from('source_status').select('source, configured, last_success_at, freshness_days').eq('boutique_id', boutique).order('source'),
    db.rpc('ia_bilan', { p_boutique: boutique }),
  ]);
  const deHier = ventes.filter(v => String(v.jour).slice(0, 10) === hier);
  const parEngine = new Map<string, { nouvelles: number; ouvertes: number }>();
  const depuis = Date.parse(hier + 'T00:00:00Z');
  for (const o of opps) {
    const e = parEngine.get(o.engine) || { nouvelles: 0, ouvertes: 0 };
    e.ouvertes++;
    if (Date.parse(o.detected_at) >= depuis) e.nouvelles++;
    parEngine.set(o.engine, e);
  }
  const parCanal = new Map<string, number>();
  for (const b of (verifier(brouillons as any, 'brouillons') as any[]) || []) parCanal.set(b.canal, (parCanal.get(b.canal) || 0) + 1);
  const g = !bilan.error && bilan.data && typeof bilan.data === 'object' ? (bilan.data as any).growth : null;
  return {
    jour,
    ventes: { hier: bilanVentes(deHier), sept_jours: bilanVentes(ventes), perimetre: PERIMETRE_VENTES },
    opportunites: Array.from(parEngine.entries()).map(([engine, v]) => ({ engine, ...v })).sort((a, b) => a.engine.localeCompare(b.engine)),
    actions_en_attente: actions.error ? null : actions.count ?? null,
    brouillons: Array.from(parCanal.entries()).map(([canal, a_relire]) => ({ canal, a_relire })).sort((a, b) => a.canal.localeCompare(b.canal)),
    taches: ((verifier(jobs as any, 'tâches') as any[]) || []).filter(j => j.enabled !== false)
      .map(j => ({ code: String(j.code), statut: j.last_status ?? null, message: j.last_message ? String(j.last_message).slice(0, 300) : null, a: j.last_run_at ?? null })),
    sources: ((verifier(sources as any, 'sources') as any[]) || []).map(s => ({
      source: String(s.source), derniere_reussite: s.last_success_at ?? null,
      fraicheur_jours: s.freshness_days === null || s.freshness_days === undefined ? null : Number(s.freshness_days), configuree: s.configured === true,
    })),
    ia: {
      depense_mois_usd: g ? Math.round(((Number(g.reel_usd) || 0) + (Number(g.engage_usd) || 0)) * 10000) / 10000 : null,
      plafond_usd: g ? Number(g.plafond_usd) || 0 : null,
      actif: reglages['ia.actif'] === true,
    },
  };
}

export async function ecrireRapport(boutique: string, jour: string, contenu: Record<string, unknown>): Promise<void> {
  verifier(await growthDb().from('rapports_quotidiens').upsert({ boutique_id: boutique, jour, contenu, created_at: new Date().toISOString() },
    { onConflict: 'boutique_id,jour' }), 'rapport quotidien');
}
