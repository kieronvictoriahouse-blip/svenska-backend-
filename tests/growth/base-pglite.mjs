import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { uuid_ossp } from '@electric-sql/pglite/contrib/uuid_ossp';

/* Base PostgreSQL éphémère (PGlite) : schéma historique, seed neutre,
   puis toutes les migrations postérieures au snapshot, Growth comprise.
   Aucun réseau, aucun projet hébergé, aucune donnée réelle. */

export const racine = resolve(import.meta.dirname, '../..');
export const migrations = resolve(racine, 'supabase/migrations');
const DERNIERE_DU_SNAPSHOT = 54;
const DATEE_DU_SNAPSHOT = '20260503_customer_profiles.sql';

export async function fichier(db, chemin) {
  try { await db.exec(await readFile(chemin, 'utf8')); }
  catch (e) { throw new Error('Échec dans ' + chemin + ' : ' + e.message, { cause: e }); }
}

export async function base() {
  const db = new PGlite({ extensions: { pgcrypto, uuid_ossp } });
  await fichier(db, resolve(import.meta.dirname, 'supabase-fixture.sql'));
  await fichier(db, resolve(racine, 'install/schema.sql'));
  await db.exec('SET search_path = public, extensions; SET check_function_bodies = true;');
  await fichier(db, resolve(racine, 'install/seed.sql'));
  const liste = (await readdir(migrations)).filter(f => f.endsWith('.sql')).sort();
  for (const m of liste) {
    if (m === DATEE_DU_SNAPSHOT) continue;
    const n = Number((m.match(/^(\d+)_/) || [])[1]);
    if (n <= DERNIERE_DU_SNAPSHOT) continue;
    await fichier(db, resolve(migrations, m));
  }
  return db;
}

export const valeur = async (db, sql, params) => (await db.query(sql, params)).rows[0];

/** Ramène la base à l'état « après la migration n » : retours arrière des
 *  migrations numérotées suivantes, de la plus récente à la plus ancienne.
 *  Refuse si l'une d'elles n'a pas de retour arrière. */
export async function revenirA(db, n) {
  const suivantes = (await readdir(migrations)).filter(f => /^\d+_.*\.sql$/.test(f) && Number(f.match(/^(\d+)_/)[1]) > n && Number(f.match(/^(\d+)_/)[1]) < 10_000)
    .sort((a, b) => Number(b.match(/^(\d+)_/)[1]) - Number(a.match(/^(\d+)_/)[1]));
  const retours = new Set(await readdir(resolve(racine, 'supabase/rollback')));
  for (const m of suivantes) {
    const retour = m.replace(/\.sql$/, '_down.sql');
    if (!retours.has(retour)) throw new Error('Retour arrière manquant : ' + retour);
    await fichier(db, resolve(racine, 'supabase/rollback', retour));
  }
}
