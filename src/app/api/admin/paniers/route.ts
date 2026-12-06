import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { requireAuth } from '@/lib/auth';
import { BOUTIQUE_DEFAUT, codeBoutique } from '@/lib/boutique';

export const dynamic = 'force-dynamic';

/* ═══════════════════════════════════════════════════════════════
   PANIERS — lecture pour l'écran /admin/paniers

   GET ?h=24 (24 à 2 160 heures, soit 1 à 90 jours) → quatre niveaux, sans mélange :
   - maintenant : photographie des paniers ouverts de TOUS les visiteurs, en
     statistiques anonymes (mesure exemptée) : totaux calculés dans la base
     (paniers_mesure_resume_v1), valeurs et produits masqués sous 3 paniers ;
   - periode : compteurs de la période (démarrés, ajouts, retraits, passages
     au paiement, payés vus sur la page de confirmation, vidés). Détail par
     produit et montants masqués sous 3 paniers démarrés. Les abandons ne
     sont comptés qu'après 30 jours sans activité : ils ne sont donnés que
     pour une période d'au moins 30 jours ;
   - commandes : paiements commencés à « Payer », en nombres et montants par
     jour (données de commande, base contractuelle), caisse exclue. Aucune
     commande nominative sur cet écran : la liste est dans /admin/commandes ;
   - paniers : détail des visiteurs qui ont donné leur accord, 7 jours au
     plus, sans lien vers une commande.
   La mesure n'est jamais rapprochée des commandes ni du détail.
   Cette lecture ne modifie rien.
   ═══════════════════════════════════════════════════════════════ */

const MIGRATIONS = ['20261206190000_paniers_conformes', '20261207010000_paniers_mesure'];
const PAYEES = ['paid', 'confirmed', 'preparing', 'partial', 'shipped', 'delivered', 'refunded'];
const HEURES_ABANDON = 720;
const nombre = (v: unknown) => Number(v) || 0;
const ouNul = (v: unknown) => (v === null || v === undefined ? null : Number(v) || 0);
const jourParis = (ms: number) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

type Fiche = { nom: string | null; photo: string | null };

export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });

  const url = new URL(req.url);
  const h = Math.min(2160, Math.max(24, Math.trunc(Number(url.searchParams.get('h')) || 24)));
  const boutique = codeBoutique(url.searchParams.get('boutique') || BOUTIQUE_DEFAUT);
  const maintenant = Date.now();
  const depuis = new Date(maintenant - h * 3600_000).toISOString();
  const detailDepuis = new Date(maintenant - Math.min(h, 168) * 3600_000).toISOString();

  const [resume, periode, jours, detail] = await Promise.all([
    supabaseAdmin.rpc('paniers_mesure_resume_v1', { p_boutique: boutique }),
    supabaseAdmin.rpc('paniers_mesure_periode_v1', { p_boutique: boutique, p_depuis: depuis, p_par_heure: h <= 48 }),
    supabaseAdmin.from('paniers_commandes_jour_v1')
      .select('jour, canal, paiements_commences, payes, abandonnes, en_attente, valeur_commencee, valeur_payee')
      .eq('boutique_id', boutique).neq('canal', 'market')
      .gte('jour', jourParis(maintenant - h * 3600_000)).order('jour', { ascending: true }).limit(800),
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
  const abandonsVisibles = h >= HEURES_ABANDON;

  return NextResponse.json({
    genere_le: new Date(maintenant).toISOString(),
    heures: h,
    seuil: 3,
    maintenant: {
      actifs: nombre(m.actifs), actifs_valeur: ouNul(m.actifs_valeur), actifs_articles: ouNul(m.actifs_articles),
      actifs_au_paiement: ouNul(m.actifs_au_paiement),
      en_sommeil: nombre(m.en_sommeil), en_sommeil_valeur: ouNul(m.en_sommeil_valeur),
      en_sommeil_au_paiement: ouNul(m.en_sommeil_au_paiement),
      tranches: m.tranches || {},
      produits: (m.produits || []).map((l: any) => ({
        id: l.id, ...nomme(l.id), quantite: nombre(l.quantite), paniers: nombre(l.paniers),
      })).sort((a: any, b: any) => b.quantite - a.quantite),
    },
    periode: {
      masque: p.masque === true,
      demarres: nombre(p.demarres), ajouts: nombre(p.ajouts), retraits: nombre(p.retraits),
      valeur_ajoutee: ouNul(p.valeur_ajoutee), valeur_retiree: ouNul(p.valeur_retiree),
      au_paiement: nombre(p.au_paiement), payes_confirmation: nombre(p.payes), valeur_payee_confirmation: ouNul(p.valeur_payee),
      vides: nombre(p.vides),
      abandonnes: abandonsVisibles ? nombre(p.abandonnes) : null,
      valeur_abandonnee: abandonsVisibles ? ouNul(p.valeur_abandonnee) : null,
      produits_ajoutes: p.produits_ajoutes == null ? null
        : p.produits_ajoutes.map((l: any) => ({ id: l.produit_id, ...nomme(l.produit_id), ajouts: nombre(l.ajouts), valeur: nombre(l.valeur_ajoutee) })),
      produits_retires: p.produits_retires == null ? null
        : p.produits_retires.map((l: any) => ({ id: l.produit_id, ...nomme(l.produit_id), retraits: nombre(l.retraits), valeur: nombre(l.valeur_retiree) })),
      // Point de moins de 3 paniers démarrés : seul ce nombre est donné, le reste reste nul (masqué).
      serie: (p.serie || []).map((s: any) => ({ t: s.t, demarres: nombre(s.demarres), ajouts: ouNul(s.ajouts), au_paiement: ouNul(s.au_paiement), payes: ouNul(s.payes) })),
    },
    commandes: {
      // Jours entiers de Paris : la période affichée commence au début du premier jour. Caisse exclue.
      paiements_commences: somme('paiements_commences'), payes: somme('payes'), abandonnes: somme('abandonnes'),
      en_attente: somme('en_attente'), valeur_commencee: somme('valeur_commencee'), valeur_payee: somme('valeur_payee'),
      web_rattachees: lignesJours.filter(j => j.canal === 'web').reduce((s, j) => s + nombre(j.paiements_commences), 0),
      statuts_payes: PAYEES,
    },
    paniers: (detail.data || []).map((c: any) => ({ ...c, total: nombre(c.total) })),
  });
}
