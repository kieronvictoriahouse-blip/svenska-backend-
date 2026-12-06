import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { requireAuth } from '@/lib/auth';

export const dynamic = 'force-dynamic';

/* ═══════════════════════════════════════════════════════════════
   PANIERS EN COURS — lecture pour l'écran /admin/paniers

   GET ?h=24 (24 par défaut, 168 max) →
   - agregats : compteurs anonymes de tous les visiteurs sur la période
     (paniers démarrés, articles ajoutés et retirés, produits en tête) ;
   - paniers : détail des visiteurs qui ont accepté la mesure d'audience,
     7 jours au plus, sans lien vers une commande.
   Cette lecture ne modifie rien : la purge a lieu à l'écriture
   (paniers_enregistrer_v1).
   ═══════════════════════════════════════════════════════════════ */

const MIGRATION = '20261206190000_paniers_conformes';
type Somme = { produit_id: string; ajouts: number; retraits: number; demarres: number };

export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });

  const h = Math.min(168, Math.max(1, Number(new URL(req.url).searchParams.get('h')) || 24));
  const maintenant = Date.now();
  const depuis = new Date(maintenant - h * 3600_000).toISOString();
  const heureDebut = new Date(Math.floor((maintenant - h * 3600_000) / 3600_000) * 3600_000).toISOString();

  const [detail, compteurs] = await Promise.all([
    supabaseAdmin.from('live_carts')
      .select('sid, items, nb, total, page_type, lang, mobile, statut, created_at, updated_at')
      .gte('updated_at', depuis).gt('nb', 0)
      .order('updated_at', { ascending: false }).limit(200),
    supabaseAdmin.from('paniers_agregats')
      .select('produit_id, ajouts, retraits, demarres')
      .gte('heure', heureDebut).limit(20000),
  ]);
  if (detail.error || compteurs.error) {
    /* Migration pas encore passée : l'écran le dit au lieu de planter. */
    return NextResponse.json({ paniers: [], agregats: null, migration: MIGRATION });
  }

  const parProduit = new Map<string, { ajouts: number; retraits: number }>();
  let demarres = 0;
  let ajouts = 0;
  let retraits = 0;
  for (const c of (compteurs.data || []) as Somme[]) {
    if (c.produit_id === '') { demarres += c.demarres; continue; }
    const p = parProduit.get(c.produit_id) || { ajouts: 0, retraits: 0 };
    p.ajouts += c.ajouts; p.retraits += c.retraits;
    parProduit.set(c.produit_id, p);
    ajouts += c.ajouts; retraits += c.retraits;
  }
  const tete = Array.from(parProduit.entries())
    .sort((a, b) => b[1].ajouts - a[1].ajouts || b[1].retraits - a[1].retraits).slice(0, 12);
  const fiches: Record<string, { name_fr: string; image_url: string | null }> = {};
  const ids = tete.map(([id]) => id).filter(id => /^[0-9a-f-]{36}$/i.test(id));
  if (ids.length) {
    const { data } = await supabaseAdmin.from('products').select('id, name_fr, image_url').in('id', ids);
    for (const p of data || []) fiches[p.id] = { name_fr: p.name_fr, image_url: p.image_url ?? null };
  }

  return NextResponse.json({
    maintenant: new Date(maintenant).toISOString(),
    agregats: {
      demarres, ajouts, retraits,
      produits: tete.map(([id, s]) => ({ id, nom: fiches[id]?.name_fr || null, photo: fiches[id]?.image_url || null, ...s })),
    },
    paniers: (detail.data || []).map(p => ({ ...p, total: Number(p.total) })),
  });
}
