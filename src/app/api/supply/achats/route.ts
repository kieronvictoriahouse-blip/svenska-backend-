import { NextRequest } from 'next/server';
import { lireReglages } from '@/lib/growth/config';
import { analyser } from '@/lib/growth/moteurs/pie/analyse';
import { reglagesPie } from '@/lib/growth/moteurs/pie/commun';
import { chargerDonneesPie } from '@/lib/growth/moteurs/pie/donnees';
import { proposer, REPARTITION_DEFAUT, validerRepartition } from '@/lib/supply/achats/budget';
import { candidatsSupply, lancementsDuFait } from '@/lib/supply/achats/candidats';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { REGLE_VERSION, versMinor } from '@/lib/supply/commun';
import { lireParametres, supplyDb } from '@/lib/supply/db';
import { estPerime } from '@/lib/supply/direction/questions';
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
    // Version de règle courante (une ligne par version) ; erreur de lecture rendue, pas confondue avec « inconnu » (contre-revue Growth du 7/12).
    const { data, error: eb } = await supplyDb().from('faits').select('montant_minor, statut, maj_le')
      .eq('boutique_id', g.boutique).eq('cle', 'achats.budget').eq('regle_version', REGLE_VERSION).maybeSingle();
    if (eb) return reponse({ error: eb.message }, 500);
    // Un budget calculé il y a plus de 36 heures n'est pas repris : budget inconnu, la proposition le dit.
    budget = data && data.statut !== 'manquant' && data.montant_minor !== null && !estPerime(data, new Date()) ? Number(data.montant_minor) / 100 : null;
    origine = data && estPerime(data, new Date()) ? 'S07 (périmé)' : 'S07';
  }
  const repartition = validerRepartition(c?.repartition ?? params['achats.repartition'] ?? REPARTITION_DEFAUT);
  const minimum = Number(c?.minimum_tournee_eur ?? params['achats.minimum_tournee_eur'] ?? 575);
  // Même borne que le réglage (parametres.ts) ; avant le 7/12, une valeur négative passait.
  if (!Number.isFinite(minimum) || minimum < 0 || minimum > 20_000) return reponse({ error: 'minimum de tournée invalide (0 à 20 000 €)' }, 400);

  const r = reglagesPie(await lireReglages(g.boutique));
  const d = await chargerDonneesPie(g.boutique, new Date());
  const res = analyser(d, r, { budget: null });
  const joursVente = joursDeVente90(mouvementsParProduit(d), res.aujourdhui);
  // Lancements vite épuisés (S01) : des opportunités, pas des tests (mission du 7/12, § 5). Fait absent ou périmé : aucun.
  const { data: fl, error: efl } = await supplyDb().from('faits').select('detail, statut, maj_le')
    .eq('boutique_id', g.boutique).eq('cle', 'stock.lancements_epuises').eq('regle_version', REGLE_VERSION).maybeSingle();
  if (efl) return reponse({ error: efl.message }, 500);
  const lancements = fl && fl.statut !== 'manquant' && !estPerime(fl, new Date()) ? lancementsDuFait(fl.detail) : new Map();
  const candidats = candidatsSupply(res.produits, res.aujourdhui, joursVente, lancements);
  const prop = proposer(candidats, budget, repartition, minimum);
  const opportunites = candidats.filter(x => x.opportunite === 'lancement_epuise').map(x => x.id);
  const saisonDe = new Map(candidats.filter(x => x.saison).map(x => [x.id, x.saison as string]));
  // Lancements de saison déjà passée : écartés du réassort forcé, gardés en note pour le titulaire.
  const saisonsPassees = Array.from(lancements.values()).filter(l => l.saison?.passee).map(l => ({ product_id: l.product_id, saison: l.saison!.nom }));

  const { data: cree, error } = await supplyDb().from('propositions_achat').insert({
    boutique_id: g.boutique, statut: prop.statut,
    budget_minor: prop.budget === null ? null : versMinor(prop.budget), depense_minor: versMinor(prop.depense),
    parametres: { repartition, minimum_tournee_eur: minimum, origine_budget: origine, enveloppes: prop.enveloppes, exclus: prop.exclus.length,
      lancements_epuises: opportunites.slice(0, 60), lancements_saison_passee: saisonsPassees.slice(0, 60) },
    motif: prop.motif, decide_par: 'moteur',
  }).select('id').single();
  if (error) return reponse({ error: error.message }, 500);
  if (prop.choix.length) {
    const { error: el } = await supplyDb().from('proposition_lignes').insert(prop.choix.map(x => ({
      proposition_id: cree.id, product_id: x.id, enveloppe: x.enveloppe, quantite: x.quantite,
      cout_minor: x.cout === null ? null : versMinor(x.cout), marge_attendue_minor: x.margeAttendue === null ? null : versMinor(x.margeAttendue),
    })));
    if (el) {
      // Pas de transaction possible ici, et aucun droit de suppression (307) : la proposition sans lignes
      // est close « abandonnee » avec la raison, pour ne jamais rester à valider vide.
      const { error: ea } = await supplyDb().from('propositions_achat').update({ statut: 'abandonnee', decide_par: 'moteur', decide_le: new Date().toISOString(),
        motif: ('Lignes non enregistrées : ' + el.message).slice(0, 300) }).eq('id', cree.id);
      // Double échec (revue Growth du 7/12) : la proposition reste « proposee » sans lignes ; le dire, pour qu'elle soit abandonnée à la main.
      if (ea) return reponse({ error: `lignes de proposition : ${el.message} ; clôture impossible : ${ea.message}`, id: cree.id, statut: prop.statut, vide: true }, 500);
      return reponse({ error: 'lignes de proposition : ' + el.message, id: cree.id, statut: 'abandonnee' }, 500);
    }
  }
  const noms: Record<string, string> = {};
  for (const a of res.produits) noms[a.id] = a.nom;
  const lancement = new Set(opportunites);
  return reponse({ ok: true, id: cree.id, ...prop, choix: prop.choix.map(x => ({ ...x, nom: noms[x.id] || x.id, ...(lancement.has(x.id) ? { opportunite: 'lancement_epuise' } : {}),
    ...(saisonDe.has(x.id) ? { saison: saisonDe.get(x.id) } : {}) })) }, 201);
}
