import { NextRequest } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { estReponse, garde, reponse } from '@/lib/supply/api';
import { supplyDb, toutLire } from '@/lib/supply/db';
import { agregerLignes, type AxeEconomie, type LigneEconomie, resumeEconomie } from '@/lib/supply/rentabilite/economie';

export const dynamic = 'force-dynamic';

/* S06 · lecture de supply.economie_lignes (calculée chaque jour par
   supply.economie_lignes). Contribution AVANT acquisition (contrat C06
   v1) ; une commande sans contribution est comptée à part, jamais à 0. */

const AXES = new Set<AxeEconomie>(['produit', 'categorie', 'fournisseur', 'canal', 'mois']);
const JOUR = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const p = req.nextUrl.searchParams;
  const axe = (p.get('axe') || 'produit') as AxeEconomie;
  if (!AXES.has(axe)) return reponse({ error: 'axe invalide' }, 400);
  const du = p.get('du'), au = p.get('au');
  if ((du && !JOUR.test(du)) || (au && !JOUR.test(au))) return reponse({ error: 'période invalide' }, 400);
  const canal = p.get('canal');
  if (canal && !['web', 'market', 'unknown'].includes(canal)) return reponse({ error: 'canal invalide' }, 400);
  let lignes: LigneEconomie[];
  try {
    lignes = await toutLire((de, a) => {
      let q = supplyDb().from('economie_lignes').select('order_id, ligne, product_id, jour, canal, recette_minor, contribution_minor, etat, postes_manquants, categorie_id, fournisseur_id')
        .eq('boutique_id', g.boutique);
      if (du) q = q.gte('jour', du);
      if (au) q = q.lte('jour', au);
      if (canal) q = q.eq('canal', canal);
      return q.order('jour').order('order_id').order('ligne').range(de, a);
    }, 'économie') as LigneEconomie[];
  } catch (e: any) {
    if (/PGRST205|does not exist|Could not find the table/i.test(String(e?.message))) return reponse({ disponible: false, note: 'Migration 303 non appliquée' });
    return reponse({ error: String(e?.message || e) }, 500);
  }
  lignes = lignes.map(l => ({ ...l, recette_minor: Number(l.recette_minor), contribution_minor: l.contribution_minor === null ? null : Number(l.contribution_minor), jour: String(l.jour).slice(0, 10) }));
  const agregats = agregerLignes(lignes, axe).slice(0, 300);
  // Libellés lisibles pour les axes produit et catégorie (aucune donnée client).
  let libelles: Record<string, string> = {};
  if (axe === 'produit' || axe === 'categorie') {
    const ids = agregats.map(a => a.cle).filter(k => k !== 'non_renseigne');
    const table = axe === 'produit' ? 'products' : 'categories';
    const col = axe === 'produit' ? 'id, name_fr' : 'id, name_fr';
    for (let i = 0; i < ids.length; i += 150) {
      const r = await supabaseAdmin.from(table).select(col).in('id', ids.slice(i, i + 150));
      for (const x of (r.data || []) as any[]) libelles[x.id] = x.name_fr;
    }
  }
  return reponse({
    disponible: true, axe, du, au, canal,
    resume: resumeEconomie(lignes),
    agregats: agregats.map(a => ({ ...a, libelle: libelles[a.cle] || null })),
    note: 'Contribution avant acquisition (C06 v1). Valeurs « estimées » : coût catalogue courant et forfaits saisis.',
  });
}
