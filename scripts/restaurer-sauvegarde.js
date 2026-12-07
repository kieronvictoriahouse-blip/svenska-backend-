#!/usr/bin/env node
/* ═══════════════════════════════════════════════════════════════
   RESTAURATION D'UNE SAUVEGARDE QUOTIDIENNE

   Les sauvegardes sont écrites chaque nuit par /api/cron/sauvegarde
   dans le bucket privé `sauvegardes` (AAAA-MM-JJ.json.gz, 14 jours).

   1) Télécharger une sauvegarde sur ce poste (à faire de temps en
      temps : une copie hors du projet protège aussi de sa perte) :
        node scripts/restaurer-sauvegarde.js --telecharger 2026-10-07 \
          --source-url-env NEXT_PUBLIC_SUPABASE_URL --source-cle-env SUPABASE_SERVICE_ROLE_KEY

   2) Restaurer dans une base (accès Postgres direct, cible EXPLICITE) :
        node scripts/restaurer-sauvegarde.js --fichier 2026-10-07.json.gz \
          --cible-env NEW_DATABASE_URL [--tables orders,growth.jobs] [--remplacer --confirmer]

      · par défaut : FUSION — n'ajoute que les lignes absentes
        (ON CONFLICT DO NOTHING), rien n'est écrasé ni supprimé ;
      · --remplacer --confirmer : vide les tables visées puis les
        recharge entièrement (les deux options sont exigées exprès).
      · Les déclencheurs et contrôles de clés étrangères sont suspendus
        le temps de la restauration (session_replication_role = replica),
        pour que l'ordre des tables n'importe pas et qu'aucun automatisme
        (stock, emails…) ne se relance.
      · Les comptes (auth.users) ne sont PAS restaurés : la sauvegarde
        n'a pas les mots de passe. Ils servent d'inventaire.
      · Après chaque table, ses séquences (identités, serial) sont
        avancées au plus grand numéro restauré, jamais reculées : les
        insertions suivantes reprennent sans collision.
      · Données personnelles : une sauvegarde peut contenir des détails
        déjà purgés en base (paniers individuels de plus de 7 jours,
        commandes avant anonymisation). Après une restauration, relancer
        l'entretien des paniers et l'anonymisation pour les purger à
        nouveau (cf. PANIERS_VISIBILITE_RGPD.md).
      · Une sauvegarde incomplète s'appelle AAAA-MM-JJ.incomplete.json.gz
        (--telecharger 2026-10-07.incomplete pour la récupérer).
      · Depuis la version 2 du fichier (07/12/2026), les tables hors du
        schéma public portent leur schéma (« growth.jobs ») ; le nom nu
        reste celui du schéma public.

   Prérequis : le paquet `pg` (npm i -D pg, ou NODE_PATH vers un dossier
   qui le contient).
   ═══════════════════════════════════════════════════════════════ */

const fs = require('fs');
const path = require('path');
const { gunzipSync } = require('zlib');

const arg = (nom, defaut = '') => {
  const i = process.argv.indexOf('--' + nom);
  return i > -1 ? String(process.argv[i + 1] || '') : defaut;
};
const drapeau = nom => process.argv.includes('--' + nom);
const RACINE = path.join(__dirname, '..');
/* Lu seulement au moment d'en avoir besoin : le module se charge (et se
   teste) sans fichier d'environnement. */
let env = null;
const lireEnv = cle => {
  if (env === null) env = fs.readFileSync(path.join(RACINE, '.env.local'), 'utf8');
  return ((env.match(new RegExp('^' + cle + '=(.*)$', 'm')) || [])[1] || '').trim().replace(/^["']|["']$/g, '');
};

/** « orders » → public.orders ; « growth.jobs » → growth.jobs. */
function cible(cle) {
  const i = cle.indexOf('.');
  return i === -1 ? { schema: 'public', table: cle } : { schema: cle.slice(0, i), table: cle.slice(i + 1) };
}

/** Tables à restaurer : tout sauf les comptes (schéma auth), filtre éventuel. */
function tablesARestaurer(svg, filtre) {
  return Object.keys(svg.tables || {}).filter(t => cible(t).schema !== 'auth' && (!filtre || filtre.has(t)));
}

const id = s => '"' + String(s).replace(/"/g, '""') + '"';

/**
 * Après le chargement d'une table : chaque séquence qui lui appartient
 * (identité ou serial) est avancée au plus grand numéro présent.
 * Sans cela, une restauration dans une base NEUVE garde les numéros
 * d'origine (OVERRIDING SYSTEM VALUE) mais laisse la séquence à 1 :
 * la première insertion suivante échoue sur une clé en double
 * (contre-audit Conversion du 07/12/2026). Une séquence déjà plus loin
 * (fusion dans une base vivante) n'est jamais reculée.
 * Renvoie { colonne: valeur posée } pour les séquences avancées.
 */
async function recalerSequences(c, qualifie) {
  const posees = {};
  const colonnes = (await c.query(
    `select a.attname as col, pg_get_serial_sequence($1::text, a.attname) as seq
       from pg_attribute a
      where a.attrelid = $1::text::regclass and a.attnum > 0 and not a.attisdropped
        and a.atttypid in ('int2'::regtype, 'int4'::regtype, 'int8'::regtype)`, [qualifie])).rows;
  for (const { col, seq } of colonnes) {
    if (!seq) continue;
    const max = (await c.query(`select max(${id(col)})::bigint as m from ${qualifie}`)).rows[0].m;
    if (max === null || max === undefined) continue;
    /* seq vient du catalogue (pg_get_serial_sequence), déjà cité. */
    const etat = (await c.query(`select last_value::bigint as v, is_called from ${seq}`)).rows[0];
    const atteint = BigInt(etat.v) - (etat.is_called ? 0n : 1n);
    if (BigInt(max) > atteint) {
      await c.query('select setval($1::regclass, $2::bigint, true)', [seq, String(max)]);
      posees[col] = String(max);
    }
  }
  return posees;
}

/**
 * Restaure `svg` dans la base de `c` (client à la pg : query(sql, params)
 * → { rows, rowCount }), dans UNE transaction. Renvoie le détail par table.
 */
async function restaurerDans(c, svg, { filtre = null, remplacer = false, journal = () => {} } = {}) {
  const tables = tablesARestaurer(svg, filtre);
  const detail = [];
  await c.query('begin');
  try {
    await c.query('set local session_replication_role = replica');
    for (const t of tables) {
      const { schema, table } = cible(t);
      const qualifie = id(schema) + '.' + id(table);
      const lignes = svg.tables[t] || [];
      const existe = (await c.query('select to_regclass($1) as r', [qualifie])).rows[0].r;
      if (!existe) { journal(`  ${t} : absente de la cible, ignorée`); detail.push({ table: t, absente: true }); continue; }
      if (remplacer) await c.query(`delete from ${qualifie}`);
      /* Colonnes réellement inscriptibles : une colonne CALCULÉE (generated
         always as …) refuse toute valeur — inbox_messages.has_attachment
         l'a montré au premier test. Une identité « always » exige
         OVERRIDING SYSTEM VALUE pour garder ses numéros d'origine. */
      const cols = (await c.query(
        `select column_name, is_identity, identity_generation from information_schema.columns
          where table_schema = $1 and table_name = $2 and is_generated = 'NEVER'
          order by ordinal_position`, [schema, table])).rows;
      const liste = cols.map(x => id(x.column_name)).join(', ');
      const forcer = cols.some(x => x.is_identity === 'YES' && x.identity_generation === 'ALWAYS') ? ' overriding system value' : '';
      let ajoutees = 0;
      for (let i = 0; i < lignes.length; i += 500) {
        const lot = lignes.slice(i, i + 500);
        /* json_populate_recordset convertit chaque champ dans le type de
           sa colonne (uuid, jsonb, tableaux, dates…) : pas de mapping à
           maintenir, et une colonne ajoutée depuis reste à NULL. */
        const r = await c.query(
          `insert into ${qualifie} (${liste})${forcer} select ${liste} from json_populate_recordset(null::${qualifie}, $1::json) on conflict do nothing`,
          [JSON.stringify(lot)]);
        ajoutees += r.rowCount;
      }
      const sequences = await recalerSequences(c, qualifie);
      journal(`  ${t.padEnd(34)} ${String(lignes.length).padStart(5)} dans la sauvegarde · ${String(ajoutees).padStart(5)} écrite(s)`);
      detail.push({ table: t, lues: lignes.length, ecrites: ajoutees, sequences });
    }
    await c.query('commit');
    return detail;
  } catch (e) {
    await c.query('rollback');
    throw e;
  }
}

async function telecharger(jour) {
  const url = lireEnv(arg('source-url-env', 'NEXT_PUBLIC_SUPABASE_URL'));
  const cle = lireEnv(arg('source-cle-env', 'SUPABASE_SERVICE_ROLE_KEY'));
  if (!url || !cle) throw new Error('URL ou clé source introuvable dans .env.local');
  if (!/^\d{4}-\d{2}-\d{2}(\.incomplete)?$/.test(jour)) throw new Error('Jour attendu : AAAA-MM-JJ ou AAAA-MM-JJ.incomplete');
  const res = await fetch(`${url}/storage/v1/object/sauvegardes/${jour}.json.gz`, {
    headers: { apikey: cle, Authorization: `Bearer ${cle}` },
  });
  if (!res.ok) throw new Error(`Téléchargement ${res.status} : ${(await res.text()).slice(0, 200)}`);
  const sortie = path.join(RACINE, '..', '..', '_sauvegardes', `${jour}.json.gz`);
  fs.mkdirSync(path.dirname(sortie), { recursive: true });
  fs.writeFileSync(sortie, Buffer.from(await res.arrayBuffer()));
  console.log('Sauvegarde téléchargée :', sortie);
}

function connexion(cle) {
  const brut = lireEnv(cle);
  const m = brut.match(/^postgres(?:ql)?:\/\/([^:]+):(.*)@([^@:\/]+):(\d+)\/([^?\s]+)/);
  if (!m) throw new Error(`${cle} absente de .env.local ou mal formée`);
  let pw = m[2];
  try { pw = decodeURIComponent(pw); } catch { /* en clair */ }
  const local = /^(localhost|127\.0\.0\.1)$/.test(m[3]);
  return { user: m[1], password: pw, host: m[3], port: +m[4], database: m[5], ssl: local ? false : { rejectUnauthorized: false } };
}

async function restaurer() {
  const fichier = arg('fichier');
  const cibleEnv = arg('cible-env');
  if (!fichier || !cibleEnv) throw new Error('--fichier et --cible-env sont requis (la cible est toujours explicite).');
  const remplacer = drapeau('remplacer');
  if (remplacer && !drapeau('confirmer')) throw new Error('--remplacer vide les tables : ajouter --confirmer pour le vouloir vraiment.');

  const chemin = fs.existsSync(fichier) ? fichier : path.join(RACINE, '..', '..', '_sauvegardes', fichier);
  const svg = JSON.parse(gunzipSync(fs.readFileSync(chemin)).toString('utf8'));
  const filtre = arg('tables') ? new Set(arg('tables').split(',').map(s => s.trim())) : null;
  const tables = tablesARestaurer(svg, filtre);
  console.log(`Sauvegarde du ${svg.cree_le} (version ${svg.version || 1}) — ${tables.length} table(s) → ${cibleEnv} (${remplacer ? 'REMPLACEMENT' : 'fusion'})`);
  if (svg.complete === false) console.log('ATTENTION : sauvegarde marquée incomplète —', (svg.echecs || []).join(' | '));

  const { Client } = require('pg');
  const c = new Client(connexion(cibleEnv));
  await c.connect();
  try {
    await restaurerDans(c, svg, { filtre, remplacer, journal: l => console.log(l) });
    console.log('Restauration terminée.');
  } finally {
    await c.end();
  }
}

if (require.main === module) {
  (async () => {
    if (arg('telecharger')) return telecharger(arg('telecharger'));
    return restaurer();
  })().catch(e => { console.error('ÉCHEC :', e.message); process.exit(1); });
}

module.exports = { restaurerDans, recalerSequences, tablesARestaurer, cible };
