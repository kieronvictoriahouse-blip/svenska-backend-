import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { requireAuth } from '@/lib/auth';
import { BOUTIQUE_DEFAUT } from '@/lib/boutique';
import { COLONNES_COMMANDE, anonymes, assembler, chiffres, depuisCommande, depuisOperationnel, type Fiche, type PanierLive } from '@/lib/paniers-live';

export const dynamic = 'force-dynamic';

/* ═══════════════════════════════════════════════════════════════
   PANIERS LIVE — lecture pour l'écran /admin/paniers-live

   GET ?h=2 | 24 | 168 (7 jours au plus, comme l'ancien écran).
   - paniers de la voie opérationnelle (paniers_operationnels), seulement
     pour les bases que PANIERS_OP_MODE autorise (« accord » ; « tous » =
     aussi sans accord, sauf opposition) — même règle que /api/paniers/live ;
   - paniers arrivés à « Payer » : commandes web de la période, sans nom,
     e-mail ni adresse (colonnes jamais lues ici) ;
   - le reste en compteurs anonymes de la mesure P1 (voir anonymes()).
   Lecture seule : rien n'est écrit, rien n'est transmis à un moteur.
   Base juridique : PANIERS_LIVE_BASE_JURIDIQUE.md.
   ═══════════════════════════════════════════════════════════════ */

const HEURES = [2, 24, 168];

/* Même règle que POST /api/paniers/live et l'entretien quotidien. */
function basesOperationnelles(): string[] {
  const mode = String(process.env.PANIERS_OP_MODE || '').trim().toLowerCase();
  return mode === 'tous' ? ['accord', 'sans_accord'] : mode === 'accord' ? ['accord'] : [];
}

export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });

  const demande = Number(new URL(req.url).searchParams.get('h'));
  const h = HEURES.includes(demande) ? demande : 24;
  const maintenant = Date.now();
  const depuis = new Date(maintenant - h * 3600_000).toISOString();
  const bases = basesOperationnelles();
  const vide = Promise.resolve({ data: [] as any[], error: null as any });

  const [ops, commandes, resume] = await Promise.all([
    bases.length
      ? supabaseAdmin.from('paniers_operationnels')
        .select('panier_id, base, lignes, nb, valeur, statut, mouvements, cree_le, modifie_le')
        .eq('boutique_id', BOUTIQUE_DEFAUT).in('base', bases).gte('modifie_le', depuis).gt('nb', 0)
        // Étapes « vide » et « converti » (20261208200000) : réservées à l'écran Paniers en cours ; celui-ci reste inchangé.
        .in('statut', ['ouvert', 'paiement'])
        .order('modifie_le', { ascending: false }).limit(300)
      : vide,
    supabaseAdmin.from('orders').select(COLONNES_COMMANDE)
      .eq('boutique_id', BOUTIQUE_DEFAUT).gte('created_at', depuis).neq('status', 'cancelled')
      .order('created_at', { ascending: false }).limit(300),
    supabaseAdmin.rpc('paniers_mesure_resume_v1', { p_boutique: BOUTIQUE_DEFAUT }),
  ]);

  const lignesOps = (ops.error ? [] : ops.data || []) as any[];

  // Noms et photos des produits des paniers sous accord (identifiants catalogue seulement).
  const ids = new Set<string>();
  const ajouter = (v: unknown) => { const id = String(v ?? ''); if (/^[0-9a-f-]{36}$/i.test(id)) ids.add(id); };
  for (const o of lignesOps) {
    Object.keys(o.lignes || {}).forEach(ajouter);
    for (const m of Array.isArray(o.mouvements) ? o.mouvements : []) ajouter(m?.p);
  }
  const fiches: Record<string, Fiche> = {};
  if (ids.size) {
    const { data } = await supabaseAdmin.from('products').select('id, name_fr, image_url').in('id', Array.from(ids));
    for (const f of data || []) fiches[f.id] = { nom: f.name_fr ?? null, photo: f.image_url ?? null };
  }
  const fiche = (id: string): Fiche => fiches[id] || { nom: null, photo: null };

  /* Un panier sous accord arrivé à « Payer » n'est plus montré : sa commande
     le remplace. Cela évite de rapprocher à l'œil le détail sous accord (ses
     hésitations) d'une commande, donc d'une identité. Règles : assembler(). */
  const paniers: PanierLive[] = assembler(
    lignesOps.map(o => depuisOperationnel(o, fiche)).filter(p => p.items.length),
    ((commandes.error ? [] : commandes.data || []) as any[]).map(depuisCommande).filter((p): p is PanierLive => !!p && p.items.length > 0),
  );

  const mode = bases.length === 2 ? 'tous' : bases.length ? 'accord' : 'off';
  return NextResponse.json({
    genere_le: new Date(maintenant).toISOString(),
    heures: h,
    mode,
    chiffres: chiffres(paniers, maintenant),
    // Mesure anonyme exemptée, sans détail : ouverts depuis moins de 35 min, en sommeil sur 30 jours.
    anonymes: anonymes(resume.error ? null : (resume.data as any), lignesOps, mode, maintenant),
    erreurs: [ops.error && 'paniers sous accord', commandes.error && 'commandes', resume.error && 'compteurs anonymes'].filter(Boolean),
    paniers,
  });
}
