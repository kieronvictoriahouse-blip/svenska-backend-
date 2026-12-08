/* Chargement des modules MCP pour les tests : TypeScript transpilé à la
   volée, client Supabase remplacé par une doublure (aucune base réelle,
   aucun réseau). */
const path = require('node:path');
const { chargerTs, racine } = require('../growth/charger-ts.cjs');

function fausseBase() {
  // Requête chaînable qui ne renvoie rien : suffit aux modules qui ne lisent qu'à l'appel.
  const requete = () => {
    const r = new Proxy(function () {}, {
      get(_c, p) {
        if (p === 'then') return (ok) => ok({ data: [], error: null });
        return () => r;
      },
      apply() { return r; },
    });
    return r;
  };
  return { from: requete, schema: () => ({ from: requete, rpc: requete }), rpc: requete, auth: { getUser: async () => ({ data: { user: null } }), admin: { listUsers: async () => ({ data: { users: [] }, error: null }) } }, storage: { from: requete } };
}

const supabaseDouble = { supabase: fausseBase(), supabaseAdmin: fausseBase(), fausseBase };
const cache = new Map();
/* Le cache est indexé par chemin absolu : toute forme d'import
   ('./supabase', '../supabase', '@/lib/supabase'…) tombe sur la doublure. */
cache.set(path.join(racine, 'src', 'lib', 'supabase.ts'), { exports: supabaseDouble });
const charger = (f) => chargerTs(f, { '@/lib/supabase': supabaseDouble }, cache);

module.exports = { charger, fausseBase, supabaseDouble };
