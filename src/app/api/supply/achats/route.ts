import { NextRequest } from 'next/server';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { versMinor } from '@/lib/supply/commun';
import { supplyDb } from '@/lib/supply/db';
import { choixLisibles, lirePropositions, simulerAchat, statutErreur } from '@/lib/supply/lecture';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  try {
    return reponse({ propositions: await lirePropositions(g.boutique, 20) });
  } catch (e: any) {
    const s = statutErreur(e);
    if (s) return reponse({ error: e.message }, s);
    throw e;
  }
}

/* Calcule une PROPOSITION d'achat sous le budget (S03) puis l'enregistre
   pour la décision du titulaire. Le calcul (lib/supply/lecture.ts,
   simulerAchat) n'écrit rien ; aucune commande fournisseur n'est créée. */
export async function POST(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const c = await corpsJson(req);
  if (estReponse(c)) return c;
  let s: Awaited<ReturnType<typeof simulerAchat>>;
  try {
    s = await simulerAchat(g.boutique, c, new Date());
  } catch (e: any) {
    const st = statutErreur(e);
    if (st) return reponse({ error: e.message }, st);
    throw e;
  }
  const { prop, origine, repartition, minimum, opportunites, saisonsPassees } = s;

  const { data: cree, error } = await supplyDb().from('propositions_achat').insert({
    boutique_id: g.boutique, statut: prop.statut,
    budget_minor: prop.budget === null ? null : versMinor(prop.budget), depense_minor: versMinor(prop.depense),
    parametres: { repartition, minimum_tournee_eur: minimum, origine_budget: origine, enveloppes: prop.enveloppes, exclus: prop.exclus.length,
      lancements_epuises: opportunites.slice(0, 60), lancements_saison_passee: saisonsPassees.slice(0, 60),
      ...(s.fournisseur ? { fournisseur_id: s.fournisseur } : {}),
      // Qui a demandé l'enregistrement (« titulaire » ou « mcp:<libellé> ») : ce n'est pas une décision,
      // decide_par reste « moteur » ; seul le titulaire décide d'une proposition (contre-audit Supply du lot 6 MCP).
      demande_par: g.auteur },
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
  return reponse({ ok: true, id: cree.id, ...prop, choix: choixLisibles(s) }, 201);
}
