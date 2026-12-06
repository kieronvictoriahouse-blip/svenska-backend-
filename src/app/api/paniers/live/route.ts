import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

/* ═══════════════════════════════════════════════════════════════
   PANIERS EN COURS — écriture publique de la vitrine (version conforme)

   POST {
     v: 2,
     evenements?: { demarre?: true, lignes?: [{ id, ajouts, retraits }] },
     panier?: { sid, effacer: true }
            | { sid, statut }
            | { sid, items: [{ id, qty, name, price, photo }], page_type, lang, mobile, statut }
   }

   - evenements : compteurs anonymes, envoyés pour tout visiteur. Aucun
     identifiant : ni navigateur, ni IP, ni page.
   - panier : détail envoyé par la vitrine seulement si le visiteur a
     accepté la mesure d'audience. Le retrait de l'accord envoie effacer.

   Les anciens instantanés sans « v: 2 » (pages en cache) ne sont pas
   enregistrés. Le total est recalculé ici pour l'affichage seulement :
   /api/checkout reste la seule autorité sur les prix. Une erreur ne
   remonte jamais à la vitrine : le panier ne dépend pas de ce suivi.
   ═══════════════════════════════════════════════════════════════ */

const SID = /^[A-Za-z0-9-]{8,64}$/;
const ID = /^[A-Za-z0-9-]{1,64}$/;
const PAGES = ['accueil', 'boutique', 'produit', 'panier', 'autre'];
const STATUTS = ['en_cours', 'paiement', 'paye'];

function origineAutorisee(origine: string | null) {
  if (!origine) return false;
  const autorisees = [process.env.CONVERSION_CART_ALLOWED_ORIGIN, process.env.NEXT_PUBLIC_FRONT_URL]
    .filter(Boolean).map(u => { try { return new URL(String(u)).origin; } catch { return ''; } });
  return autorisees.includes(origine) || /^https:\/\/(www\.)?swedishcravings\.fr$/.test(origine);
}

function cors(req: Request) {
  const origine = req.headers.get('origin');
  return {
    'Access-Control-Allow-Origin': origine && origineAutorisee(origine) ? origine : 'https://www.swedishcravings.fr',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Cache-Control': 'no-store',
    Vary: 'Origin',
  };
}

export function OPTIONS(req: Request) {
  return new NextResponse(null, { status: 204, headers: cors(req) });
}

type Ligne = { id: string; ajouts: number; retraits: number };
type Article = { id: string; qty: number; name: string; price: number; photo: string | null };
const entier = (v: unknown, max: number) => Math.max(0, Math.min(max, Math.trunc(Number(v) || 0)));

function lireEvenements(e: any): { demarres: number; lignes: Ligne[] } {
  if (!e || typeof e !== 'object') return { demarres: 0, lignes: [] };
  const lignes: Ligne[] = (Array.isArray(e.lignes) ? e.lignes : []).slice(0, 60)
    .map((l: any) => ({ id: String(l?.id ?? ''), ajouts: entier(l?.ajouts, 99), retraits: entier(l?.retraits, 99) }))
    .filter((l: Ligne) => ID.test(l.id) && l.ajouts + l.retraits > 0);
  return { demarres: e.demarre === true ? 1 : 0, lignes };
}

function lirePanier(p: any): Record<string, unknown> | null {
  if (!p || typeof p !== 'object' || typeof p.sid !== 'string' || !SID.test(p.sid)) return null;
  if (p.effacer === true) return { sid: p.sid, effacer: true };
  const statut = STATUTS.includes(p.statut) ? p.statut : 'en_cours';
  if (!Array.isArray(p.items)) return STATUTS.includes(p.statut) ? { sid: p.sid, statut } : null;
  const items: Article[] = p.items.slice(0, 60).map((i: any) => ({
    id: String(i?.id ?? '').slice(0, 64),
    qty: entier(i?.qty, 999),
    name: String(i?.name ?? '').slice(0, 120),
    price: Math.max(0, Math.min(10_000, Number(i?.price) || 0)),
    photo: typeof i?.photo === 'string' && /^(https?:\/\/|\/)/.test(i.photo) ? i.photo.slice(0, 300) : null,
  })).filter((i: Article) => ID.test(i.id) && i.qty > 0);
  // Panier vidé : la ligne disparaît (rien à montrer, rien à conserver).
  if (!items.length) return { sid: p.sid, effacer: true };
  return {
    sid: p.sid,
    items,
    nb: items.reduce((s, i) => s + i.qty, 0),
    total: Math.round(items.reduce((s, i) => s + i.qty * i.price, 0) * 100) / 100,
    page_type: PAGES.includes(p.page_type) ? p.page_type : null,
    lang: ['fr', 'en', 'sv'].includes(p.lang) ? p.lang : null,
    mobile: typeof p.mobile === 'boolean' ? p.mobile : null,
    statut,
  };
}

export async function POST(req: Request) {
  const headers = cors(req);
  const ok = () => NextResponse.json({ ok: true }, { headers });
  try {
    if (!origineAutorisee(req.headers.get('origin'))) return ok();
    const brut = await req.text();
    if (brut.length > 20_000) return ok();
    const b = JSON.parse(brut || '{}');
    if (!b || b.v !== 2) return ok();
    const { demarres, lignes } = lireEvenements(b.evenements);
    const panier = lirePanier(b.panier);
    if (!demarres && !lignes.length && !panier) return ok();
    await supabaseAdmin.rpc('paniers_enregistrer_v1', { p_demarres: demarres, p_lignes: lignes, p_panier: panier });
  } catch {
    /* migration absente, JSON invalide… */
  }
  return ok();
}
