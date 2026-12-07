import { growthDb, verifier } from '../db';
import { journaliser } from '../journal';
import { sourceReussie } from '../sources';
import { remplacerPoints } from './taches';
import { SOURCES_MIE } from './sources/internes';
import { ErreurImport, lireCsvTrends } from './sources/trends-csv';
import { ErreurImportConcurrence, lireCsvConcurrence } from './concurrence';
import { retirerAutorisation } from './veille/api';
import { syntheseDeLecture } from './synthese';

/* Données de l'écran Croissance → Marché, et import CSV Trends.
   Lecture seule sur la file (opportunités MIE ouvertes) ; l'import
   n'écrit que dans le schéma growth. */

const SOURCES_ECRAN = ['gsc', 'mie_gsc', 'suggestions_clients', 'alertes_stock', 'paniers_agregats', 'trends_manuel', 'trends_api', 'wikipedia_vues', 'calendrier', 'concurrents', 'nouveautes_suede'];

export async function donneesEcranMarche(boutique: string) {
  const aujourdhui = new Date().toISOString().slice(0, 10);
  const [opportunites, sources, imports, sujets, taches, evenements, profils, concurrents, observations, syntheses] = await Promise.all([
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
      .eq('boutique_id', boutique).in('code', ['mie.calendrier', 'mie.collecte', 'mie.wikipedia', 'mie.trends_api', 'mie.detection', 'mie.synthese']),
    growthDb().from('calendar_events')
      .select('code, year, name_fr, date_debut, date_pic, lead_days, marche, sujets, origine, actif')
      .eq('boutique_id', boutique).gte('date_pic', aujourdhui).order('date_pic').limit(12),
    growthDb().from('seasonal_profiles')
      .select('sujet_cle, source, annees_observees, semaine_pic, coefficient_pic, confiance, calcule_le')
      .eq('boutique_id', boutique).order('coefficient_pic', { ascending: false }).limit(30),
    growthDb().from('competitors')
      .select('code, nom, url, pays, role, positionnement, collecte, collecte_auto_statut, collecte_auto_note, valide, valide_le, actif')
      .eq('boutique_id', boutique).order('role').order('code'),
    growthDb().from('v_concurrence_derniere')
      .select('competitor_code, competitor_nom, observe_le, type, libelle, prix_eur, prix_barre_eur, disponible, nouveaute, seuil_livraison_eur, frais_livraison_eur, url')
      .eq('boutique_id', boutique).order('observe_le', { ascending: false }).limit(100),
    growthDb().from('mie_syntheses')
      .select('semaine, genere_le, source, modele, motif, texte, priorites')
      .eq('boutique_id', boutique).order('semaine', { ascending: false }).limit(1),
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
    concurrents: verifier(concurrents, 'concurrents') || [],
    observations: verifier(observations, 'observations') || [],
    // Table de 20261207220000 : absente tant que la migration n'est pas appliquée, l'écran reste lisible ;
    // toute autre erreur remonte.
    synthese: syntheseDeLecture(syntheses),
  };
}

export type ResultatImportConcurrence =
  | { ok: true; deja: boolean; lignes: number; concurrents: string[] }
  | { ok: false; erreur: string };

/**
 * Import d'observations concurrentes (CSV saisi par un administrateur).
 * Idempotent par empreinte ; tout ou rien ; un code de concurrent
 * inconnu refuse le fichier. Une observation du même jour, type et
 * produit remplace la précédente ; les jours antérieurs restent
 * (historique).
 */
export async function importerConcurrence(boutique: string, contenu: string, fichier: string | null, admin: string, aujourdhui: string): Promise<ResultatImportConcurrence> {
  let lu;
  try { lu = lireCsvConcurrence(contenu, aujourdhui); }
  catch (e: any) {
    if (e instanceof ErreurImportConcurrence) return { ok: false, erreur: e.message };
    throw e;
  }
  const deja = verifier(await growthDb().from('competitor_imports').select('id')
    .eq('boutique_id', boutique).eq('empreinte', lu.empreinte).limit(1), 'imports concurrence') as any[];
  if (deja?.length) return { ok: true, deja: true, lignes: 0, concurrents: lu.concurrents };
  const connus = verifier(await growthDb().from('competitors').select('code, role')
    .eq('boutique_id', boutique).in('code', lu.concurrents), 'concurrents') as any[];
  const codes = new Set((connus || []).map(c => c.code));
  const inconnus = lu.concurrents.filter(c => !codes.has(c));
  if (inconnus.length) return { ok: false, erreur: `Concurrent inconnu : ${inconnus.join(', ')} (à créer d’abord dans la liste)` };

  const imp = verifier(await growthDb().from('competitor_imports').insert({
    boutique_id: boutique, empreinte: lu.empreinte, fichier: fichier ? fichier.slice(0, 200) : null, lignes: lu.observations.length, importe_par: admin,
  }).select('id').single(), 'imports concurrence') as any;
  const lignes = lu.observations.map(o => ({ boutique_id: boutique, ...o, origine: 'csv', import_id: imp.id, collecte_le: new Date().toISOString() }));
  try {
    for (let i = 0; i < lignes.length; i += 500) {
      verifier(await growthDb().from('competitor_observations').upsert(lignes.slice(i, i + 500),
        { onConflict: 'boutique_id,competitor_code,observe_le,type,sujet_cle_k' }), 'observations concurrence');
    }
  } catch (e) {
    // Sans transaction côté PostgREST : on retire l'empreinte pour que le
    // même fichier puisse être réimporté (les lots déjà écrits seront
    // réécrits à l'identique, la clé du jour les rend idempotents).
    await growthDb().from('competitor_imports').delete().eq('id', imp.id);
    throw e;
  }
  const roles = new Map((connus || []).map(c => [c.code, c.role]));
  const suedoises = lu.observations.filter(o => roles.get(o.competitor_code) === 'enseigne_suedoise').length;
  const couverture = { dernier_import: { lignes: lu.observations.length, concurrents: lu.concurrents }, collecte: 'manuelle (CSV)' };
  if (lu.observations.length - suedoises > 0) await sourceReussie(boutique, 'concurrents', couverture, 45);
  if (suedoises > 0) await sourceReussie(boutique, 'nouveautes_suede', couverture, 45);
  await journaliser({ boutique, event: 'settings_changed', actor: `admin:${admin}`, details: { import_concurrence: lu.concurrents, lignes: lu.observations.length } }).catch(() => {});
  return { ok: true, deja: false, lignes: lu.observations.length, concurrents: lu.concurrents };
}

/** Validation (ou retrait) d'un concurrent par le titulaire : journalisée. */
export async function validerConcurrent(boutique: string, code: string, valide: boolean, admin: string) {
  if (!/^[a-z0-9_]{1,40}$/.test(code)) return { ok: false as const, erreur: 'Code invalide' };
  const maintenant = new Date().toISOString();
  // Un concurrent retiré perd d'abord son autorisation de collecte automatique (contrainte competitors_auto_autorisee).
  if (!valide) await retirerAutorisation(boutique, code);
  const r = verifier(await growthDb().from('competitors')
    .update(valide ? { valide: true, valide_par: admin, valide_le: maintenant, updated_at: maintenant } : { valide: false, valide_par: null, valide_le: null, updated_at: maintenant })
    .eq('boutique_id', boutique).eq('code', code).select('code, valide'), 'concurrents') as any[];
  if (!r?.length) return { ok: false as const, erreur: 'Concurrent inconnu' };
  await journaliser({ boutique, event: 'settings_changed', actor: `admin:${admin}`, details: { concurrent: code, valide } }).catch(() => {});
  return { ok: true as const, code, valide };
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
