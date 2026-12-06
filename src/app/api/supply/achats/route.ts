import { NextRequest } from 'next/server';
import { lireReglages } from '@/lib/growth/config';
import { analyser } from '@/lib/growth/moteurs/pie/analyse';
import { reglagesPie } from '@/lib/growth/moteurs/pie/commun';
import { chargerDonneesPie } from '@/lib/growth/moteurs/pie/donnees';
import { proposer, REPARTITION_DEFAUT, validerRepartition } from '@/lib/supply/achats/budget';
import { candidatsSupply } from '@/lib/supply/achats/candidats';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { versMinor } from '@/lib/supply/commun';
import { lireParametres, supplyDb, verifier } from '@/lib/supply/db';
import { joursDeVente90, mouvementsParProduit } from '@/lib/supply/stock/calcul';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const { data: props, error } = await supplyDb().from('propositions_achat').select('*').eq('boutique_id', g.boutique).order('id', { ascending: false }).limit(20);
  if (error) return reponse({ error: error.message }, 500);
  const ids = (props || []).map((p: any) => p.id);
  const { data: lignes, error: e2 } = ids.length
    ? await supplyDb().from('proposition_lignes').select('*').in('proposition_id', ids)
    : { data: [], error: null };
  if (e2) return reponse({ error: e2.message }, 500);
  return reponse({ propositions: (props || []).map((p: any) => ({ ...p, lignes: (lignes || []).filter((l: any) => l.proposition_id === p.id) })) });
}

/* Calcule une PROPOSITION d'achat sous le budget (S03). Aucune commande
   fournisseur n'est créée : la proposition attend la décision du titulaire. */
export async function POST(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const c = await corpsJson(req);
  if (estReponse(c)) return c;
  const params = await lireParametres(g.boutique);
  // Budget : saisi pour cette proposition, sinon le fait « achats.budget » de S07 ; jamais inventé.
  let budget: number | null = null;
  let origine = 'saisi';
  if (c?.budget_eur != null) {
    const b = Number(c.budget_eur);
    if (!Number.isFinite(b) || b < 0 || b > 50_000) return reponse({ error: 'budget invalide' }, 400);
    budget = b;
  } else {
    const { data } = await supplyDb().from('faits').select('montant_minor, statut').eq('boutique_id', g.boutique).eq('cle', 'achats.budget').maybeSingle();
    budget = data && data.statut !== 'manquant' && data.montant_minor !== null ? Number(data.montant_minor) / 100 : null;
    origine = 'S07';
  }
  const repartition = validerRepartition(c?.repartition ?? params['achats.repartition'] ?? REPARTITION_DEFAUT);
  const minimum = Number(c?.minimum_tournee_eur ?? params['achats.minimum_tournee_eur'] ?? 575);

  const r = reglagesPie(await lireReglages(g.boutique));
  const d = await chargerDonneesPie(g.boutique, new Date());
  const res = analyser(d, r, { budget: null });
  const joursVente = joursDeVente90(mouvementsParProduit(d), res.aujourdhui);
  const prop = proposer(candidatsSupply(res.produits, res.aujourdhui, joursVente), budget, repartition, Number.isFinite(minimum) ? minimum : 575);

  const { data: cree, error } = await supplyDb().from('propositions_achat').insert({
    boutique_id: g.boutique, statut: prop.statut,
    budget_minor: prop.budget === null ? null : versMinor(prop.budget), depense_minor: versMinor(prop.depense),
    parametres: { repartition, minimum_tournee_eur: minimum, origine_budget: origine, enveloppes: prop.enveloppes, exclus: prop.exclus.length },
    motif: prop.motif, decide_par: 'moteur',
  }).select('id').single();
  if (error) return reponse({ error: error.message }, 500);
  if (prop.choix.length) {
    verifier(await supplyDb().from('proposition_lignes').insert(prop.choix.map(x => ({
      proposition_id: cree.id, product_id: x.id, enveloppe: x.enveloppe, quantite: x.quantite,
      cout_minor: x.cout === null ? null : versMinor(x.cout), marge_attendue_minor: x.margeAttendue === null ? null : versMinor(x.margeAttendue),
    }))), 'lignes de proposition');
  }
  const noms: Record<string, string> = {};
  for (const a of res.produits) noms[a.id] = a.nom;
  return reponse({ ok: true, id: cree.id, ...prop, choix: prop.choix.map(x => ({ ...x, nom: noms[x.id] || x.id })) }, 201);
}
