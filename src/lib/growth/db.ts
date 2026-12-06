import { supabaseAdmin } from '@/lib/supabase';

/* Accès au schéma privé « growth », toujours avec la clé de service.
   Le schéma doit figurer dans les schémas exposés de l'API Supabase ;
   aucun droit n'y est donné à anon ni à authenticated (migration 100),
   la clé publique ne peut donc rien y lire. */
export function growthDb() {
  return supabaseAdmin.schema('growth');
}

/** Lève l'erreur PostgREST avec un contexte lisible. */
export function verifier<T>(r: { data: T; error: { message: string } | null }, contexte: string): T {
  if (r.error) throw new Error(`${contexte} : ${r.error.message}`);
  return r.data;
}

/* PostgREST plafonne une lecture à 1000 lignes, sans erreur : lecture
   par pages dans un ordre stable (même raison que lib/velocity.ts). */
export async function toutLire<T = any>(
  requete: (de: number, a: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  contexte: string,
): Promise<T[]> {
  const PAGE = 1000;
  const out: T[] = [];
  for (let de = 0; ; de += PAGE) {
    const r = await requete(de, de + PAGE - 1);
    if (r.error) throw new Error(`${contexte} : ${r.error.message}`);
    out.push(...(r.data || []));
    if (!r.data || r.data.length < PAGE) return out;
  }
}
