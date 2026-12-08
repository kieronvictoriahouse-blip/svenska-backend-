import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { requireAuth } from '@/lib/auth';
import { BOUTIQUE_DEFAUT } from '@/lib/boutique';
import {
  COLONNES_LUES, ETAPES, LIMITE_ECRAN, PERIODES, basesOperationnelles, construire, produitsCites,
  type Etape, type Fiche, type Periode,
} from '@/lib/paniers-en-cours';

export const dynamic = 'force-dynamic';

/* ═══════════════════════════════════════════════════════════════
   PANIERS EN COURS — lecture pour l'écran /admin/paniers-en-cours
   (fiche du titulaire du 8/12). Aucun outil MCP ne l'appelle : pas de
   contenu de panier vers les assistants IA (titulaire, 8/12 au soir).

   GET ?periode=aujourdhui | 7j  &etape=tous | ouvert | sommeil | paiement | vide | converti
       &limite=1..500
   Compte administrateur seulement (requireAuth). Lecture seule, sans export.
   Chaque panier de la voie opérationnelle que PANIERS_OP_MODE autorise
   (« accord » : visiteurs qui ont donné leur accord ; « tous » : aussi les
   autres, sauf opposition), sans identifiant ni donnée personnelle : règles
   et liste blanche dans lib/paniers-en-cours.ts. Ni la base de consentement
   ni l'identifiant du panier ne sont lus.
   ═══════════════════════════════════════════════════════════════ */

const MIGRATION = '20261208200000_paniers_en_cours';
/** Paniers lus au plus (les plus récemment créés) ; les plafonds en base en gardent 20 000 au plus. */
const LIGNES_MAX = 5000;

export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });

  const q = new URL(req.url).searchParams;
  const periode: Periode = (PERIODES as readonly string[]).includes(q.get('periode') || '') ? q.get('periode') as Periode : 'aujourdhui';
  const etape: Etape | 'tous' = (ETAPES as readonly string[]).includes(q.get('etape') || '') ? q.get('etape') as Etape : 'tous';
  const limite = Math.max(1, Math.min(LIMITE_ECRAN, Math.trunc(Number(q.get('limite'))) || LIMITE_ECRAN));
  const maintenant = Date.now();
  const bases = basesOperationnelles();
  const mode = bases.length === 2 ? 'tous' : bases.length ? 'accord' : 'off';
  const entetes = { 'Cache-Control': 'no-store' };
  const erreurs: string[] = [];

  const [conservation, lecture] = await Promise.all([
    supabaseAdmin.rpc('paniers_op_conservation_v1', { p_boutique: BOUTIQUE_DEFAUT }),
    bases.length
      ? supabaseAdmin.from('paniers_operationnels').select(COLONNES_LUES)
        .eq('boutique_id', BOUTIQUE_DEFAUT).in('base', bases)
        .order('cree_le', { ascending: false }).limit(LIGNES_MAX)
      : Promise.resolve({ data: [] as any[], error: null as any }),
  ]);
  if (conservation.error) erreurs.push(`durée de conservation illisible (migration ${MIGRATION} absente ?)`);
  if (lecture.error) erreurs.push('paniers illisibles');
  const lignes = (lecture.error ? [] : lecture.data || []) as any[];
  if (lignes.length >= LIGNES_MAX) erreurs.push(`plus de ${LIGNES_MAX} paniers gardés : les plus anciens ne sont pas lus, leurs numéros du jour peuvent être décalés`);

  // Noms et photos des produits cités (identifiants catalogue seulement).
  const fiches: Record<string, Fiche> = {};
  const ids = produitsCites(lignes);
  if (ids.length) {
    const { data, error } = await supabaseAdmin.from('products').select('id, name_fr, image_url').in('id', ids);
    if (error) erreurs.push('noms des produits illisibles');
    for (const f of (data || []) as any[]) fiches[f.id] = { nom: f.name_fr ?? null, photo: f.image_url ?? null };
  }
  const vue = construire(lignes, id => fiches[id] || { nom: null, photo: null }, maintenant, periode, etape, limite);

  return NextResponse.json({
    genere_le: new Date(maintenant).toISOString(),
    periode,
    etape,
    mode,
    conservation_jours: conservation.error ? null : Number(conservation.data) || null,
    ...vue,
    erreurs,
  }, { headers: entetes });
}
