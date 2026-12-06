import { NextRequest } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { estReponse, garde, reponse } from '@/lib/supply/api';
import { supplyDb, toutLire } from '@/lib/supply/db';
import { comparer, relevesDeLignes } from '@/lib/supply/fournisseurs/prix';

export const dynamic = 'force-dynamic';

/* S04 · Comparaison des prix en couronnes par produit (dernier prix,
   meilleur magasin, variation depuis le premier relevé). Lecture seule. */

export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  let lignes: any[];
  try {
    lignes = await toutLire((de, a) => supplyDb().from('prix_fournisseurs')
      .select('product_id, magasin, releve_le, prix_sek, change_estime, change_realise, source, source_ref')
      .eq('boutique_id', g.boutique).order('product_id').order('releve_le').order('source_ref').range(de, a), 'prix fournisseurs');
  } catch (e: any) {
    return reponse({ indisponible: true, error: String(e?.message || e) }, 503);
  }
  const comp = comparer(relevesDeLignes(lignes));
  const ids = comp.map(c => c.productId);
  const noms = new Map<string, string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await supabaseAdmin.from('products').select('id, name_fr').in('id', ids.slice(i, i + 200));
    for (const p of data || []) noms.set(p.id, p.name_fr);
  }
  const produits = comp
    .map(c => ({ ...c, nom: noms.get(c.productId) ?? null }))
    .sort((a, b) => (b.variation ?? -Infinity) - (a.variation ?? -Infinity));
  return reponse({ releves: lignes.length, produits });
}
