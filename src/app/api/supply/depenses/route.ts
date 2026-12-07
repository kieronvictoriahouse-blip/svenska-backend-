import { NextRequest } from 'next/server';
import { jourDe } from '@/lib/growth/moteurs/pie/commun';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { ajouterJours } from '@/lib/supply/commun';
import { supplyDb, toutLire } from '@/lib/supply/db';
import { abonnements, CATEGORIES_DEPENSE, type Depense, hausses, inhabituelles, totalParPayeur, validerDepense } from '@/lib/supply/depenses/depenses';

export const dynamic = 'force-dynamic';

/* S11 · Dépenses saisies par le titulaire (y compris payées à titre
   personnel pour l'activité). Analyse seulement : abonnements, hausses,
   dépenses inhabituelles. Aucune résiliation, aucun paiement. */

export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  let lignes: any[];
  try {
    lignes = await toutLire((de, a) => supplyDb().from('depenses')
      .select('ref, fournisseur, categorie, le, montant_minor, paye_par, source, justificatif_ref')
      .eq('boutique_id', g.boutique).order('le', { ascending: false }).order('ref').range(de, a), 'dépenses');
  } catch (e: any) {
    return reponse({ indisponible: true, error: String(e?.message || e) }, 503);
  }
  const depenses: Depense[] = lignes.map(l => ({
    ref: l.ref, fournisseur: l.fournisseur, categorie: l.categorie, date: String(l.le).slice(0, 10),
    minor: Number(l.montant_minor), payePar: l.paye_par, source: l.source,
  }));
  const auj = jourDe(new Date());
  const debutMois = auj.slice(0, 8) + '01';
  return reponse({
    categories: CATEGORIES_DEPENSE,
    liste: lignes.slice(0, 200),
    total_lignes: lignes.length,
    abonnements: abonnements(depenses),
    hausses: hausses(depenses),
    inhabituelles: inhabituelles(depenses),
    mois_en_cours: totalParPayeur(depenses, debutMois, auj),
    douze_mois: totalParPayeur(depenses, ajouterJours(auj, -365), auj),
  });
}

export async function POST(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const c = await corpsJson(req);
  if (estReponse(c)) return c;
  const v = validerDepense(c, jourDe(new Date()));
  if (!v.ok) return reponse({ error: v.erreur }, 400);
  const ligne = { boutique_id: g.boutique, ...v.ligne };
  // Référence fournie : correction possible de la même dépense. Sans référence : un doublon est refusé.
  const { error } = v.refFournie
    ? await supplyDb().from('depenses').upsert(ligne, { onConflict: 'boutique_id,ref' })
    : await supplyDb().from('depenses').insert(ligne);
  if (error?.code === '23505') return reponse({ error: 'Dépense déjà saisie (même fournisseur, date et montant). Donne une référence pour en saisir une seconde.' }, 409);
  if (error) return reponse({ error: error.message }, 500);
  return reponse({ ok: true, ref: v.ligne.ref });
}
