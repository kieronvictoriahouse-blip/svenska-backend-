import { NextRequest, NextResponse } from 'next/server';
import { gzipSync } from 'zlib';
import { supabaseAdmin } from '@/lib/supabase';
import { logSystemEvent } from '@/lib/system-events';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

/* ═══════════════════════════════════════════════════════════════
   SAUVEGARDE QUOTIDIENNE — toutes les tables, chaque nuit

   Le plan gratuit de Supabase ne sauvegarde rien. Le 01/10/2026, le
   projet a été restreint (quota de bande passante) : toute l'API était
   coupée, et la boutique n'a été sauvée que parce que l'accès Postgres
   direct répondait encore. On ne compte plus sur la chance.

   Chaque nuit : toutes les tables applicatives, TOUS schémas (public,
   growth, conversion_experiments, ops…), plus les comptes
   d'authentification sans mot de passe (l'API ne les donne pas), sont
   exportées en JSON, compressées, et rangées dans un bucket PRIVÉ
   `sauvegardes` du même projet, sous `AAAA-MM-JJ.json.gz`. On garde
   14 jours. Envoyer un fichier ne consomme pas le quota de bande
   passante (seuls les téléchargements comptent).

   Rétention (contre-audit Conversion du 07/12/2026) : une sauvegarde
   incomplète s'écrit sous `AAAA-MM-JJ.incomplete.json.gz`, n'écrase
   donc jamais une sauvegarde complète du même jour, et ne supprime
   aucune sauvegarde complète (seulement les incomplètes au-delà des 3
   plus récentes). La rotation à 14 jours ne tourne qu'après une
   sauvegarde complète : la dernière sauvegarde complète est toujours
   gardée, quel que soit son âge (si les sauvegardes échouent trois
   semaines, celle d'avant la panne reste là).

   Inventaire : sauvegarde_inventaire_v1() lit le catalogue. Jusqu'au
   07/12/2026, la liste venait de l'OpenAPI de PostgREST, qui ne montre
   que les tables publiques exposées : growth et les autres schémas
   n'étaient jamais sauvegardés, et rien ne le signalait. Si la fonction
   manque (migration non appliquée), repli sur l'OpenAPI, mais la
   sauvegarde est alors déclarée incomplète.

   Lecture : sauvegarde_page_v1(), triée par clé primaire, reprise après
   la dernière clé lue (aucune ligne perdue ni doublée si la vitrine
   écrit pendant la lecture) et bornée en lignes et en octets. Une
   sauvegarde incomplète (table illisible,
   temps épuisé, repli) est écrite quand même, répond 207 et laisse une
   erreur dans system_events : elle ne passe plus inaperçue.

   Clés du fichier : le nom nu pour le schéma public (compatible avec
   les sauvegardes d'avant), « schéma.table » pour les autres.

   Restauration : scripts/restaurer-sauvegarde.js (cible explicite,
   jamais implicite).

   Limites assumées : chaque table est lue à son tour, pas dans un même
   instantané. La sauvegarde vit dans le même projet : elle protège
   d'une erreur (suppression, mauvaise manipulation, migration ratée),
   pas de la perte du projet entier. Pour ça : télécharger de temps en
   temps une sauvegarde sur un autre support (cf. script de restauration,
   option --telecharger).
   ═══════════════════════════════════════════════════════════════ */

const BUCKET = 'sauvegardes';
const GARDER_JOURS = 14;
const GARDER_INCOMPLETES = 3;
const PAGE_LIGNES = 1000;
const PAGE_OCTETS = 4_000_000;
/* Au-delà, on arrête de lire pour avoir le temps d'envoyer le fichier
   avant la limite de 300 s de la fonction. */
const LECTURE_MAX_MS = 230_000;

type TableInventaire = {
  schema_nom: string;
  table_nom: string;
  cle: string[] | null;
  lisible: boolean;
  octets: number;
  lignes_estimees: number;
};

type Inventaire = { source: 'sql' | 'openapi'; tables: TableInventaire[] };

/* Seule l'absence de LA fonction d'inventaire (migration non appliquée)
   mène au repli. Toute autre panne (délai, droits, fonction interne
   manquante) fait échouer la sauvegarde, au lieu de passer pour une
   simple absence. */
function fonctionAbsente(error: any): boolean {
  if (error?.code === 'PGRST202') return true;
  return error?.code === '42883' && /sauvegarde_inventaire_v1/.test(String(error?.message || ''));
}

/* Nom de la table dans le fichier : nu pour public, qualifié sinon. */
function cleFichier(t: { schema_nom: string; table_nom: string }): string {
  return t.schema_nom === 'public' ? t.table_nom : `${t.schema_nom}.${t.table_nom}`;
}

async function tablesOpenApi(): Promise<string[]> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const cle = process.env.SUPABASE_SERVICE_ROLE_KEY!;
  const res = await fetch(`${url}/rest/v1/`, { headers: { apikey: cle, Authorization: `Bearer ${cle}` } });
  if (!res.ok) throw new Error(`OpenAPI PostgREST ${res.status}`);
  const j = await res.json();
  /* Les vues (v_…) se recalculent : on ne sauvegarde que les tables. */
  return Object.keys(j.definitions || {}).filter(t => !t.startsWith('v_')).sort();
}

async function inventaire(): Promise<Inventaire> {
  const { data, error } = await supabaseAdmin.rpc('sauvegarde_inventaire_v1');
  if (!error) return { source: 'sql', tables: (data || []) as TableInventaire[] };
  if (!fonctionAbsente(error)) throw new Error(`Inventaire des tables : ${error.message}`);
  const noms = await tablesOpenApi();
  return {
    source: 'openapi',
    tables: noms.map(t => ({ schema_nom: 'public', table_nom: t, cle: null, lisible: true, octets: 0, lignes_estimees: 0 })),
  };
}

/* Pagination par clé : chaque page reprend après la clé de la dernière
   ligne lue (« suivant »), jamais à un décalage. */
async function lirePages(t: TableInventaire, echeance: number): Promise<any[]> {
  const lignes: any[] = [];
  for (let apres: Record<string, unknown> | null = null; ;) {
    if (Date.now() > echeance) throw new Error(`${cleFichier(t)} : temps épuisé après ${lignes.length} ligne(s)`);
    const { data, error } = await supabaseAdmin.rpc('sauvegarde_page_v1', {
      p_schema: t.schema_nom, p_table: t.table_nom, p_apres: apres,
      p_max_lignes: PAGE_LIGNES, p_max_octets: PAGE_OCTETS,
    });
    if (error) throw new Error(`${cleFichier(t)} : ${error.message}`);
    const page = (data || {}) as { lignes?: any[]; suivant?: Record<string, unknown> | null; fin?: boolean };
    const lot = page.lignes || [];
    lignes.push(...lot);
    if (page.fin !== false) break;
    const suivant = page.suivant ?? null;
    if (!lot.length || !suivant || JSON.stringify(suivant) === JSON.stringify(apres)) {
      throw new Error(`${cleFichier(t)} : pagination bloquée après ${lignes.length} ligne(s)`);
    }
    apres = suivant;
  }
  return lignes;
}

/* Ancienne lecture, gardée pour le repli OpenAPI (schéma public). */
async function lireTableRest(table: string, echeance: number): Promise<any[]> {
  const lignes: any[] = [];
  for (let debut = 0; ; debut += PAGE_LIGNES) {
    if (Date.now() > echeance) throw new Error(`${table} : temps épuisé après ${lignes.length} ligne(s)`);
    const { data, error } = await supabaseAdmin.from(table).select('*').range(debut, debut + PAGE_LIGNES - 1);
    if (error) throw new Error(`${table} : ${error.message}`);
    lignes.push(...(data || []));
    if (!data || data.length < PAGE_LIGNES) break;
  }
  return lignes;
}

/* Bilan d'une nuit réussie : une ligne « info » dans system_events,
   sans alerte Sentry (une alerte chaque nuit serait du bruit). */
async function noterBilan(context: Record<string, unknown>) {
  try {
    await supabaseAdmin.from('system_events').insert({
      level: 'info', source: 'sauvegarde', message: 'Sauvegarde quotidienne écrite',
      fingerprint: 'sauvegarde:Sauvegarde quotidienne écrite', context,
    });
  } catch { /* le bilan ne doit jamais faire échouer la sauvegarde */ }
}

export async function GET(req: NextRequest) {
  /* Sans CRON_SECRET, la route était ouverte à tous : chaque appel relit
     TOUTE la base (quota de bande passante Supabase, déjà épuisé une
     fois le 01/10/2026). Même règle que cron/sync et cron/bank-sync. */
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: 'CRON_SECRET non configuré — définir la variable dans Vercel' }, { status: 500 });
  if (req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  }

  const debut = Date.now();
  const echeance = debut + LECTURE_MAX_MS;
  const jour = new Date().toISOString().slice(0, 10);
  const contenu: Record<string, any[]> = {};
  const echecs: string[] = [];

  try {
    const inv = await inventaire();
    if (inv.source === 'openapi') {
      echecs.push('inventaire : fonction sauvegarde_inventaire_v1 absente, repli sur l’OpenAPI (schéma public exposé seulement)');
    }
    if (!inv.tables.length) throw new Error('Inventaire vide : aucune table à sauvegarder');

    for (const t of inv.tables) {
      const cle = cleFichier(t);
      if (!t.lisible) { echecs.push(`${cle} : lecture refusée au rôle de service`); continue; }
      try {
        contenu[cle] = inv.source === 'sql' ? await lirePages(t, echeance) : await lireTableRest(t.table_nom, echeance);
      } catch (e: any) {
        echecs.push(e?.message || cle);
      }
    }

    /* Comptes : identité, rôle et métadonnées (pas de mot de passe —
       après une restauration, chacun le réinitialise). */
    const comptes: any[] = [];
    for (let page = 1; page < 50; page++) {
      const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage: 200 });
      if (error) { echecs.push(`auth.users : ${error.message}`); break; }
      comptes.push(...(data?.users || []).map(u => ({
        id: u.id, email: u.email, created_at: u.created_at,
        app_metadata: u.app_metadata, user_metadata: u.user_metadata,
      })));
      if (!data || data.users.length < 200) break;
    }
    contenu['auth.users'] = comptes;

    const complete = echecs.length === 0;
    const json = JSON.stringify({
      version: 2,
      cree_le: new Date().toISOString(),
      inventaire: inv.source,
      complete,
      echecs,
      tables: contenu,
    });
    const gz = gzipSync(Buffer.from(json, 'utf8'), { level: 9 });

    /* Bucket privé, créé au premier passage. */
    const { data: buckets } = await supabaseAdmin.storage.listBuckets();
    if (!(buckets || []).some(b => b.name === BUCKET)) {
      await supabaseAdmin.storage.createBucket(BUCKET, { public: false });
    }
    /* Une sauvegarde incomplète porte son propre nom : elle n'écrase
       jamais la sauvegarde complète du même jour. */
    const nom = complete ? `${jour}.json.gz` : `${jour}.incomplete.json.gz`;
    const { error: upErr } = await supabaseAdmin.storage.from(BUCKET)
      .upload(nom, gz, { contentType: 'application/gzip', upsert: true });
    if (upErr) throw new Error(`Envoi de la sauvegarde : ${upErr.message}`);

    /* Rotation après une sauvegarde complète : tout ce qui a plus de
       GARDER_JOURS jours part ; la plus récente des complètes (celle-ci)
       reste. Après une incomplète : aucune complète n'est touchée, et
       seules les GARDER_INCOMPLETES incomplètes les plus récentes restent
       (une longue panne ne remplit pas le stockage gratuit). */
    const { data: fichiers } = await supabaseAdmin.storage.from(BUCKET).list('', { limit: 1000 });
    const noms = (fichiers || []).map(f => f.name);
    let vieux: string[];
    if (complete) {
      const limite = new Date(Date.now() - GARDER_JOURS * 86400_000).toISOString().slice(0, 10);
      vieux = noms.filter(n => /^\d{4}-\d{2}-\d{2}(\.incomplete)?\.json\.gz$/.test(n) && n.slice(0, 10) < limite);
    } else {
      vieux = noms.filter(n => /^\d{4}-\d{2}-\d{2}\.incomplete\.json\.gz$/.test(n) && n !== nom)
        .sort().reverse().slice(GARDER_INCOMPLETES - 1);
    }
    if (vieux.length) await supabaseAdmin.storage.from(BUCKET).remove(vieux);
    /* Tables sans clé primaire : lues dans l'ordre physique, une ligne
       modifiée pendant la lecture peut y changer de place. Listées au
       bilan pour rester visibles. */
    const sansCle = inv.source === 'sql' ? inv.tables.filter(t => !t.cle?.length).map(cleFichier) : [];

    const lignes = Object.values(contenu).reduce((s, l) => s + l.length, 0);
    const bilan = {
      ok: complete,
      fichier: `${BUCKET}/${nom}`,
      inventaire: inv.source,
      tables: Object.keys(contenu).length,
      attendues: inv.tables.length + 1,
      lignes,
      taille_ko: Math.round(gz.length / 1024),
      supprimees: vieux,
      sans_cle: sansCle,
      duree_s: Math.round((Date.now() - debut) / 100) / 10,
      echecs,
    };
    if (echecs.length) {
      await logSystemEvent({
        level: 'error', source: 'sauvegarde', message: 'Sauvegarde incomplète',
        context: { fichier: bilan.fichier, inventaire: inv.source, tables: bilan.tables, attendues: bilan.attendues, echecs: echecs.slice(0, 30), sans_cle: sansCle },
      });
    } else {
      await noterBilan({ fichier: bilan.fichier, tables: bilan.tables, lignes, taille_ko: bilan.taille_ko, duree_s: bilan.duree_s, sans_cle: sansCle });
    }
    return NextResponse.json(bilan, { status: echecs.length ? 207 : 200 });
  } catch (e: any) {
    console.error('[cron/sauvegarde]', e?.message || e);
    await logSystemEvent({
      level: 'error', source: 'sauvegarde', message: 'Sauvegarde non écrite',
      context: { erreur: String(e?.message || e).slice(0, 500), echecs: echecs.slice(0, 30) },
    });
    return NextResponse.json({ ok: false, erreur: e?.message || String(e), echecs }, { status: 500 });
  }
}
