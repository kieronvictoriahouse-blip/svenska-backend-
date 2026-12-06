import { supabaseAdmin } from '@/lib/supabase';
import { growthDb, verifier } from '../../db';
import { journaliser } from '../../journal';
import { cleValide } from '../normaliser';
import { hoteAutorise } from './sites';

/* ═══════════════════════════════════════════════════════════════
   ÉCRAN CROISSANCE → VEILLE : lecture et décisions du titulaire

   Chaque décision est journalisée (qui, quand, quoi). Aucune ne touche
   nos prix. L'autorisation de collecte automatique est revérifiée par la
   base (contrainte competitors_auto_autorisee) : un concurrent non
   validé ou aux conditions non relues ne peut pas être autorisé.
   ═══════════════════════════════════════════════════════════════ */

const CODE = /^[a-z0-9_]{1,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DOMAINE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const VERDICTS = ['a_relire', 'manuel_seul', 'auto_possible', 'interdit'] as const;
type Resultat<T = Record<string, unknown>> = ({ ok: true } & T) | { ok: false; erreur: string };

const tracer = (boutique: string, admin: string, details: Record<string, unknown>) =>
  journaliser({ boutique, event: 'settings_changed', actor: `admin:${admin}`, details: { veille: details } }).catch(() => {});

export async function donneesEcranVeille(boutique: string) {
  const dernier = verifier(await growthDb().from('concurrence_positions').select('jour')
    .eq('boutique_id', boutique).order('jour', { ascending: false }).limit(1), 'positions') as any[] || [];
  const jour: string | null = dernier[0]?.jour ? String(dernier[0].jour).slice(0, 10) : null;
  const depuis = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10);
  const [concurrents, cibles, candidats, positions, evenements, rapports, sources, taches] = await Promise.all([
    growthDb().from('competitors')
      .select('code, nom, url, domaine, pays, role, origine, valide, valide_le, actif, collecte, collecte_auto_statut, cgu_verdict, cgu_note, cgu_relu_le, robots_verifie_le, robots_resume, delai_entre_pages_s, auto_autorise_par, auto_autorise_le')
      .eq('boutique_id', boutique).order('role').order('code'),
    growthDb().from('competitor_cibles')
      .select('id, competitor_code, url, product_id, sujet_cle, actif, ajoute_le, derniere_collecte_le, dernier_statut, dernier_message')
      .eq('boutique_id', boutique).eq('actif', true).order('competitor_code').order('id').limit(500),
    growthDb().from('competitor_candidates').select('domaine, source, premiere_vue, derniere_vue, vues, indicateurs, statut')
      .eq('boutique_id', boutique).eq('statut', 'nouveau').order('derniere_vue', { ascending: false }).limit(100),
    jour ? growthDb().from('concurrence_positions').select('*').eq('boutique_id', boutique).eq('jour', jour)
      .order('recommandation').order('ecart_median_pct', { ascending: true }).limit(1000) : Promise.resolve({ data: [], error: null }),
    growthDb().from('v_concurrence_evenements_v1')
      .select('competitor_code, competitor_nom, libelle, product_id, observe_le, evenement, prix_avant, prix_apres, variation_pct, url')
      .eq('boutique_id', boutique).eq('valide', true).gte('observe_le', depuis).order('observe_le', { ascending: false }).limit(200),
    growthDb().from('rapports_concurrence').select('semaine, genere_le, texte').eq('boutique_id', boutique)
      .order('semaine', { ascending: false }).limit(8),
    growthDb().from('source_status').select('source, configured, last_success_at, last_error, last_error_at, coverage')
      .eq('boutique_id', boutique).in('source', ['veille_sites', 'merchant_concurrence', 'concurrents']),
    growthDb().from('jobs').select('code, cadence, enabled, last_run_at, last_status, last_message')
      .eq('boutique_id', boutique).in('code', ['mie.veille', 'mie.veille_rapport']),
  ]);
  const pos = verifier(positions as any, 'positions') as any[] || [];
  const ids = Array.from(new Set(pos.map(p => p.product_id)));
  const noms: Record<string, string> = {};
  for (let i = 0; i < ids.length; i += 200) {
    const l = verifier(await supabaseAdmin.from('products').select('id, name_fr').in('id', ids.slice(i, i + 200)), 'produits') as any[] || [];
    l.forEach(p => { noms[p.id] = p.name_fr; });
  }
  return {
    jour,
    concurrents: verifier(concurrents, 'concurrents') || [],
    cibles: verifier(cibles, 'cibles') || [],
    candidats: verifier(candidats, 'candidats') || [],
    positions: pos.map(p => ({ ...p, nom: noms[p.product_id] || p.product_id })),
    evenements: verifier(evenements, 'événements') || [],
    rapports: verifier(rapports, 'rapports') || [],
    sources: verifier(sources, 'sources') || [],
    taches: verifier(taches, 'tâches') || [],
  };
}

async function concurrent(boutique: string, code: string) {
  const r = verifier(await growthDb().from('competitors').select('code, domaine, valide, cgu_verdict, collecte_auto_statut')
    .eq('boutique_id', boutique).eq('code', code).limit(1), 'concurrents') as any[] || [];
  return r[0] ?? null;
}

/** Retire l'autorisation de collecte automatique (avant toute modification qui la rendrait invalide). */
export async function retirerAutorisation(boutique: string, code: string) {
  verifier(await growthDb().from('competitors')
    .update({ collecte: 'manuel', collecte_auto_statut: 'non_evaluee', auto_autorise_par: null, auto_autorise_le: null, updated_at: new Date().toISOString() })
    .eq('boutique_id', boutique).eq('code', code).eq('collecte_auto_statut', 'autorisee'), 'concurrents');
}

/** Le titulaire autorise (ou retire) la lecture automatique d'un concurrent validé aux conditions relues. */
export async function autoriserCollecte(boutique: string, code: string, autoriser: boolean, admin: string): Promise<Resultat<{ code: string; autorise: boolean }>> {
  if (!CODE.test(code)) return { ok: false, erreur: 'Code invalide' };
  const c = await concurrent(boutique, code);
  if (!c) return { ok: false, erreur: 'Concurrent inconnu' };
  if (!autoriser) {
    await retirerAutorisation(boutique, code);
    await tracer(boutique, admin, { concurrent: code, collecte_auto: false });
    return { ok: true, code, autorise: false };
  }
  if (!c.valide) return { ok: false, erreur: 'Valider d’abord ce concurrent' };
  if (c.cgu_verdict !== 'auto_possible') return { ok: false, erreur: 'Conditions d’utilisation non compatibles avec une lecture automatique (verdict : ' + c.cgu_verdict + ')' };
  if (!c.domaine && code !== 'google_shopping') return { ok: false, erreur: 'Domaine du concurrent manquant' };
  const maintenant = new Date().toISOString();
  verifier(await growthDb().from('competitors')
    .update({ collecte: 'auto', collecte_auto_statut: 'autorisee', auto_autorise_par: admin, auto_autorise_le: maintenant, updated_at: maintenant })
    .eq('boutique_id', boutique).eq('code', code), 'concurrents');
  await tracer(boutique, admin, { concurrent: code, collecte_auto: true });
  return { ok: true, code, autorise: true };
}

/** Verdict sur les conditions d'utilisation, relu par le titulaire. Un verdict autre que « auto_possible » retire l'autorisation. */
export async function enregistrerVerdict(boutique: string, code: string, verdict: string, note: string | null, admin: string): Promise<Resultat<{ code: string; verdict: string }>> {
  if (!CODE.test(code)) return { ok: false, erreur: 'Code invalide' };
  if (!(VERDICTS as readonly string[]).includes(verdict)) return { ok: false, erreur: 'Verdict inconnu' };
  const c = await concurrent(boutique, code);
  if (!c) return { ok: false, erreur: 'Concurrent inconnu' };
  if (verdict !== 'auto_possible') await retirerAutorisation(boutique, code);
  verifier(await growthDb().from('competitors')
    .update({ cgu_verdict: verdict, cgu_note: note ? note.slice(0, 600) : null, cgu_relu_le: new Date().toISOString().slice(0, 10), updated_at: new Date().toISOString() })
    .eq('boutique_id', boutique).eq('code', code), 'concurrents');
  await tracer(boutique, admin, { concurrent: code, verdict });
  return { ok: true, code, verdict };
}

/** Page produit suivie : https, sur le domaine du concurrent, produit du catalogue facultatif. */
export async function ajouterCible(boutique: string, e: { competitor_code: string; url: string; product_id?: string | null; sujet_cle?: string | null }, admin: string): Promise<Resultat<{ id: number }>> {
  if (!CODE.test(e.competitor_code || '')) return { ok: false, erreur: 'Code invalide' };
  const url = String(e.url || '').trim();
  if (!/^https:\/\/[^/\s]+\/\S*$/.test(url) || url.length > 500) return { ok: false, erreur: 'Adresse https:// complète attendue' };
  const c = await concurrent(boutique, e.competitor_code);
  if (!c) return { ok: false, erreur: 'Concurrent inconnu' };
  if (!c.domaine || !hoteAutorise(url, c.domaine)) return { ok: false, erreur: `L’adresse doit être sur ${c.domaine || 'le domaine du concurrent'}` };
  const product = e.product_id ? String(e.product_id).toLowerCase() : null;
  if (product && !UUID.test(product)) return { ok: false, erreur: 'Produit invalide' };
  const sujet = e.sujet_cle ? String(e.sujet_cle).trim() : null;
  if (sujet && !cleValide(sujet)) return { ok: false, erreur: 'Clé de sujet invalide' };
  const r = verifier(await growthDb().from('competitor_cibles')
    .upsert({ boutique_id: boutique, competitor_code: e.competitor_code, url, product_id: product, sujet_cle: sujet, actif: true, ajoute_par: admin },
      { onConflict: 'boutique_id,url' }).select('id').single(), 'cibles') as any;
  await tracer(boutique, admin, { cible: url, concurrent: e.competitor_code });
  return { ok: true, id: Number(r.id) };
}

export async function retirerCible(boutique: string, id: number, admin: string): Promise<Resultat> {
  if (!Number.isInteger(id) || id <= 0) return { ok: false, erreur: 'Identifiant invalide' };
  const r = verifier(await growthDb().from('competitor_cibles').update({ actif: false })
    .eq('boutique_id', boutique).eq('id', id).select('id'), 'cibles') as any[];
  if (!r?.length) return { ok: false, erreur: 'Page inconnue' };
  await tracer(boutique, admin, { cible_retiree: id });
  return { ok: true };
}

/**
 * Domaine découvert : ajouté à la liste (non validé, conditions à relire,
 * collecte manuelle) ou ignoré. Jamais lu automatiquement à ce stade.
 */
export async function deciderCandidat(boutique: string, domaine: string, decision: 'ajoute' | 'ignore', admin: string): Promise<Resultat<{ code?: string }>> {
  const d = String(domaine || '').toLowerCase();
  if (!DOMAINE.test(d) || d.length > 120) return { ok: false, erreur: 'Domaine invalide' };
  if (decision !== 'ajoute' && decision !== 'ignore') return { ok: false, erreur: 'Décision inconnue' };
  const maintenant = new Date().toISOString();
  let code: string | undefined;
  if (decision === 'ajoute') {
    code = d.replace(/\.[a-z]+$/, '').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'site';
    const existe = await concurrent(boutique, code);
    if (existe) code = (code.slice(0, 34) + '_' + Math.abs(hash(d)).toString(36).slice(0, 5)).slice(0, 40);
    verifier(await growthDb().from('competitors').insert({
      boutique_id: boutique, code, nom: d, url: `https://${d}`, pays: 'FR', role: 'concurrent', domaine: d, origine: 'decouverte',
      positionnement: 'Repéré sur Google Shopping (rapport de visibilité concurrentielle).', cgu_verdict: 'a_relire', valide: false,
    }), 'concurrents');
  }
  const r = verifier(await growthDb().from('competitor_candidates').update({ statut: decision, decide_par: admin, decide_le: maintenant })
    .eq('boutique_id', boutique).eq('domaine', d).select('domaine'), 'candidats') as any[];
  if (!r?.length) return { ok: false, erreur: 'Domaine inconnu' };
  await tracer(boutique, admin, { candidat: d, decision, code });
  return { ok: true, code };
}

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}

export async function lireRapport(boutique: string, semaine: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(semaine)) return null;
  const r = verifier(await growthDb().from('rapports_concurrence').select('semaine, genere_le, contenu, texte')
    .eq('boutique_id', boutique).eq('semaine', semaine).limit(1), 'rapport') as any[] || [];
  return r[0] ?? null;
}
