const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');
const { test } = require('node:test');
const ts = require('typescript');

/* /api/cron/sauvegarde avec des doublures : inventaire SQL de tous les
   schémas, pagination bornée, échecs signalés (207 + system_events),
   repli OpenAPI déclaré incomplet. Aucun réseau, aucune base. */

const root = path.resolve(__dirname, '..');
const SECRET = 'secret-de-test';

function loadRoute({ modules, fetch }) {
  const filename = path.join(root, 'src', 'app', 'api', 'cron', 'sauvegarde', 'route.ts');
  const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(code, {
    exports,
    require(name) {
      if (name === 'next/server') return { NextResponse: Object.assign(Response, { json: Response.json }) };
      if (name === 'zlib') return zlib;
      if (!Object.hasOwn(modules, name)) throw new Error(`Dépendance non simulée : ${name}`);
      return modules[name];
    },
    fetch: fetch ?? (() => { throw new Error('Réseau interdit dans ce test'); }),
    process: { env: { CRON_SECRET: SECRET, NEXT_PUBLIC_SUPABASE_URL: 'http://supabase.test', SUPABASE_SERVICE_ROLE_KEY: 'cle-test' } },
    Buffer,
    console: { error() {} },
  }, { filename });
  return exports;
}

/* Doublure de supabaseAdmin : tables = { 'public.orders': [...], ... } */
function doublure({ inventaire, tables = {}, erreurInventaire = null, pageForcee = null, fichiers = [] }) {
  const s = { rpc: [], envoi: null, supprimes: null, evenements: [], from: [] };
  const admin = {
    async rpc(nom, args) {
      s.rpc.push({ nom, args });
      if (nom === 'sauvegarde_inventaire_v1') return erreurInventaire ? { data: null, error: erreurInventaire } : { data: inventaire, error: null };
      if (nom === 'sauvegarde_page_v1') {
        if (pageForcee) return pageForcee(args);
        assert.ok(!('p_decalage' in args), 'plus jamais de décalage');
        const toutes = tables[`${args.p_schema}.${args.p_table}`] || [];
        const i = args.p_apres ? toutes.findIndex(r => r.id === args.p_apres.id) + 1 : 0;
        const lot = toutes.slice(i, i + 2); // pages de 2 pour exercer la pagination
        const suivant = lot.length ? { id: lot[lot.length - 1].id } : args.p_apres;
        return { data: { lignes: lot, suivant, fin: i + lot.length >= toutes.length }, error: null };
      }
      throw new Error('RPC inattendue ' + nom);
    },
    from(table) {
      s.from.push(table);
      if (table === 'system_events') return { insert: async (l) => { s.evenements.push({ direct: true, ...l }); return { error: null }; } };
      const lignes = tables[`public.${table}`] || [];
      const chaine = { select: () => chaine, range: async (a, b) => ({ data: lignes.slice(a, b + 1), error: null }) };
      return chaine;
    },
    auth: { admin: { listUsers: async () => ({ data: { users: [{ id: 'u1', email: 'admin@example.com', created_at: '2026-01-01', app_metadata: {}, user_metadata: {} }] }, error: null }) } },
    storage: {
      listBuckets: async () => ({ data: [{ name: 'sauvegardes' }] }),
      createBucket: async () => assert.fail('le bucket existe déjà'),
      from: () => ({
        upload: async (nom, gz) => { s.envoi = { nom, contenu: JSON.parse(zlib.gunzipSync(gz).toString('utf8')) }; return { error: null }; },
        // Comme le vrai stockage : le fichier qu'on vient d'envoyer figure dans la liste.
        list: async () => ({ data: [...new Set([...fichiers, ...(s.envoi ? [s.envoi.nom] : [])])].map(name => ({ name })) }),
        remove: async (noms) => { s.supprimes = noms; return { error: null }; },
      }),
    },
  };
  const systemEvents = { logSystemEvent: async (e) => { s.evenements.push({ direct: false, ...e }); } };
  return { s, modules: { '@/lib/supabase': { supabaseAdmin: admin }, '@/lib/system-events': systemEvents } };
}

const appel = (route, auth = `Bearer ${SECRET}`) => route.GET({ headers: new Headers(auth ? { authorization: auth } : {}) });
const t = (schema_nom, table_nom, extra = {}) => ({ schema_nom, table_nom, cle: ['id'], lisible: true, octets: 0, lignes_estimees: 0, ...extra });

test('sauvegarde : tous les schémas de l’inventaire SQL, clés nues pour public, qualifiées sinon, pagination complète', async () => {
  const { s, modules } = doublure({
    inventaire: [t('conversion_experiments', 'offer_trials'), t('growth', 'jobs'), t('public', 'live_carts'), t('public', 'orders')],
    tables: {
      'public.orders': [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }],
      'public.live_carts': [{ id: 'a' }],
      'growth.jobs': [{ id: 'j1' }, { id: 'j2' }],
      'conversion_experiments.offer_trials': [],
    },
    fichiers: ['2020-01-01.json.gz', '2020-01-02.incomplete.json.gz', '2099-01-01.json.gz', 'autre.txt'],
  });
  const res = await appel(loadRoute({ modules }));
  const corps = await res.json();
  assert.equal(res.status, 200, JSON.stringify(corps));
  assert.equal(corps.ok, true);
  assert.equal(corps.inventaire, 'sql');
  assert.equal(corps.tables, 5);
  assert.equal(corps.attendues, 5);
  assert.match(s.envoi.nom, /^\d{4}-\d{2}-\d{2}\.json\.gz$/, 'sauvegarde complète : nom du jour');
  assert.deepEqual(s.rpc.filter(r => r.nom === 'sauvegarde_page_v1' && r.args.p_table === 'orders').map(r => r.args.p_apres),
    [null, { id: 2 }, { id: 4 }], 'chaque page reprend après la dernière clé lue');
  const c = s.envoi.contenu;
  assert.equal(c.version, 2);
  assert.equal(c.complete, true);
  assert.deepEqual(Object.keys(c.tables).sort(), ['auth.users', 'conversion_experiments.offer_trials', 'growth.jobs', 'live_carts', 'orders']);
  assert.deepEqual(c.tables.orders.map(l => l.id), [1, 2, 3, 4, 5], 'les trois pages de orders');
  assert.equal(s.rpc.filter(r => r.nom === 'sauvegarde_page_v1' && r.args.p_table === 'orders').length, 3);
  assert.deepEqual(c.tables['growth.jobs'].map(l => l.id), ['j1', 'j2']);
  assert.ok(!s.from.some(x => x !== 'system_events'), 'aucune lecture REST quand l’inventaire SQL répond');
  assert.deepEqual(s.supprimes, ['2020-01-01.json.gz', '2020-01-02.incomplete.json.gz'], 'rotation après une sauvegarde complète, incomplètes comprises');
  assert.equal(s.evenements.length, 1);
  assert.equal(s.evenements[0].direct, true, 'bilan info écrit directement, sans alerte Sentry');
  assert.equal(s.evenements[0].level, 'info');
});

test('sauvegarde : table illisible et pagination bloquée → fichier « incomplete » écrit, aucune rotation, 207, erreur dans system_events', async () => {
  const { s, modules } = doublure({
    inventaire: [t('public', 'orders'), t('public', 'zz_secret', { lisible: false }), t('growth', 'bloquee'), t('growth', 'boucle')],
    tables: { 'public.orders': [{ id: 1 }] },
    pageForcee: (args) => args.p_table === 'bloquee'
      ? { data: { lignes: [], suivant: null, fin: false }, error: null }
      : args.p_table === 'boucle'
        ? { data: { lignes: [{ id: 1 }], suivant: { id: 1 }, fin: false }, error: null } // rend toujours la même clé
        : { data: { lignes: [{ id: 1 }], suivant: { id: 1 }, fin: true }, error: null },
    fichiers: ['2020-01-01.json.gz', '2020-01-02.incomplete.json.gz'],
  });
  const res = await appel(loadRoute({ modules }));
  const corps = await res.json();
  assert.equal(res.status, 207);
  assert.equal(corps.ok, false);
  assert.equal(corps.echecs.length, 3);
  assert.match(corps.echecs.join('|'), /zz_secret : lecture refusée/);
  assert.match(corps.echecs.join('|'), /growth\.bloquee : pagination bloquée/);
  assert.match(corps.echecs.join('|'), /growth\.boucle : pagination bloquée après 2 ligne/);
  assert.ok(!('growth.boucle' in s.envoi.contenu.tables), 'une table à la reprise bloquée est écartée entière, jamais à moitié');
  assert.ok(s.envoi, 'la partie lisible est quand même envoyée');
  assert.match(s.envoi.nom, /^\d{4}-\d{2}-\d{2}\.incomplete\.json\.gz$/, 'n’écrase jamais la complète du jour');
  assert.match(corps.fichier, /\.incomplete\.json\.gz$/);
  assert.equal(s.supprimes, null, 'aucune rotation : la dernière sauvegarde complète reste, quel que soit son âge');
  assert.deepEqual(corps.supprimees, []);
  assert.equal(s.envoi.contenu.complete, false);
  assert.equal(s.envoi.contenu.echecs.length, 3);
  assert.ok(!('zz_secret' in s.envoi.contenu.tables));
  const alerte = s.evenements.find(e => !e.direct);
  assert.equal(alerte.level, 'error');
  assert.equal(alerte.message, 'Sauvegarde incomplète');
  assert.equal(alerte.context.echecs.length, 3);
});

test('sauvegarde : longue panne → seules les 3 incomplètes les plus récentes restent, aucune complète touchée ; tables sans clé au bilan', async () => {
  const { s, modules } = doublure({
    inventaire: [t('public', 'orders'), t('public', 'journal_brut', { cle: null }), t('growth', 'bloquee')],
    tables: { 'public.orders': [{ id: 1 }], 'public.journal_brut': [] },
    pageForcee: (args) => args.p_table === 'bloquee'
      ? { data: null, error: { message: 'statement timeout' } }
      : { data: { lignes: [], suivant: null, fin: true }, error: null },
    fichiers: ['2026-11-01.json.gz', '2026-11-02.incomplete.json.gz', '2026-11-03.incomplete.json.gz',
      '2026-11-04.incomplete.json.gz', '2026-11-05.incomplete.json.gz', 'autre.txt'],
  });
  const res = await appel(loadRoute({ modules }));
  const corps = await res.json();
  assert.equal(res.status, 207);
  // Celle du jour + les 2 plus récentes restent ; la complète du 1er novembre, vieille de plus de 14 jours, reste aussi.
  assert.deepEqual(s.supprimes, ['2026-11-03.incomplete.json.gz', '2026-11-02.incomplete.json.gz']);
  assert.deepEqual(corps.sans_cle, ['journal_brut']);
  assert.deepEqual(s.evenements.find(e => !e.direct).context.sans_cle, ['journal_brut']);
});

test('sauvegarde : fonction d’inventaire absente → repli OpenAPI, déclaré incomplet (207)', async () => {
  const { s, modules } = doublure({
    inventaire: null,
    erreurInventaire: { code: 'PGRST202', message: 'Could not find the function public.sauvegarde_inventaire_v1' },
    tables: { 'public.orders': [{ id: 1 }, { id: 2 }] },
  });
  const fetch = async (url) => {
    assert.equal(url, 'http://supabase.test/rest/v1/');
    return { ok: true, json: async () => ({ definitions: { orders: {}, v_resume: {} } }) };
  };
  const res = await appel(loadRoute({ modules, fetch }));
  const corps = await res.json();
  assert.equal(res.status, 207);
  assert.equal(corps.inventaire, 'openapi');
  assert.match(corps.echecs[0], /repli sur l’OpenAPI/);
  assert.deepEqual(s.envoi.contenu.tables.orders.map(l => l.id), [1, 2]);
  assert.ok(!('v_resume' in s.envoi.contenu.tables), 'les vues restent exclues');
  assert.equal(s.envoi.contenu.inventaire, 'openapi');
  assert.ok(s.evenements.some(e => !e.direct && e.message === 'Sauvegarde incomplète'));
});

test('sauvegarde : autre erreur d’inventaire → 500, rien envoyé, erreur dans system_events ; sans secret → 401', async () => {
  const { s, modules } = doublure({ inventaire: null, erreurInventaire: { code: '57014', message: 'canceling statement due to statement timeout' } });
  const route = loadRoute({ modules });
  const res = await appel(route);
  assert.equal(res.status, 500);
  assert.equal(s.envoi, null);
  const alerte = s.evenements.find(e => !e.direct);
  assert.equal(alerte.message, 'Sauvegarde non écrite');
  assert.match(alerte.context.erreur, /statement timeout/);

  const refus = await appel(route, 'Bearer mauvais');
  assert.equal(refus.status, 401);
  const sans = await appel(route, null);
  assert.equal(sans.status, 401);
});

test('sauvegarde : seul « fonction d’inventaire absente » mène au repli ; une autre fonction ou relation absente → 500', async () => {
  for (const erreur of [
    { code: '42883', message: 'function public.sauvegarde_page_interne(text) does not exist' },
    { code: '42P01', message: 'relation "public.x" does not exist' },
    { code: 'XX000', message: 'could not find the function public.autre' },
  ]) {
    const { s, modules } = doublure({ inventaire: null, erreurInventaire: erreur });
    const res = await appel(loadRoute({ modules, fetch: () => assert.fail('aucun repli pour ' + erreur.code) }));
    assert.equal(res.status, 500, erreur.message);
    assert.equal(s.envoi, null);
  }
  const { modules } = doublure({
    inventaire: null,
    erreurInventaire: { code: '42883', message: 'function public.sauvegarde_inventaire_v1() does not exist' },
    tables: { 'public.orders': [{ id: 1 }] },
  });
  const fetch = async () => ({ ok: true, json: async () => ({ definitions: { orders: {} } }) });
  const res = await appel(loadRoute({ modules, fetch }));
  assert.equal(res.status, 207, 'la fonction d’inventaire elle-même : repli déclaré incomplet');
  assert.equal((await res.json()).inventaire, 'openapi');
});

test('sauvegarde : inventaire vide → 500 (jamais de fichier vide présenté comme réussi)', async () => {
  const { s, modules } = doublure({ inventaire: [] });
  const res = await appel(loadRoute({ modules }));
  assert.equal(res.status, 500);
  assert.equal(s.envoi, null);
});
