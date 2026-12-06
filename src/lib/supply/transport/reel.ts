import { coutTournee, PARAMS_DEFAUT, type ParamsTournee } from './tournee';

/* ═══════════════════════════════════════════════════════════════
   S05 · TRANSPORT RÉEL CONTRE MODÈLE

   Entrant (Suède → France) : aucune facture de transporteur dans Odoo au
   6/12 ; le seul coût réel est le port saisi sur les bons d'achat
   (public.purchase_orders.shipping, réparti au prorata des magasins
   d'une même tournée, règle du 11/11). Montants des bons en euros (le
   bon Gekås du 1/11 vaut 397,90 € pour une facture Odoo de 398,22 €).
   Une tournée = bons saisis à moins de `ecartJours` les uns des autres.

   Sortant (France → clients) : étiquettes payées lues en banque (famille
   etiquette_transport, S10) contre le transport enregistré sur les
   commandes (orders.transport_cost_real) : l'écart dit ce que S06 ne
   voit pas encore, sans jamais l'imputer à une commande.
   ═══════════════════════════════════════════════════════════════ */

export type BonAchat = { numero: string; statut: string; fournisseur: string; creeLe: string; sousTotalEur: number | null; portEur: number | null };

export type TourneeReelle = {
  du: string; au: string; bons: string[]; magasins: string[];
  marchandisesEur: number; portEur: number | null; tauxPort: number | null;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const jours = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/** Regroupe les bons reçus en tournées ; port null (jamais 0) quand aucun bon de la tournée n'en porte. */
export function tourneesReelles(bons: BonAchat[], ecartJours = 2): TourneeReelle[] {
  const retenus = bons.filter(b => b.statut === 'received' && b.sousTotalEur !== null && b.sousTotalEur > 0)
    .sort((a, b) => a.creeLe.localeCompare(b.creeLe));
  const groupes: BonAchat[][] = [];
  for (const b of retenus) {
    const g = groupes[groupes.length - 1];
    if (g && jours(g[g.length - 1].creeLe, b.creeLe) <= ecartJours) g.push(b); else groupes.push([b]);
  }
  return groupes.map(g => {
    const marchandises = g.reduce((s, b) => s + (b.sousTotalEur as number), 0);
    const avecPort = g.filter(b => b.portEur !== null && b.portEur > 0);
    const port = avecPort.length ? avecPort.reduce((s, b) => s + (b.portEur as number), 0) : null;
    return {
      du: g[0].creeLe, au: g[g.length - 1].creeLe, bons: g.map(b => b.numero),
      magasins: Array.from(new Set(g.map(b => b.fournisseur))),
      marchandisesEur: r2(marchandises), portEur: port === null ? null : r2(port),
      tauxPort: port === null || marchandises <= 0 ? null : port / marchandises,
    };
  }).reverse();
}

/** Port réel d'une tournée contre le port du modèle (colis seulement, même valeur, poids au ratio de repli). */
export function ecartModele(t: TourneeReelle, p: ParamsTournee = PARAMS_DEFAUT) {
  if (t.portEur === null) return null;
  const m = coutTournee(t.marchandisesEur, t.marchandisesEur * p.kgParEurRepli, p);
  return { portReelEur: t.portEur, portModeleEur: m.colisEur, colisModele: m.colis, ecartEur: r2(t.portEur - m.colisEur) };
}

/**
 * Scénarios de tournée : coût complet du modèle (500 kr de rémunération,
 * kilométrage à part, colis) et port recalé sur le taux réel observé.
 * Palette : seulement avec un tarif, sinon « manquant ».
 */
export function scenariosTournee(valeurs: number[], p: ParamsTournee = PARAMS_DEFAUT, tauxPortReel: number | null = null) {
  return valeurs.map(v => {
    const m = coutTournee(v, v * p.kgParEurRepli, p);
    const portRecale = tauxPortReel === null ? null : r2(v * tauxPortReel);
    const totalRecale = portRecale === null ? null : r2(m.kilometrageEur + m.remunerationEur + portRecale + m.emballageEur);
    return {
      valeurEur: v, kg: m.kg, colis: m.colis,
      remunerationEur: m.remunerationEur, kilometrageEur: m.kilometrageEur, colisEur: m.colisEur, emballageEur: m.emballageEur,
      totalModeleEur: m.totalEur, tauxModele: m.tauxLogistique,
      portRecaleEur: portRecale, totalRecaleEur: totalRecale, tauxRecale: totalRecale === null ? null : totalRecale / v,
      palette: m.palette,
    };
  });
}

export type MoisTransport = { mois: string; etiquettesBanqueMinor: number | null; transportCommandesMinor: number; commandesExpediees: number; expedieesSansCout: number };

/**
 * Étiquettes payées (banque) contre transport enregistré (commandes), par
 * mois. Banque absente : null, pas 0. L'écart n'est jamais réparti sur
 * les commandes : c'est une alerte de saisie.
 */
export function etiquettesContreCommandes(banqueParMois: Record<string, number>, commandes: Array<{ jour: string; expediee: boolean; transportMinor: number | null }>, banqueImportee: boolean): Array<MoisTransport & { ecartMinor: number | null }> {
  const mois = new Map<string, MoisTransport>();
  const m = (k: string) => {
    let x = mois.get(k);
    if (!x) mois.set(k, x = { mois: k, etiquettesBanqueMinor: banqueImportee ? (banqueParMois[k] ?? 0) : null, transportCommandesMinor: 0, commandesExpediees: 0, expedieesSansCout: 0 });
    return x;
  };
  for (const k of Object.keys(banqueParMois)) m(k);
  for (const c of commandes) {
    if (!c.expediee) continue;
    const x = m(c.jour.slice(0, 7));
    x.commandesExpediees++;
    if (c.transportMinor && c.transportMinor > 0) x.transportCommandesMinor += c.transportMinor; else x.expedieesSansCout++;
  }
  return Array.from(mois.values()).sort((a, b) => b.mois.localeCompare(a.mois))
    .map(x => ({ ...x, ecartMinor: x.etiquettesBanqueMinor === null ? null : x.etiquettesBanqueMinor - x.transportCommandesMinor }));
}
