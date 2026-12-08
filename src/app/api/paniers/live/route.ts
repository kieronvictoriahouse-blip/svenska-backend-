import { NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { BOUTIQUE_DEFAUT } from '@/lib/boutique';
import { effectiveUnitPrice, resolveDiscount } from '@/lib/product-price';

export const dynamic = 'force-dynamic';

/* ═══════════════════════════════════════════════════════════════
   PANIERS — écriture publique de la vitrine

   POST {
     v: 3,
     mesure?: { mid, action: 'etat' | 'paiement' | 'paye' | 'effacer', lignes?: { <produit>: quantité } },
     panier?: { sid, effacer: true }
            | { sid, statut }
            | { sid, items: [{ id, qty, name, price, photo }], page_type, lang, mobile, statut },
     op?: { pid, base: 'accord' | 'sans_accord', action: 'etat' | 'paiement' | 'paye' | 'effacer',
            lignes?: { <produit>: quantité }, seq?: numéro d'envoi croissant }
   }

   - mesure : mesure d'audience exemptée de consentement (CNIL 2020-091,
     art. 5), envoyée pour tout visiteur sauf opposition. mid est un
     identifiant aléatoire PROPRE AU PANIER (pas au navigateur), oublié au
     paiement ou au vidage. Seules les quantités par produit sont reçues :
     les prix sont relus ici au catalogue, jamais repris du navigateur.
     La base n'en tire que des compteurs ; aucun lien avec une commande.
   - panier : détail envoyé seulement avec l'accord du visiteur (live_carts,
     7 jours). Inchangé depuis la version 2. Remplacé par op quand la voie
     opérationnelle est ouverte (la vitrine efface alors sa ligne).
   - op : paniers en direct (PANIERS_OPERATIONNELS_ARCHITECTURE.md). pid est
     un identifiant aléatoire PROPRE AU PANIER, distinct des deux autres.
     Quantités seules reçues, prix relus ici. Gardé seulement si la base
     déclarée est permise par PANIERS_OP_MODE (absent = voie fermée,
     « accord » = accord seulement, « tous » = accord ou sans accord) ;
     l'effacement est toujours accepté.

   Les pages encore en cache envoient v: 2 (compteurs sans identifiant) :
   ils alimentent les mêmes compteurs, sans valeur, jusqu'à FIN_V2 seulement.
   Une erreur ne remonte jamais à la vitrine : le panier ne dépend pas de
   cette mesure.

   Contre le gonflement (l'en-tête Origin se forge hors navigateur) : un
   corps v3 qui porte plus d'une voie est ignoré (la vitrine les envoie
   toujours séparément), 200 articles au plus par envoi, et les plafonds
   horaires sont tenus en base (mesure_paniers_plafonds).
   ═══════════════════════════════════════════════════════════════ */

/** Dernier jour où les pages en cache (format v2) sont encore comptées. */
const FIN_V2 = Date.parse('2026-12-24T00:00:00+01:00');
const ARTICLES_MAX = 200;

const SID = /^[A-Za-z0-9-]{8,64}$/;
const MID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ID = /^[A-Za-z0-9-]{1,64}$/;
const PAGES = ['accueil', 'boutique', 'produit', 'panier', 'autre'];
const STATUTS = ['en_cours', 'paiement', 'paye'];
const ACTIONS = ['etat', 'paiement', 'paye', 'effacer'];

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
  if (lignes.reduce((s, l) => s + l.ajouts + l.retraits, 0) > ARTICLES_MAX) return { demarres: 0, lignes: [] };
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

type Mesure = { mid: string; action: string; quantites: Record<string, number> };

function lireMesure(m: any): Mesure | null {
  if (!m || typeof m !== 'object' || typeof m.mid !== 'string' || !MID.test(m.mid) || !ACTIONS.includes(m.action)) return null;
  const quantites: Record<string, number> = {};
  if ((m.action === 'etat' || m.action === 'paiement') && m.lignes && typeof m.lignes === 'object' && !Array.isArray(m.lignes)) {
    for (const [id, q] of Object.entries(m.lignes).slice(0, 60)) {
      const n = entier(q, 99);
      if (ID.test(id) && n > 0) quantites[id] = n;
    }
  }
  if (Object.values(quantites).reduce((s, q) => s + q, 0) > ARTICLES_MAX) return null;
  return { mid: m.mid.toLowerCase(), action: m.action, quantites };
}

/* Prix catalogue du jour (remise produit, sinon catégorie), comme /api/checkout.
   Le prix d'une variante n'est pas connu ici : le prix de base sert d'estimation.
   Un produit inconnu, inactif ou d'une autre boutique est ignoré. */
async function prixCatalogue(ids: string[]): Promise<Map<string, number>> {
  const prix = new Map<string, number>();
  if (!ids.length) return prix;
  const { data, error } = await supabaseAdmin.from('products')
    .select('id, price, discount_type, discount_value, discount_start, discount_end, categories(discount_type, discount_value, discount_start, discount_end)')
    .in('id', ids).eq('is_active', true).eq('boutique_id', BOUTIQUE_DEFAUT);
  if (error) throw new Error('catalogue indisponible');
  for (const p of (data || []) as any[]) {
    const categorie = Array.isArray(p.categories) ? p.categories[0] : p.categories;
    prix.set(String(p.id), effectiveUnitPrice(Number(p.price) || 0, resolveDiscount(p, categorie)));
  }
  return prix;
}

async function lignesAuCatalogue(quantites: Record<string, number>) {
  const ids = Object.keys(quantites).filter(id => /^[0-9a-f-]{36}$/i.test(id));
  const prix = await prixCatalogue(ids);
  return Object.fromEntries(ids.filter(id => prix.has(id)).map(id => [id, { q: quantites[id], p: prix.get(id)! }]));
}

async function enregistrerMesure(m: Mesure) {
  const lignes = m.action === 'etat' || m.action === 'paiement' ? await lignesAuCatalogue(m.quantites) : {};
  await supabaseAdmin.rpc('paniers_mesurer_v1', {
    p_boutique: BOUTIQUE_DEFAUT, p_mid: m.mid, p_action: m.action, p_lignes: lignes,
  });
}

/* Bases que le serveur accepte pour la voie opérationnelle. Même règle dans
   /api/admin/paniers et l'entretien quotidien (orc.paniers_entretien). */
function basesOperationnelles(): string[] {
  const mode = String(process.env.PANIERS_OP_MODE || '').trim().toLowerCase();
  return mode === 'tous' ? ['accord', 'sans_accord'] : mode === 'accord' ? ['accord'] : [];
}

type Op = { pid: string; base: string | null; action: string; quantites: Record<string, number>; seq: number | null };

function lireOp(o: any): Op | null {
  if (!o || typeof o !== 'object' || typeof o.pid !== 'string' || !MID.test(o.pid) || !ACTIONS.includes(o.action)) return null;
  const base = o.base === 'accord' || o.base === 'sans_accord' ? o.base : null;
  // Numéro d'envoi croissant de la vitrine : la base ignore un état plus ancien que celui gardé.
  const seq = Number.isInteger(o.seq) && o.seq >= 1 && o.seq <= 2_147_483_647 ? o.seq : null;
  const quantites: Record<string, number> = {};
  if ((o.action === 'etat' || o.action === 'paiement') && o.lignes && typeof o.lignes === 'object' && !Array.isArray(o.lignes)) {
    for (const [id, q] of Object.entries(o.lignes).slice(0, 60)) {
      const n = entier(q, 99);
      if (ID.test(id) && n > 0) quantites[id] = n;
    }
  }
  if (Object.values(quantites).reduce((s, q) => s + q, 0) > ARTICLES_MAX) return null;
  return { pid: o.pid.toLowerCase(), base, action: o.action, quantites, seq };
}

async function enregistrerOp(o: Op) {
  const bases = basesOperationnelles();
  const garde = (o.action === 'etat' || o.action === 'paiement') && o.base !== null && bases.includes(o.base);
  // Base refusée ou voie fermée : l'appel part sans lignes (et sans lecture du catalogue) ;
  // la base efface alors ce panier s'il existe encore.
  const lignes = garde ? await lignesAuCatalogue(o.quantites) : {};
  // Articles envoyés mais tous absents du catalogue actif (rupture masquée,
  // produit retiré) : ce n'est pas un vidage. Sans cette garde, la base
  // classerait le panier « vide » pour de bon (étape finale) alors que le
  // visiteur le garde. On n'écrit rien : le dernier état connu reste.
  if (garde && Object.keys(o.quantites).length > 0 && Object.keys(lignes).length === 0) return;
  await supabaseAdmin.rpc('paniers_op_enregistrer_v1', {
    p_boutique: BOUTIQUE_DEFAUT, p_panier: o.pid, p_base: o.base, p_action: o.action, p_lignes: lignes, p_bases: bases, p_seq: o.seq,
  });
}

export async function POST(req: Request) {
  const headers = cors(req);
  const ok = () => NextResponse.json({ ok: true }, { headers });
  try {
    if (!origineAutorisee(req.headers.get('origin'))) return ok();
    const brut = await req.text();
    if (brut.length > 20_000) return ok();
    const b = JSON.parse(brut || '{}');
    if (!b || (b.v !== 2 && b.v !== 3)) return ok();

    // Les voies ne voyagent jamais ensemble depuis la vitrine v3 : un tel corps est forgé.
    if (b.v === 3 && [b.mesure, b.panier, b.op].filter(x => x != null).length > 1) return ok();

    const travaux: Promise<unknown>[] = [];
    if (b.v === 3) {
      const mesure = lireMesure(b.mesure);
      if (mesure) travaux.push(enregistrerMesure(mesure));
      const op = lireOp(b.op);
      if (op) travaux.push(enregistrerOp(op));
    } else if (Date.now() < FIN_V2) {
      const { demarres, lignes } = lireEvenements(b.evenements);
      if (demarres || lignes.length) {
        travaux.push(Promise.resolve(supabaseAdmin.rpc('paniers_mesure_compteurs_v1', {
          p_boutique: BOUTIQUE_DEFAUT, p_demarres: demarres, p_lignes: lignes,
        })));
      }
    }
    const panier = lirePanier(b.panier);
    if (panier) {
      // Détail sous accord seulement : aucun compteur par cette voie (déjà comptés ci-dessus).
      travaux.push(Promise.resolve(supabaseAdmin.rpc('paniers_enregistrer_v1', { p_demarres: 0, p_lignes: [], p_panier: panier })));
    }
    await Promise.allSettled(travaux);
  } catch {
    /* migration absente, JSON invalide… */
  }
  return ok();
}
