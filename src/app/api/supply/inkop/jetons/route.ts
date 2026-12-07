import { NextRequest } from 'next/server';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { supplyDb } from '@/lib/supply/db';
import { secretInkop } from '@/lib/supply/inkop/acces';
import { DUREE_DEFAUT_JOURS } from '@/lib/supply/inkop/ecriture';
import { DUREE_MAX_JOURS, emettreJeton, empreinte } from '@/lib/supply/inkop/jeton';

export const dynamic = 'force-dynamic';

/* Le titulaire émet (POST) et révoque (DELETE) les jetons de l'assistant
   d'achat. Le jeton n'est montré qu'une fois ; seule son empreinte est
   gardée. Données de la personne : un prénom et une langue, rien d'autre. */

export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const { data, error } = await supplyDb().from('jetons_acheteur')
    .select('empreinte, acheteur_id, appareil, emis_le, expire_le, revoque_le, acheteurs!inner(prenom, boutique_id)')
    .eq('acheteurs.boutique_id', g.boutique).order('emis_le', { ascending: false }).limit(50);
  if (error) return reponse({ error: error.message }, 500);
  return reponse({ configure: !!secretInkop(), jetons: (data || []).map((j: any) => ({ ...j, empreinte: j.empreinte.slice(0, 12) + '…', empreinte_complete: j.empreinte })) });
}

export async function POST(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const secret = secretInkop();
  if (!secret) return reponse({ error: 'SUPPLY_INKOP_SECRET absent (≥ 32 caractères) : assistant d’achat non configuré' }, 503);
  const c = await corpsJson(req);
  if (estReponse(c)) return c;
  const acheteur = String(c?.acheteur_id || '');
  const prenom = String(c?.prenom || '').trim().slice(0, 40);
  const langue = ['sv', 'fr', 'en'].includes(c?.langue) ? c.langue : 'sv';
  const appareil = String(c?.appareil || '');
  if (!/^[a-z0-9-]{3,64}$/.test(acheteur) || !prenom || !/^[A-Za-z0-9-]{3,64}$/.test(appareil)) {
    return reponse({ error: 'acheteur (a-z0-9-), prénom et appareil (A-Z0-9-) requis' }, 400);
  }
  const { error: e1 } = await supplyDb().from('acheteurs').upsert({ id: acheteur, boutique_id: g.boutique, prenom, langue, actif: true }, { onConflict: 'id' });
  if (e1) return reponse({ error: e1.message }, 500);
  const maintenant = new Date();
  // Par défaut une tournée (7 jours) ; 30 jours au plus sur demande (contre-audit Conversion du 7/12).
  const jours = Math.min(DUREE_MAX_JOURS, Math.max(1, Number(c?.jours) || DUREE_DEFAUT_JOURS));
  const jeton = emettreJeton(secret, acheteur, appareil, maintenant, jours);
  const { error: e2 } = await supplyDb().from('jetons_acheteur').insert({
    empreinte: empreinte(jeton), acheteur_id: acheteur, appareil, emis_le: maintenant.toISOString(),
    expire_le: new Date(maintenant.getTime() + jours * 86_400_000).toISOString(),
  });
  if (e2) return reponse({ error: e2.message }, 500);
  // Le jeton part dans le fragment (#) : il n'est envoyé à aucun serveur par le navigateur.
  return reponse({ jeton, lien: `/inkop#t=${encodeURIComponent(jeton)}`, expire_dans_jours: jours }, 201);
}

export async function DELETE(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  // « Tout révoquer » pour un acheteur (contre-audit Conversion du 7/12, écart 5), et désactivation au choix.
  const acheteur = req.nextUrl.searchParams.get('acheteur');
  if (acheteur !== null) {
    if (!/^[a-z0-9-]{3,64}$/.test(acheteur)) return reponse({ error: 'acheteur invalide' }, 400);
    const { data: a, error: ea } = await supplyDb().from('acheteurs').select('id').eq('id', acheteur).eq('boutique_id', g.boutique).maybeSingle();
    if (ea) return reponse({ error: ea.message }, 500);
    if (!a) return reponse({ error: 'acheteur inconnu' }, 404);
    const { data: revoques, error: er } = await supplyDb().from('jetons_acheteur').update({ revoque_le: new Date().toISOString() })
      .eq('acheteur_id', acheteur).is('revoque_le', null).select('empreinte');
    if (er) return reponse({ error: er.message }, 500);
    const desactiver = req.nextUrl.searchParams.get('desactiver') === '1';
    if (desactiver) {
      const { error: ed } = await supplyDb().from('acheteurs').update({ actif: false }).eq('id', acheteur).eq('boutique_id', g.boutique);
      if (ed) return reponse({ error: ed.message, revoques: (revoques || []).length }, 500);
    }
    return reponse({ ok: true, revoques: (revoques || []).length, desactive: desactiver });
  }
  const e = req.nextUrl.searchParams.get('empreinte') || '';
  if (!/^[0-9a-f]{64}$/.test(e)) return reponse({ error: 'empreinte invalide' }, 400);
  const { data, error } = await supplyDb().from('jetons_acheteur').update({ revoque_le: new Date().toISOString() })
    .eq('empreinte', e).is('revoque_le', null).select('empreinte').maybeSingle();
  if (error) return reponse({ error: error.message }, 500);
  return reponse({ ok: true, revoque: !!data });
}
