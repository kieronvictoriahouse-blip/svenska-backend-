const { spawnSync } = require('node:child_process');
const { existsSync, globSync } = require('node:fs');
const { resolve } = require('node:path');

const root = resolve(__dirname, '../..');
const dotenvFiles = [
  '.env', '.env.local',
  '.env.development', '.env.development.local',
  '.env.production', '.env.production.local',
  '.env.test', '.env.test.local',
];
const dotenv = dotenvFiles.find(name => existsSync(resolve(root, name)));
if (dotenv) {
  console.error('Lancer la recette depuis un worktree sans ' + dotenv + '.');
  process.exitCode = 1;
} else {
  const hostVariables = new Set([
    'PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'COMSPEC',
    'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL', 'USERPROFILE', 'HOME',
  ]);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => hostVariables.has(key.toUpperCase())),
  );
  Object.assign(env, {
    NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:1',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'recette-anon-inutilisable',
    SUPABASE_SERVICE_ROLE_KEY: 'recette-service-inutilisable',
    NEXT_TELEMETRY_DISABLED: '1',
  });

  const requested = process.argv.slice(2);
  const testFiles = requested.length ? requested : globSync('tests/**/*.test.{js,cjs,mjs,ts,cts,mts}', {
    cwd: root,
    exclude: ['**/node_modules/**'],
  }).sort();
  if (!testFiles.length) {
    console.error('Aucun test de recette trouvé.');
    process.exit(1);
  }
  const args = [
    '--max-old-space-size=256', '--max-semi-space-size=4',
    '--require', resolve(__dirname, 'loopback-only.cjs'),
    '--test', '--test-concurrency=1',
    ...testFiles,
  ];
  const result = spawnSync(process.execPath, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error) {
    console.error(result.error.message);
  }
  process.exitCode = result.status ?? 1;
}
