import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase';
import { supplyDb } from '@/lib/supply/db';
import { acheteurDeRequete } from '@/lib/supply/inkop/acces';
import { depassePlafond, estViolation, PLAFOND_SAISIES_24H, PLAFOND_TICKETS_24H, raisonContrainte } from '@/lib/supply/inkop/ecriture';
import { validerSaisie } from '@/lib/supply/inkop/jeton';
import { BUCKET_KVITTON, cheminPhoto, lirePhoto } from '@/lib/supply/inkop/photo';
import { logSystemEvent } from '@/lib/system-events';

export const dynamic = 'force-dynamic';

/* S08 · photo du ticket de caisse (jeton « Inkop »). La photo va dans le
   bucket privé inkop-kvitton, la saisie « kvitto » (total en kr) dans
   supply.saisies_terrain avec son chemin. Tant que 313 n'est pas
   appliquée (bucket et type absents) : 503, rien n'est écrit, le
   téléphone garde la photo à renvoyer. Rejouable : même clé, même chemin. */

const repondre = (corps: unknown, status = 200) => NextResponse.json(corps, { status, headers: { 'Cache-Control': 'no-store' } });

export async function POST(req: NextRequest) {
  const a = await acheteurDeRequete(req);
  if (!a.ok) return repondre({ error: a.erreur }, a.status);
  const longueur = Number(req.headers.get('content-length') || 0);
  if (longueur > 4.5 * 1024 * 1024) return repondre({ error: 'photo trop lourde (3 Mo au plus)' }, 413);
  let corps: any;
  try { corps = await req.json(); } catch { return repondre({ error: 'JSON invalide' }, 400); }
  const v = validerSaisie({ ...corps?.saisie, type: 'kvitto', unite: 'sek', productId: null });
  if (!v.ok) return repondre({ error: v.erreur }, 400);
  const photo = lirePhoto(corps?.photo);
  if (!photo.ok) return repondre({ error: photo.erreur }, 400);
  const chemin = cheminPhoto(a.boutique, v.saisie.cleClient, v.saisie.saisieLe, photo.extension);
  if (!chemin) return repondre({ error: 'chemin invalide' }, 400);

  const { data: deja } = await supplyDb().from('saisies_terrain').select('cle_client').eq('cle_client', v.saisie.cleClient).maybeSingle();
  if (deja) return repondre({ recue: false, doublon: true, cle: v.saisie.cleClient });

  // Plafonds par acheteur sur 24 heures glissantes (contre-audit Conversion du 7/12, écart 2) : tickets
  // (stockage des photos) et saisies en tout. Vérifiés avant d'envoyer la photo au stockage.
  const depuis = new Date(Date.now() - 86_400_000).toISOString();
  const [tickets, toutes] = await Promise.all([
    supplyDb().from('saisies_terrain').select('cle_client', { count: 'exact', head: true }).eq('acheteur_id', a.charge.acheteur).eq('type', 'kvitto').gte('recue_le', depuis),
    supplyDb().from('saisies_terrain').select('cle_client', { count: 'exact', head: true }).eq('acheteur_id', a.charge.acheteur).gte('recue_le', depuis),
  ]);
  if (tickets.error || toutes.error) return repondre({ error: (tickets.error || toutes.error)!.message }, 500);
  if (depassePlafond(tickets.count || 0, 1, PLAFOND_TICKETS_24H) || depassePlafond(toutes.count || 0, 1, PLAFOND_SAISIES_24H)) {
    await logSystemEvent({ source: 'supply-inkop', level: 'warn', message: 'Plafond quotidien de tickets atteint',
      context: { acheteur: a.charge.acheteur, tickets_24h: tickets.count || 0, saisies_24h: toutes.count || 0, plafond_tickets: PLAFOND_TICKETS_24H } });
    return repondre({ error: `Dagsgräns nådd (${PLAFOND_TICKETS_24H} kvitton per dygn). Kvittot sparas i telefonen.` }, 429);
  }

  const up = await supabaseAdmin.storage.from(BUCKET_KVITTON).upload(chemin, photo.octets, { contentType: photo.type, upsert: true });
  if (up.error) {
    const absent = /not found|bucket/i.test(up.error.message);
    return repondre({ error: absent ? 'Fotolagring inte aktiverad ännu (migration 313)' : up.error.message }, absent ? 503 : 500);
  }
  const { error } = await supplyDb().from('saisies_terrain').upsert({
    cle_client: v.saisie.cleClient, boutique_id: a.boutique, acheteur_id: a.charge.acheteur, type: 'kvitto', ean: null, product_id: null,
    valeur: v.saisie.valeur, unite: 'sek', photo_chemin: chemin, saisie_le: v.saisie.saisieLe,
  }, { onConflict: 'cle_client', ignoreDuplicates: true });
  if (error) {
    // La photo reste au même chemin : le renvoi la remplace (upsert) puis écrit la saisie.
    // « migration 313 » seulement si le type manque ; une autre contrainte donne sa vraie raison.
    if (!estViolation(error)) return repondre({ error: error.message }, 500);
    const raison = raisonContrainte(error);
    return /migration 313/.test(raison) ? repondre({ error: 'Kvitto-typ inte aktiverad ännu (migration 313)' }, 503) : repondre({ error: raison }, 400);
  }
  return repondre({ recue: true, doublon: false, cle: v.saisie.cleClient });
}
