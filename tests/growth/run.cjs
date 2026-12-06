const { spawnSync } = require('node:child_process');
const { existsSync, globSync } = require('node:fs');
const { resolve } = require('node:path');

/* Recette Growth : un fichier à la fois (plusieurs PGlite en parallèle
   épuisent la mémoire WebAssembly), sans fichier .env ni clé réelle.
   Même garde que tests/recette/run.cjs du Conversion Engine ; à fusionner
   avec lui une fois les deux branches réunies. */

const racine = resolve(__dirname, '../..');
const envs = ['.env', '.env.local', '.env.development', '.env.development.local',
  '.env.production', '.env.production.local', '.env.test', '.env.test.local'];
const trouve = envs.find(nom => existsSync(resolve(racine, nom)));
if (trouve) {
  console.error('Lancer la recette Growth depuis un worktree sans ' + trouve + '.');
  process.exit(1);
}

const hote = new Set(['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
  'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'USERPROFILE', 'HOME']);
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => hote.has(k.toUpperCase())));
Object.assign(env, {
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'recette-anon-inutilisable',
  SUPABASE_SERVICE_ROLE_KEY: 'recette-service-inutilisable',
  NEXT_TELEMETRY_DISABLED: '1',
});

const demandes = process.argv.slice(2);
const fichiers = demandes.length ? demandes : [
  ...globSync('tests/growth-*.test.{cjs,mjs}', { cwd: racine }),
  ...globSync('tests/growth/**/*.test.{cjs,mjs}', { cwd: racine, exclude: ['**/node_modules/**'] }),
].sort();
if (!fichiers.length) {
  console.error('Aucun test Growth trouvé.');
  process.exit(1);
}

const r = spawnSync(process.execPath, [
  '--max-old-space-size=256', '--max-semi-space-size=4',
  '--test', '--test-concurrency=1', ...fichiers,
], { cwd: racine, env, stdio: 'inherit' });
if (r.error) console.error(r.error.message);
process.exitCode = r.status ?? 1;
