import { growthDb, verifier } from '../../db';
import { lireReglages } from '../../config';
import { ajouterJours } from './calendrier';

/* ═══════════════════════════════════════════════════════════════
   ÉCRAN CROISSANCE → RÉDACTION (lecture, décision)

   Liste légère (sans le texte) pour limiter la sortie réseau ; le texte
   d'un brouillon n'est lu qu'à son ouverture. Décider ne publie rien :
   « publié » est une case que le titulaire coche après avoir publié
   lui-même, pour garder la trace de ce qui est sorti.
   ═══════════════════════════════════════════════════════════════ */

export const STATUTS = ['brouillon', 'valide', 'rejete', 'publie'] as const;
export type StatutBrouillon = typeof STATUTS[number];
const CODES_TACHES = ['red.calendrier', 'red.brouillons', 'seo.fiches', 'seo.maillage', 'seo.corrections', 'rap.quotidien'];

/** Transitions permises ; revenir à « brouillon » rouvre la décision. */
export const TRANSITIONS: Record<StatutBrouillon, StatutBrouillon[]> = {
  brouillon: ['valide', 'rejete'],
  valide: ['publie', 'brouillon', 'rejete'],
  rejete: ['brouillon'],
  publie: [],
};

export async function donneesEcranRedaction(boutique: string, jour: string, statut: string) {
  const db = growthDb();
  const filtre = (STATUTS as readonly string[]).includes(statut) ? statut : 'brouillon';
  const [rapport, calendrier, liste, comptes, jobs, reglages, bilan] = await Promise.all([
    db.from('rapports_quotidiens').select('jour, contenu, created_at').eq('boutique_id', boutique).order('jour', { ascending: false }).limit(1),
    db.from('calendrier_editorial').select('id, jour, canal, theme, titre, evenement_code, produit_ids, angle, statut, brouillon_id')
      .eq('boutique_id', boutique).gte('jour', ajouterJours(jour, -7)).lte('jour', ajouterJours(jour, 60)).order('jour').order('canal').limit(400),
    db.from('brouillons').select('id, engine, canal, type, titre, source, modele, cout_usd, prevu_le, statut, motif, decide_par, decide_le, created_at')
      .eq('boutique_id', boutique).eq('statut', filtre).order('prevu_le', { ascending: true, nullsFirst: false }).order('created_at', { ascending: false }).limit(300),
    db.from('brouillons').select('canal, statut').eq('boutique_id', boutique).limit(5000),
    db.from('jobs').select('code, cadence, enabled, last_run_at, last_status, last_message').eq('boutique_id', boutique).in('code', CODES_TACHES).order('priority'),
    lireReglages(boutique),
    db.rpc('ia_bilan', { p_boutique: boutique }),
  ]);
  const compte: Record<string, Record<string, number>> = {};
  for (const l of (verifier(comptes as any, 'brouillons') as any[]) || []) {
    compte[l.statut] = compte[l.statut] || {};
    compte[l.statut][l.canal] = (compte[l.statut][l.canal] || 0) + 1;
  }
  const g = !bilan.error && bilan.data ? (bilan.data as any).growth ?? null : null;
  return {
    jour, statut: filtre,
    rapport: ((verifier(rapport as any, 'rapport') as any[]) || [])[0] ?? null,
    calendrier: verifier(calendrier as any, 'calendrier') || [],
    brouillons: verifier(liste as any, 'brouillons') || [],
    comptes: compte,
    taches: verifier(jobs as any, 'tâches') || [],
    ia: { actif: reglages['ia.actif'] === true, gamme: reglages['red.gamme'] ?? 'haiku', enveloppe: g },
  };
}

export async function lireBrouillon(boutique: string, id: string) {
  const r = verifier(await growthDb().from('brouillons').select('*').eq('boutique_id', boutique).eq('id', id).maybeSingle(), 'brouillon');
  return r ?? null;
}

export type Decision = { statut?: string; motif?: string; titre?: string; corps?: string };

/**
 * Change le statut et/ou corrige le texte (texte modifiable seulement en
 * « brouillon »). Concurrence optimiste : la mise à jour porte sur le
 * statut lu. Renvoie 'ok', 'introuvable', 'conflit' ou un message d'erreur.
 */
export async function deciderBrouillon(boutique: string, id: string, d: Decision, admin: string): Promise<'ok' | 'introuvable' | 'conflit' | string> {
  const lu = verifier(await growthDb().from('brouillons').select('statut').eq('boutique_id', boutique).eq('id', id).maybeSingle(), 'brouillon') as any;
  if (!lu) return 'introuvable';
  const de = lu.statut as StatutBrouillon;
  const champs: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (d.titre !== undefined || d.corps !== undefined) {
    if (de !== 'brouillon') return 'Seul un brouillon peut être corrigé';
    if (d.titre !== undefined) {
      const t = String(d.titre).trim();
      if (t.length < 3 || t.length > 200) return 'Titre : 3 à 200 caractères';
      champs.titre = t;
    }
    if (d.corps !== undefined) {
      const c = String(d.corps);
      if (!c.trim() || c.length > 20000) return 'Texte : 1 à 20 000 caractères';
      champs.corps = c;
    }
  }
  if (d.statut !== undefined) {
    const vers = d.statut as StatutBrouillon;
    if (!(STATUTS as readonly string[]).includes(vers)) return 'Statut inconnu';
    if (!TRANSITIONS[de].includes(vers)) return `Transition interdite : ${de} → ${vers}`;
    if (vers === 'rejete' && !String(d.motif || '').trim()) return 'Motif obligatoire pour rejeter';
    champs.statut = vers;
    champs.motif = vers === 'rejete' ? String(d.motif).trim().slice(0, 500) : null;
    champs.decide_par = admin.slice(0, 200);
    champs.decide_le = new Date().toISOString();
  }
  if (Object.keys(champs).length === 1) return 'Rien à changer';
  const maj = verifier(await growthDb().from('brouillons').update(champs).eq('boutique_id', boutique).eq('id', id).eq('statut', de).select('id'), 'brouillon') as any[];
  return maj?.length ? 'ok' : 'conflit';
}
