import { NextRequest } from 'next/server';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { supplyDb } from '@/lib/supply/db';
import { comparerAcheteur, type EntreeAcheteur } from '@/lib/supply/simulation/acheteur';
import { simuler, type Hypotheses } from '@/lib/supply/simulation/niveaux';
import { lireParametres } from '@/lib/supply/db';
import { coutTournee, grille, MOTIF_PART_MANQUANTE, PARAMS_DEFAUT, paramsTournee, partManquante, type ParamsTournee, validerParamsTournee, validerVoyage, type Voyage, VOYAGE_DEFAUT } from '@/lib/supply/transport/tournee';

export const dynamic = 'force-dynamic';

/* Outils de calcul du titulaire, sans effet sur rien :
   · tournee   (S05) : coût d'une tournée et grille 300–3 000 € ;
   · simulation (S12) : niveaux de chiffre d'affaires, règles fiscales datées.
   Chaque simulation est gardée (supply.simulations) pour être retrouvée. */

const nombre = (v: unknown, min: number, max: number) => {
  if (v === null || v === undefined || v === '') return null;   // un champ vide n'est jamais 0
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

export async function POST(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const c = await corpsJson(req);
  if (estReponse(c)) return c;

  if (c?.outil === 'tournee') {
    // Base : le modèle recouvert des paramètres réglés par le titulaire (« transport.parametres »), puis ceux de l'appel.
    const regles = await lireParametres(g.boutique);
    const v = c.params == null ? { ok: true as const, valeur: {} } : validerParamsTournee(c.params);
    if (!v.ok) return reponse({ error: v.erreur }, 400);
    const p: ParamsTournee = { ...paramsTournee(regles['transport.parametres']), ...v.valeur };
    let voyage: Voyage = VOYAGE_DEFAUT;
    if (c.voyage != null) {
      const vv = validerVoyage(c.voyage);
      if (!vv.ok) return reponse({ error: vv.erreur }, 400);
      voyage = vv.voyage;
    }
    const valeur = nombre(c.valeur_eur, 0, 50_000);
    const kg = c.kg == null ? (valeur ?? 0) * p.kgParEurRepli : nombre(c.kg, 0, 10_000);
    if (valeur === null || kg === null) return reponse({ error: 'valeur ou poids invalide' }, 400);
    if (partManquante(voyage)) return reponse({ cout: 'manquant', grille: null, params: p, voyage, manquant: [MOTIF_PART_MANQUANTE] });
    return reponse({ cout: coutTournee(valeur, kg, p, voyage), grille: grille(p, nombre(c.taux_cible, 0.01, 1) ?? 0.30, undefined, voyage), params: p,
      voyage, poids_statut: c.kg == null ? 'hypothese' : 'saisi' });
  }

  if (c?.outil === 'simulation') {
    const h = c.hypotheses || {};
    const champs: Array<[keyof Hypotheses, number, number]> = [
      ['tauxAchat', 0, 1], ['tauxFraisPaiement', 0, 0.2], ['tauxExpedition', 0, 0.5], ['tauxEmballage', 0, 0.2],
      ['chargesFixesMensuelles', 0, 100_000], ['panierMoyen', 1, 10_000], ['valeurTournee', 1, 50_000], ['minutesPreparationCommande', 0, 240],
    ];
    const hyp = {} as Hypotheses;
    for (const [k, min, max] of champs) {
      const n = nombre(h[k], min, max);
      if (n === null) return reponse({ error: 'hypothèse manquante ou invalide : ' + k }, 400);
      (hyp as any)[k] = n;
    }
    // Facultatives : absentes, le poste est listé « non modélisé » (jamais compté 0 en silence).
    for (const [k, min, max] of [['tauxPortEntrant', 0, 1], ['coutFixeTourneeEur', 0, 10_000]] as const) {
      if (h[k] === undefined || h[k] === null || h[k] === '') continue;
      const n = nombre(h[k], min, max);
      if (n === null) return reponse({ error: 'hypothèse invalide : ' + k }, 400);
      hyp[k] = n;
    }
    const niveaux: number[] = Array.isArray(c.niveaux) && c.niveaux.length
      ? c.niveaux.map((x: unknown) => nombre(x, 0, 1_000_000)).filter((x: number | null): x is number => x !== null).slice(0, 20)
      : [1500, 2500, 3500, 5000, 7500, 10000, 15000, 20000, 25000, 50000];
    const aujourdhui = new Date().toISOString().slice(0, 10);
    const resultats = niveaux.map(n => simuler(n, hyp, undefined, aujourdhui));
    const { data, error } = await supplyDb().from('simulations').insert({ boutique_id: g.boutique, entrees: { hypotheses: hyp, niveaux }, resultats })
      .select('id').single();
    if (error) return reponse({ error: error.message }, 500);
    return reponse({ id: data.id, hypotheses: hyp, resultats });
  }

  if (c?.outil === 'acheteur') {
    const e = {
      remunerationSek: nombre(c.remuneration_sek ?? PARAMS_DEFAUT.remunerationSek, 0, 100_000),
      kmParTournee: nombre(c.km ?? PARAMS_DEFAUT.kmAllerRetour, 0, 5_000),
      fraisSek: nombre(c.frais_sek ?? 0, 0, 100_000),
      tourneesParMois: nombre(c.tournees_par_mois ?? 1, 0, 60),
      sekParEur: nombre(c.sek_par_eur ?? PARAMS_DEFAUT.sekParEur, 1, 100),
    };
    if (Object.values(e).some(v => v === null)) return reponse({ error: 'paramètre invalide' }, 400);
    return reponse({ entree: e, formules: comparerAcheteur(e as EntreeAcheteur), note: 'Comparatif, pas un conseil : à valider avec un comptable ou Skatteverket avant tout contrat.' });
  }

  return reponse({ error: 'outil inconnu (tournee, simulation, acheteur)' }, 400);
}
