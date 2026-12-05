import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { boutiqueDeRequete } from '@/lib/boutique';
import { composition } from '@/lib/lots';

/* ═══════════════════════════════════════════════════════════════
   ARRIVAGE — ce que la vitrine annonce après une rentrée de marchandise

   Lu par la carte « Arrivage » du site (js/sd-arrivage.js), sans jeton.
   Source : le journal de stock (reason = 'reception'), qu'écrivent l'écran
   des tickets de caisse et les réceptions de commandes d'achat. Rien à
   publier à la main : un ticket validé suffit.

   Pour chaque produit réapprovisionné dans la fenêtre :
     — « nouveau » : fiche créée peu avant sa première entrée de la fenêtre ;
     — « retour »  : il était à zéro (ou moins) juste avant cette entrée.
   Un simple complément de stock n'est pas une nouvelle : il n'apparaît pas.
   L'annonce s'éteint seule FENETRE_JOURS après la dernière entrée.

   Ne renvoie que des identifiants : la vitrine a déjà le catalogue public
   (nom, photo, prix, remise) et refait elle-même le filtre « épuisé ».
   ═══════════════════════════════════════════════════════════════ */

const FENETRE_JOURS = 10;
const NOUVEAU_JOURS = 30;
const MAX_PRODUITS = 8;
const JOUR = 86_400_000;

type Entree = { avant: number | null; premiere: number; derniere: number };

export async function GET(req: NextRequest) {
  const depuis = new Date(Date.now() - FENETRE_JOURS * JOUR).toISOString();

  const { data: mouvements, error } = await supabaseAdmin
    .from('stock_movements')
    .select('product_id, delta, quantity, qty_before, created_at')
    .eq('reason', 'reception')
    .gte('created_at', depuis)
    .order('created_at', { ascending: true })
    .limit(2000);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  const parProduit = new Map<string, Entree>();
  for (const m of mouvements || []) {
    const hausse = m.delta != null ? Number(m.delta) : Number(m.quantity);
    if (!m.product_id || !(hausse > 0)) continue;
    const t = Date.parse(m.created_at);
    const e = parProduit.get(m.product_id);
    if (!e) parProduit.set(m.product_id, { avant: m.qty_before == null ? null : Number(m.qty_before), premiere: t, derniere: t });
    else e.derniere = Math.max(e.derniere, t);
  }

  const vide = () => NextResponse.json({ arrivage: null }, { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=900' } });
  if (!parProduit.size) return vide();

  const { data: produits, error: pErr } = await supabaseAdmin
    .from('products')
    .select('id, created_at, stock, track_stock, image_url, bundle_items')
    .in('id', Array.from(parProduit.keys()))
    .eq('is_active', true)
    .eq('boutique_id', boutiqueDeRequete(req));
  if (pErr) return NextResponse.json({ error: pErr.message }, { status: 500 });

  const annonces: { id: string; type: 'nouveau' | 'retour'; t: number }[] = [];
  for (const p of produits || []) {
    const e = parProduit.get(p.id);
    if (!e || !p.image_url || composition(p.bundle_items)) continue;
    if (p.track_stock && !(Number(p.stock) > 0)) continue;       // déjà reparti
    const nouveau = Date.parse(p.created_at) >= e.premiere - NOUVEAU_JOURS * JOUR;
    const retour = !nouveau && e.avant != null && e.avant <= 0;
    if (nouveau || retour) annonces.push({ id: p.id, type: nouveau ? 'nouveau' : 'retour', t: e.derniere });
  }
  if (!annonces.length) return vide();

  // Le plus récent d'abord ; à date égale, les nouveautés avant les retours.
  annonces.sort((a, b) => (b.t - a.t) || (a.type === b.type ? 0 : a.type === 'nouveau' ? -1 : 1));
  const derniere = new Date(annonces[0].t);
  const jour = derniere.toLocaleDateString('en-CA', { timeZone: 'Europe/Paris' });
  const retenus = annonces.slice(0, MAX_PRODUITS);

  return NextResponse.json({
    arrivage: {
      date: derniere.toISOString(),
      /* Clé de « déjà vu » côté visiteur : change dès qu'un nouvel arrivage
         complète la liste, pour que la carte se rouvre une fois. */
      cle: `${jour}-${retenus.length}`,
      produits: retenus.map(({ id, type }) => ({ id, type })),
    },
  }, { headers: { 'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=900' } });
}
