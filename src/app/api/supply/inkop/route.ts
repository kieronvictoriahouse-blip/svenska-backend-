import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { supplyDb } from '@/lib/supply/db';
import { acheteurDeRequete } from '@/lib/supply/inkop/acces';
import { depassePlafond, ecrireParLot, PLAFOND_SAISIES_24H, refusAvantEcriture } from '@/lib/supply/inkop/ecriture';
import { ORDRE_ENVELOPPE } from '@/lib/supply/inkop/file';
import { fusionner, type Saisie, validerSaisie } from '@/lib/supply/inkop/jeton';
import { SEK_PAR_EUR_ESTIME } from '@/lib/supply/fournisseurs/prix';
import { logSystemEvent } from '@/lib/system-events';

export const dynamic = 'force-dynamic';

/* Assistant d'achat en Suède (S08), avec le jeton « Inkop » :
   · GET  : la liste validée par le titulaire (nom suédois, EAN, quantité,
            prix habituel et prix maximal en couronnes) ;
   · POST : les saisies faites en magasin (prix, rupture, nouveauté,
            achat, colis, kilomètres, temps), idempotentes par clé.
   Aucune donnée client, aucun montant de vente, aucun accès admin. */

const TOLERANCE_PRIX = 0.15; // au-delà de +15 % du prix habituel, l'achat entame la marge : on le signale

const repondre = (corps: unknown, status = 200) => NextResponse.json(corps, { status, headers: { 'Cache-Control': 'no-store' } });

export async function GET(req: NextRequest) {
  const a = await acheteurDeRequete(req);
  if (!a.ok) return repondre({ error: a.erreur }, a.status);
  const { data: props, error } = await supplyDb().from('propositions_achat').select('id, calcule_le, statut')
    .eq('boutique_id', a.boutique).in('statut', ['validee_titulaire', 'envoyee_assistant']).order('id', { ascending: false }).limit(1);
  if (error) return repondre({ error: error.message }, 500);
  const p = (props || [])[0];
  if (!p) return repondre({ liste: null, lignes: [] });
  const { data: lignes, error: e2 } = await supplyDb().from('proposition_lignes').select('product_id, enveloppe, quantite, cout_minor, prix_max_sek').eq('proposition_id', p.id);
  if (e2) return repondre({ error: e2.message }, 500);
  const ids = (lignes || []).map((l: any) => l.product_id);
  const { data: produits } = ids.length
    ? await supabaseAdmin.from('products').select('id, name_sv, name_fr, ean, image_url').in('id', ids)
    : { data: [] as any[] };
  const parId = new Map((produits || []).map((x: any) => [x.id, x]));
  return repondre({
    liste: { id: p.id, du: p.calcule_le },
    // Priorité : réassort (ruptures, best-sellers) avant croissance, puis tests.
    lignes: (lignes || []).slice().sort((a: any, b: any) => (ORDRE_ENVELOPPE[a.enveloppe] ?? 9) - (ORDRE_ENVELOPPE[b.enveloppe] ?? 9)).map((l: any) => {
      const x: any = parId.get(l.product_id) || {};
      const habituel = l.cout_minor === null ? null : Math.round(l.cout_minor / 100 * SEK_PAR_EUR_ESTIME * 100) / 100;
      return {
        product_id: l.product_id, nom: x.name_sv || x.name_fr || '—', ean: x.ean || null, image: x.image_url || null, quantite: l.quantite,
        enveloppe: l.enveloppe,
        prix_habituel_sek: habituel, prix_max_sek: l.prix_max_sek ?? (habituel === null ? null : Math.round(habituel * (1 + TOLERANCE_PRIX) * 100) / 100),
      };
    }),
  });
}

export async function POST(req: NextRequest) {
  const a = await acheteurDeRequete(req);
  if (!a.ok) return repondre({ error: a.erreur }, a.status);
  let corps: any;
  try { corps = await req.json(); } catch { return repondre({ error: 'JSON invalide' }, 400); }
  const lot = Array.isArray(corps?.saisies) ? corps.saisies.slice(0, 200) : [];
  const valides = [], refusees: Array<{ cleClient: unknown; erreur: string }> = [];
  for (const s of lot) {
    const v = validerSaisie(s);
    if (v.ok) valides.push(v.saisie); else refusees.push({ cleClient: s?.cleClient ?? null, erreur: v.erreur });
  }
  if (!valides.length) return repondre({ recues: 0, doublons: 0, refusees });
  const cles = valides.map(s => s.cleClient);
  const { data: deja } = await supplyDb().from('saisies_terrain').select('cle_client').in('cle_client', cles);
  const { nouvelles, doublons } = fusionner(new Set((deja || []).map((d: any) => d.cle_client)), valides);
  // Plafond par acheteur sur 24 heures glissantes (contre-audit Conversion du 7/12, écart 2) : les renvois
  // (doublons) ne comptent pas. Au-delà, rien n'est écrit, le téléphone garde sa file.
  if (nouvelles.length) {
    const { count, error: eCompte } = await supplyDb().from('saisies_terrain').select('cle_client', { count: 'exact', head: true })
      .eq('acheteur_id', a.charge.acheteur).gte('recue_le', new Date(Date.now() - 86_400_000).toISOString());
    if (eCompte) return repondre({ error: eCompte.message }, 500);
    if (depassePlafond(count || 0, nouvelles.length, PLAFOND_SAISIES_24H)) {
      await logSystemEvent({ source: 'supply-inkop', level: 'warn', message: 'Plafond quotidien de saisies atteint',
        context: { acheteur: a.charge.acheteur, recues_24h: count || 0, envoi: nouvelles.length, plafond: PLAFOND_SAISIES_24H } });
      return repondre({ error: `Dagsgräns nådd (${PLAFOND_SAISIES_24H} registreringar per dygn). Registreringarna sparas i telefonen.` }, 429);
    }
  }
  // EAN → produit du catalogue, quand l'EAN est connu.
  const eans = Array.from(new Set(nouvelles.map(s => s.ean).filter(Boolean))) as string[];
  const { data: parEan } = eans.length ? await supabaseAdmin.from('products').select('id, ean').eq('boutique_id', a.boutique).in('ean', eans) : { data: [] as any[] };
  const produitDe = new Map((parEan || []).map((p: any) => [p.ean, p.id]));
  // Un productId envoyé doit appartenir au catalogue de la boutique (contre-audit Growth du 6/12) ;
  // sinon il est ignoré et la saisie retombe sur son EAN, jamais sur un produit inconnu.
  const ids = Array.from(new Set(nouvelles.map(s => s.productId).filter(Boolean))) as string[];
  const { data: connus, error: eIds } = ids.length
    ? await supabaseAdmin.from('products').select('id').eq('boutique_id', a.boutique).in('id', ids)
    : { data: [] as any[], error: null };
  if (eIds) return repondre({ error: eIds.message }, 500);
  const catalogue = new Set((connus || []).map((p: any) => p.id));
  const inconnus = ids.filter(id => !catalogue.has(id)).length;
  const ligne = (s: Saisie) => ({
    cle_client: s.cleClient, boutique_id: a.boutique, acheteur_id: a.charge.acheteur, type: s.type, ean: s.ean,
    // Substitution : product_id reste le produit PRÉVU (catalogue), l'EAN est celui du remplaçant.
    product_id: (s.productId && catalogue.has(s.productId) ? s.productId : null) || (s.type !== 'substitution' && s.ean ? produitDe.get(s.ean) || null : null),
    valeur: s.valeur, unite: s.unite, saisie_le: s.saisieLe,
  });
  // Lot empoisonné (contre-audit Conversion du 7/12, écart 1) : une saisie qui ne peut pas passer est refusée
  // d'emblée ; une contrainte refusée en base fait rejouer le lot saisie par saisie. Les autres passent.
  const aEcrire = [];
  for (const s of nouvelles) {
    const l = ligne(s);
    const refus = refusAvantEcriture(s, l.product_id);
    if (refus) refusees.push({ cleClient: s.cleClient, erreur: refus }); else aEcrire.push(l);
  }
  const res = await ecrireParLot(aEcrire, lot => supplyDb().from('saisies_terrain').upsert(lot, { onConflict: 'cle_client', ignoreDuplicates: true }) as any);
  // Base indisponible : rien n'est confirmé, le téléphone renverra tout.
  if (res.erreur) return repondre({ error: res.erreur }, 500);
  refusees.push(...res.refusees);
  return repondre({ recues: res.acceptees.length, doublons, refusees, cles_acceptees: cles, produits_inconnus: inconnus });
}
