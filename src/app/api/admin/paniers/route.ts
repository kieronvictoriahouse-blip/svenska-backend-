import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { requireAuth } from '@/lib/auth';
import { BOUTIQUE_DEFAUT, codeBoutique } from '@/lib/boutique';

export const dynamic = 'force-dynamic';

/* ═══════════════════════════════════════════════════════════════
   PANIERS — lecture pour l'écran /admin/paniers

   GET ?h=24 (1 à 2 160 heures, soit 90 jours) → quatre niveaux, sans mélange :
   - maintenant : photographie anonyme des paniers ouverts de TOUS les
     visiteurs (mesure exemptée) : nombres, valeurs, produits. Totaux
     seulement, calculés dans la base (paniers_mesure_resume_v1) ;
   - periode : compteurs anonymes de la période (démarrés, ajouts,
     retraits, passages au paiement, payés, vidés, abandonnés) ;
   - commandes : paiements commencés à « Payer » (données de commande,
     base contractuelle) et liste des commandes non payées, avec lien vers
     la fiche commande ;
   - paniers : détail des visiteurs qui ont donné leur accord, 7 jours au
     plus, sans lien vers une commande.
   La mesure anonyme n'est jamais rapprochée des commandes ni du détail.
   Cette lecture ne modifie rien.
   ═══════════════════════════════════════════════════════════════ */

const MIGRATIONS = ['20261206190000_paniers_conformes', '20261207010000_paniers_mesure'];
const PAYEES = ['paid', 'confirmed', 'preparing', 'partial', 'shipped', 'delivered', 'refunded'];
const nombre = (v: unknown) => Number(v) || 0;
const jourParis = (ms: number) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

type Fiche = { nom: string | null; photo: string | null };

export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });

  const url = new URL(req.url);
  const h = Math.min(2160, Math.max(1, Math.trunc(Number(url.searchParams.get('h')) || 24)));
  const boutique = codeBoutique(url.searchParams.get('boutique') || BOUTIQUE_DEFAUT);
  const maintenant = Date.now();
  const depuis = new Date(maintenant - h * 3600_000).toISOString();
  const detailDepuis = new Date(maintenant - Math.min(h, 168) * 3600_000).toISOString();

  const [resume, periode, jours, nonPayees, detail] = await Promise.all([
    supabaseAdmin.rpc('paniers_mesure_resume_v1', { p_boutique: boutique }),
    supabaseAdmin.rpc('paniers_mesure_periode_v1', { p_boutique: boutique, p_depuis: depuis, p_par_heure: h <= 48 }),
    supabaseAdmin.from('paniers_commandes_jour_v1')
      .select('jour, paiements_commences, payes, abandonnes, en_attente, valeur_commencee, valeur_payee')
      .eq('boutique_id', boutique).gte('jour', jourParis(maintenant - h * 3600_000)).order('jour', { ascending: true }).limit(400),
    supabaseAdmin.from('orders')
      .select('id, order_number, status, total, created_at')
      .eq('boutique_id', boutique).eq('is_test', false).in('status', ['pending', 'abandoned'])
      .gte('created_at', depuis).order('created_at', { ascending: false }).limit(100),
    // Le détail sous accord n'existe que pour la boutique par défaut (vitrine Swedish Cravings).
    boutique === BOUTIQUE_DEFAUT
      ? supabaseAdmin.from('live_carts')
        .select('sid, items, nb, total, page_type, lang, mobile, statut, created_at, updated_at')
        .gte('updated_at', detailDepuis).gt('nb', 0)
        .order('updated_at', { ascending: false }).limit(200)
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (resume.error || periode.error || jours.error || detail.error) {
    /* Migration pas encore passée : l'écran le dit au lieu de planter. */
    return NextResponse.json({ maintenant: null, periode: null, commandes: null, paniers: [], migration: MIGRATIONS.join(' + ') });
  }

  const m = (resume.data || {}) as any;
  const p = (periode.data || {}) as any;

  // Noms et photos des produits cités (identifiants catalogue seulement).
  const ids = new Set<string>();
  for (const l of [...(m.produits || []), ...(p.produits_ajoutes || []), ...(p.produits_retires || [])]) {
    const id = String(l.id ?? l.produit_id ?? '');
    if (/^[0-9a-f-]{36}$/i.test(id)) ids.add(id);
  }
  const fiches: Record<string, Fiche> = {};
  if (ids.size) {
    const { data } = await supabaseAdmin.from('products').select('id, name_fr, image_url').in('id', Array.from(ids));
    for (const f of data || []) fiches[f.id] = { nom: f.name_fr ?? null, photo: f.image_url ?? null };
  }
  const nomme = (id: string) => fiches[id] || { nom: null, photo: null };

  const lignesJours = (jours.data || []) as any[];
  const somme = (cle: string) => lignesJours.reduce((s, j) => s + nombre(j[cle]), 0);

  return NextResponse.json({
    genere_le: new Date(maintenant).toISOString(),
    heures: h,
    maintenant: {
      actifs: nombre(m.actifs), actifs_valeur: nombre(m.actifs_valeur), actifs_articles: nombre(m.actifs_articles),
      actifs_au_paiement: nombre(m.actifs_au_paiement),
      en_sommeil: nombre(m.en_sommeil), en_sommeil_valeur: nombre(m.en_sommeil_valeur),
      en_sommeil_au_paiement: nombre(m.en_sommeil_au_paiement),
      tranches: m.tranches || {},
      produits: (m.produits || []).map((l: any) => ({
        id: l.id, ...nomme(l.id), quantite: nombre(l.quantite), paniers: nombre(l.paniers), quantite_active: nombre(l.quantite_active),
      })).sort((a: any, b: any) => b.quantite - a.quantite),
    },
    periode: {
      demarres: nombre(p.demarres), ajouts: nombre(p.ajouts), retraits: nombre(p.retraits),
      valeur_ajoutee: nombre(p.valeur_ajoutee), valeur_retiree: nombre(p.valeur_retiree),
      au_paiement: nombre(p.au_paiement), payes: nombre(p.payes), valeur_payee: nombre(p.valeur_payee),
      vides: nombre(p.vides), abandonnes: nombre(p.abandonnes), valeur_abandonnee: nombre(p.valeur_abandonnee),
      produits_ajoutes: (p.produits_ajoutes || []).map((l: any) => ({ id: l.produit_id, ...nomme(l.produit_id), ajouts: nombre(l.ajouts), valeur: nombre(l.valeur_ajoutee) })),
      produits_retires: (p.produits_retires || []).map((l: any) => ({ id: l.produit_id, ...nomme(l.produit_id), retraits: nombre(l.retraits), valeur: nombre(l.valeur_retiree) })),
      serie: (p.serie || []).map((s: any) => ({ t: s.t, demarres: nombre(s.demarres), ajouts: nombre(s.ajouts), au_paiement: nombre(s.au_paiement), payes: nombre(s.payes) })),
    },
    commandes: {
      // Jours entiers de Paris : la période affichée commence au début du premier jour.
      paiements_commences: somme('paiements_commences'), payes: somme('payes'), abandonnes: somme('abandonnes'),
      en_attente: somme('en_attente'), valeur_commencee: somme('valeur_commencee'), valeur_payee: somme('valeur_payee'),
      non_payees: nonPayees.error ? [] : (nonPayees.data || []).map((o: any) => ({
        id: o.id, numero: o.order_number, statut: o.status, total: nombre(o.total), cree_le: o.created_at,
      })),
      statuts_payes: PAYEES,
    },
    paniers: (detail.data || []).map((c: any) => ({ ...c, total: nombre(c.total) })),
  });
}
