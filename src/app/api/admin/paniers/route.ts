import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { requireAuth } from '@/lib/auth';
import { BOUTIQUE_DEFAUT, codeBoutique } from '@/lib/boutique';

export const dynamic = 'force-dynamic';

/* ═══════════════════════════════════════════════════════════════
   PANIERS — lecture pour l'écran /admin/paniers

   GET ?h=24 (24 à 2 160 heures, soit 1 à 90 jours). Niveaux jamais rapprochés :
   - direct : paniers en direct, panier par panier, 7 jours (PANIERS_OPERATIONNELS_ARCHITECTURE.md) :
       · voie opérationnelle (paniers_operationnels), seulement pour les bases
         que PANIERS_OP_MODE autorise (absent = rien n'est lu) ;
       · ancien détail sous accord (live_carts), jusqu'à son effacement.
     Contenu du panier, heures, ajouts et retraits ; aucun lien vers une
     commande, aucune donnée de navigation. Aucun seuil : ces paniers sont vus
     parce qu'une base le permet, pas comme statistique ;
   - maintenant : photographie des paniers ouverts de TOUS les visiteurs, en
     statistiques anonymes (mesure exemptée) : totaux calculés dans la base
     (paniers_mesure_resume_v1), valeurs et produits masqués sous 3 paniers ;
   - periode : compteurs de la période (démarrés, ajouts, retraits, passages
     au paiement, payés vus sur la page de confirmation, vidés). Détail par
     produit et montants masqués sous 3 paniers démarrés. Les abandons ne
     sont comptés qu'après 30 jours sans activité : ils ne sont donnés que
     pour une période d'au moins 30 jours ;
   - historique : imports d'historique anonyme encore actifs (période et
     totaux), déjà compris dans periode ;
   - commandes : paiements commencés à « Payer », en nombres et montants par
     jour (données de commande, base contractuelle), caisse exclue. Aucune
     commande nominative sur cet écran : la liste est dans /admin/commandes ;
   - paniers : ancien détail sous accord, brut (compatibilité).
   La mesure n'est jamais rapprochée des commandes ni du détail.
   Cette lecture ne modifie rien.
   ═══════════════════════════════════════════════════════════════ */

const MIGRATIONS = ['20261206190000_paniers_conformes', '20261207010000_paniers_mesure'];
const MIGRATION_DIRECT = '20261207050000_paniers_operationnels';
const PAYEES = ['paid', 'confirmed', 'preparing', 'partial', 'shipped', 'delivered', 'refunded'];
const HEURES_ABANDON = 720;
const HEURES_DIRECT = 168;
const nombre = (v: unknown) => Number(v) || 0;
const ouNul = (v: unknown) => (v === null || v === undefined ? null : Number(v) || 0);
const jourParis = (ms: number) => new Date(ms).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });

/* Même règle que POST /api/paniers/live et l'entretien quotidien. */
function basesOperationnelles(): string[] {
  const mode = String(process.env.PANIERS_OP_MODE || '').trim().toLowerCase();
  return mode === 'tous' ? ['accord', 'sans_accord'] : mode === 'accord' ? ['accord'] : [];
}

type Fiche = { nom: string | null; photo: string | null };

export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });

  const url = new URL(req.url);
  const h = Math.min(2160, Math.max(24, Math.trunc(Number(url.searchParams.get('h')) || 24)));
  const boutique = codeBoutique(url.searchParams.get('boutique') || BOUTIQUE_DEFAUT);
  const maintenant = Date.now();
  const depuis = new Date(maintenant - h * 3600_000).toISOString();
  const directDepuis = new Date(maintenant - HEURES_DIRECT * 3600_000).toISOString();
  // Le détail panier par panier n'existe que pour la boutique par défaut (vitrine Swedish Cravings).
  const vitrine = boutique === BOUTIQUE_DEFAUT;
  const bases = vitrine ? basesOperationnelles() : [];
  const vide = Promise.resolve({ data: [] as any[], error: null as any });

  const [resume, periode, jours, detail, operationnels, imports] = await Promise.all([
    supabaseAdmin.rpc('paniers_mesure_resume_v1', { p_boutique: boutique }),
    supabaseAdmin.rpc('paniers_mesure_periode_v1', { p_boutique: boutique, p_depuis: depuis, p_par_heure: h <= 48 }),
    supabaseAdmin.from('paniers_commandes_jour_v1')
      .select('jour, canal, paiements_commences, payes, abandonnes, en_attente, valeur_commencee, valeur_payee')
      .eq('boutique_id', boutique).neq('canal', 'market')
      .gte('jour', jourParis(maintenant - h * 3600_000)).order('jour', { ascending: true }).limit(800),
    vitrine
      ? supabaseAdmin.from('live_carts')
        .select('sid, items, nb, total, page_type, lang, mobile, statut, created_at, updated_at')
        .gte('updated_at', directDepuis).gt('nb', 0)
        .order('updated_at', { ascending: false }).limit(200)
      : vide,
    bases.length
      ? supabaseAdmin.from('paniers_operationnels')
        .select('panier_id, base, lignes, nb, valeur, statut, mouvements, cree_le, modifie_le, paiement_le')
        .eq('boutique_id', boutique).in('base', bases).gte('modifie_le', directDepuis)
        // Étapes « vide » et « converti » (20261208200000) : réservées à l'écran Paniers en cours ; celui-ci reste inchangé.
        .in('statut', ['ouvert', 'paiement'])
        .order('modifie_le', { ascending: false }).limit(300)
      : vide,
    supabaseAdmin.rpc('paniers_mesure_imports_v1', { p_boutique: boutique }),
  ]);
  if (resume.error || periode.error || jours.error || detail.error) {
    /* Migration pas encore passée : l'écran le dit au lieu de planter. */
    return NextResponse.json({ maintenant: null, periode: null, commandes: null, paniers: [], direct: null, migration: MIGRATIONS.join(' + ') });
  }

  const m = (resume.data || {}) as any;
  const p = (periode.data || {}) as any;
  const ops = (operationnels.error ? [] : operationnels.data || []) as any[];

  // Noms et photos des produits cités (identifiants catalogue seulement).
  const ids = new Set<string>();
  const ajouter = (v: unknown) => { const id = String(v ?? ''); if (/^[0-9a-f-]{36}$/i.test(id)) ids.add(id); };
  for (const l of [...(m.produits || []), ...(p.produits_ajoutes || []), ...(p.produits_retires || [])]) ajouter(l.id ?? l.produit_id);
  for (const o of ops) {
    Object.keys(o.lignes || {}).forEach(ajouter);
    for (const mv of Array.isArray(o.mouvements) ? o.mouvements : []) ajouter(mv?.p);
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

  const parNom = (a: { nom: string | null }, b: { nom: string | null }) => String(a.nom || '').localeCompare(String(b.nom || ''), 'fr');
  const direct = [
    ...ops.map(o => ({
      ref: String(o.panier_id).slice(0, 6), source: 'operationnel', base: o.base,
      lignes: Object.entries(o.lignes || {}).map(([id, l]: [string, any]) => ({ id, ...nomme(id), q: nombre(l?.q), p: nombre(l?.p) })).sort(parNom),
      nb: nombre(o.nb), valeur: nombre(o.valeur), statut: o.statut === 'paiement' ? 'paiement' : 'ouvert',
      cree_le: o.cree_le, modifie_le: o.modifie_le, paiement_le: o.paiement_le ?? null,
      mouvements: (Array.isArray(o.mouvements) ? o.mouvements : []).map((mv: any) => ({ t: mv?.t, id: String(mv?.p ?? ''), nom: nomme(String(mv?.p ?? '')).nom, d: nombre(mv?.d) })),
    })),
    ...((detail.data || []) as any[]).map(c => ({
      ref: String(c.sid).slice(0, 6), source: 'accord_v1', base: 'accord',
      lignes: (Array.isArray(c.items) ? c.items : []).map((i: any) => ({
        id: String(i?.id ?? ''), nom: i?.name || null, photo: i?.photo || null, q: nombre(i?.qty), p: nombre(i?.price),
      })),
      nb: nombre(c.nb), valeur: nombre(c.total), statut: c.statut === 'paiement' ? 'paiement' : c.statut === 'paye' ? 'paye' : 'ouvert',
      cree_le: c.created_at, modifie_le: c.updated_at, paiement_le: null, mouvements: null,
    })),
  ].sort((a, b) => Date.parse(b.modifie_le) - Date.parse(a.modifie_le));

  return NextResponse.json({
    genere_le: new Date(maintenant).toISOString(),
    heures: h,
    seuil: 3,
    direct: {
      mode: bases.length === 2 ? 'tous' : bases.length ? 'accord' : 'off',
      // Voie ouverte mais table absente : migration à passer.
      migration: bases.length && operationnels.error ? MIGRATION_DIRECT : null,
      paniers: direct,
    },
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
    historique: (Array.isArray(imports.data) ? imports.data : []).map((i: any) => ({
      debut: i.debut, fin: i.fin, demarres: nombre(i.totaux?.demarres), jours: nombre(i.totaux?.jours),
    })),
    commandes: {
      // Jours entiers de Paris : la période affichée commence au début du premier jour. Caisse exclue.
      paiements_commences: somme('paiements_commences'), payes: somme('payes'), abandonnes: somme('abandonnes'),
      en_attente: somme('en_attente'), valeur_commencee: somme('valeur_commencee'), valeur_payee: somme('valeur_payee'),
      web_rattachees: lignesJours.filter(j => j.canal === 'web').reduce((s, j) => s + nombre(j.paiements_commences), 0),
      statuts_payes: PAYEES,
    },
    paniers: ((detail.data || []) as any[]).map((c: any) => ({ ...c, total: nombre(c.total) })),
  });
}
