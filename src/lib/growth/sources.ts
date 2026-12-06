import { growthDb, verifier } from './db';

/* État des sources externes. Chaque connecteur signale ses succès et
   ses échecs ici : une source périmée bloque les actions qui en
   dépendent (garde-fou) et ouvre une alerte (orc.fraicheur_sources). */

export async function sourceReussie(boutique: string, source: string, couverture: Record<string, unknown> = {}, fraicheurJours?: number) {
  verifier(await growthDb().from('source_status').upsert({
    boutique_id: boutique, source, configured: true,
    last_success_at: new Date().toISOString(), last_error: null, coverage: couverture,
    ...(fraicheurJours ? { freshness_days: fraicheurJours } : {}),
    updated_at: new Date().toISOString(),
  }, { onConflict: 'boutique_id,source' }), 'source');
}

export async function sourceEnEchec(boutique: string, source: string, erreur: string, configuree = true) {
  verifier(await growthDb().from('source_status').upsert({
    boutique_id: boutique, source, configured: configuree,
    last_error: erreur.slice(0, 500), last_error_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  }, { onConflict: 'boutique_id,source' }), 'source');
}

/** Ouvre une alerte (ou laisse l'alerte ouverte de même clé telle quelle). */
export async function ouvrirAlerte(boutique: string, a: { severity: 'info' | 'attention' | 'critique'; source: string; dedupe_key: string; message: string; subject_ref?: string }) {
  const ouverte = verifier(await growthDb().from('alerts').select('id')
    .eq('boutique_id', boutique).eq('dedupe_key', a.dedupe_key).is('resolved_at', null).limit(1), 'alerte') as any[];
  if (ouverte?.[0]) return ouverte[0].id as string;
  const cree = verifier(await growthDb().from('alerts').insert({ boutique_id: boutique, ...a }).select('id').single(), 'alerte') as any;
  return cree.id as string;
}

export async function resoudreAlerte(boutique: string, dedupeKey: string) {
  verifier(await growthDb().from('alerts').update({ resolved_at: new Date().toISOString() })
    .eq('boutique_id', boutique).eq('dedupe_key', dedupeKey).is('resolved_at', null), 'alerte');
}
