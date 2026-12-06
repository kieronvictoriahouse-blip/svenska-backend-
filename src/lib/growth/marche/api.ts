import { growthDb, verifier } from '../db';
import { journaliser } from '../journal';
import { sourceReussie } from '../sources';
import { remplacerPoints } from './taches';
import { SOURCES_MIE } from './sources/internes';
import { ErreurImport, lireCsvTrends } from './sources/trends-csv';

/* Données de l'écran Croissance → Marché, et import CSV Trends.
   Lecture seule sur la file (opportunités MIE ouvertes) ; l'import
   n'écrit que dans le schéma growth. */

const SOURCES_ECRAN = ['gsc', 'mie_gsc', 'suggestions_clients', 'alertes_stock', 'paniers_agregats', 'trends_manuel', 'trends_api', 'wikipedia_vues', 'calendrier'];

export async function donneesEcranMarche(boutique: string) {
  const aujourdhui = new Date().toISOString().slice(0, 10);
  const [opportunites, sources, imports, sujets, taches, evenements, profils] = await Promise.all([
    growthDb().from('opportunities')
      .select('id, type, subject_type, subject_ref, title, signals, value_90d_eur, confidence, priority_score, status, detected_at, updated_at, expires_at')
      .eq('boutique_id', boutique).eq('engine', 'MIE').in('status', ['new', 'queued'])
      .order('priority_score', { ascending: false }).limit(200),
    growthDb().from('source_status')
      .select('source, configured, last_success_at, last_error, last_error_at, freshness_days, coverage')
      .eq('boutique_id', boutique).in('source', SOURCES_ECRAN),
    growthDb().from('trends_imports')
      .select('id, fichier, termes, geo, granularite, du, au, points, importe_par, importe_le')
      .eq('boutique_id', boutique).order('importe_le', { ascending: false }).limit(20),
    growthDb().from('market_topics')
      .select('cle, libelle, type, catalog_match, product_id, resolu_par, verifie_le')
      .eq('boutique_id', boutique).eq('catalog_match', 'partiel').order('updated_at', { ascending: false }).limit(50),
    growthDb().from('jobs')
      .select('code, cadence, enabled, last_run_at, last_status, last_message')
      .eq('boutique_id', boutique).in('code', ['mie.calendrier', 'mie.collecte', 'mie.wikipedia', 'mie.trends_api', 'mie.detection']),
    growthDb().from('calendar_events')
      .select('code, year, name_fr, date_debut, date_pic, lead_days, marche, sujets, origine, actif')
      .eq('boutique_id', boutique).gte('date_pic', aujourdhui).order('date_pic').limit(12),
    growthDb().from('seasonal_profiles')
      .select('sujet_cle, source, annees_observees, semaine_pic, coefficient_pic, confiance, calcule_le')
      .eq('boutique_id', boutique).order('coefficient_pic', { ascending: false }).limit(30),
  ]);
  return {
    registre: SOURCES_MIE,
    opportunites: verifier(opportunites, 'opportunités') || [],
    sources: verifier(sources, 'sources') || [],
    imports: verifier(imports, 'imports') || [],
    a_confirmer: verifier(sujets, 'sujets') || [],
    taches: verifier(taches, 'tâches') || [],
    calendrier: verifier(evenements, 'calendrier') || [],
    profils: verifier(profils, 'profils') || [],
  };
}

export type ResultatImport =
  | { ok: true; deja: boolean; termes: string[]; points: number; du: string; au: string; granularite: string }
  | { ok: false; erreur: string };

/**
 * Import d'un CSV Google Trends. Idempotent : un fichier déjà importé
 * (même empreinte SHA-256) n'écrit rien. Sinon, la série de chaque terme
 * est remplacée en entier, car les valeurs ne se comparent qu'à
 * l'intérieur d'un même fichier.
 */
export async function importerTrends(boutique: string, contenu: string, fichier: string | null, admin: string): Promise<ResultatImport> {
  let lu;
  try { lu = lireCsvTrends(contenu); }
  catch (e: any) {
    if (e instanceof ErreurImport) return { ok: false, erreur: e.message };
    throw e;
  }
  const termes = lu.termes.map(t => t.brut);
  const deja = verifier(await growthDb().from('trends_imports').select('id')
    .eq('boutique_id', boutique).eq('empreinte', lu.empreinte).limit(1), 'imports') as any[];
  if (deja?.length) return { ok: true, deja: true, termes, points: 0, du: lu.du, au: lu.au, granularite: lu.granularite };

  const cles = lu.termes.map(t => t.cle);
  // Toute la série du terme est remplacée (bornes larges), quelle que soit la période du fichier.
  const points = await remplacerPoints(boutique, 'trends_manuel', '1900-01-01', '2999-12-31', lu.points, cles);
  verifier(await growthDb().from('trends_imports').insert({
    boutique_id: boutique, empreinte: lu.empreinte, fichier: fichier ? fichier.slice(0, 200) : null,
    termes, geo: lu.geo, granularite: lu.granularite, du: lu.du, au: lu.au, points, importe_par: admin,
  }), 'imports');
  await sourceReussie(boutique, 'trends_manuel', {
    mesure: 'Intérêt relatif 0–100 (import CSV), comparable seulement à l’intérieur d’un même fichier',
    dernier_import: { termes, du: lu.du, au: lu.au, geo: lu.geo, granularite: lu.granularite },
  }, 120);
  await journaliser({ boutique, event: 'settings_changed', actor: `admin:${admin}`, details: { import_trends: termes, points } }).catch(() => {});
  return { ok: true, deja: false, termes, points, du: lu.du, au: lu.au, granularite: lu.granularite };
}
