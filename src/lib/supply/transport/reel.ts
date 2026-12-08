import { memeEnseigne, plier } from '../fournisseurs/nom';
import { coutTournee, PARAMS_DEFAUT, type ParamsTournee } from './tournee';

/* ═══════════════════════════════════════════════════════════════
   S05 · TRANSPORT RÉEL CONTRE MODÈLE

   Entrant (Suède → France) : aucune facture de transporteur dans Odoo au
   6/12 ; le seul coût réel est le port saisi sur les bons d'achat
   (public.purchase_orders.shipping, réparti au prorata des magasins
   d'une même tournée, règle du 11/11). Montants des bons en euros (un
   bon et sa facture Odoo diffèrent de quelques centimes).
   Une tournée = bons saisis à moins de `ecartJours` les uns des autres.

   Sortant (France → clients) : étiquettes payées lues en banque (famille
   etiquette_transport, S10) contre le transport enregistré sur les
   commandes (orders.transport_cost_real) : l'écart dit ce que S06 ne
   voit pas encore, sans jamais l'imputer à une commande.
   ═══════════════════════════════════════════════════════════════ */

/** devise, fournisseurId, payeLe : colonnes currency, supplier_id, payment_date du bon (absentes = inconnues). */
export type BonAchat = {
  numero: string; statut: string; fournisseur: string; creeLe: string; sousTotalEur: number | null; portEur: number | null;
  devise?: string | null; fournisseurId?: string | null; payeLe?: string | null;
};

/** du / au : dates de SAISIE des bons ; achatDu / achatAu : dates d'achat (payment_date, sinon saisie). */
export type TourneeReelle = {
  du: string; au: string; achatDu: string; achatAu: string; bons: string[]; magasins: string[];
  marchandisesEur: number; portEur: number | null; tauxPort: number | null;
};

const r2 = (n: number) => Math.round(n * 100) / 100;
const jours = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const JOUR = /^\d{4}-\d{2}-\d{2}$/;
const achatLe = (b: BonAchat) => (b.payeLe && JOUR.test(b.payeLe) ? b.payeLe : b.creeLe);
const GENERIQUES = new Set(['', 'autre', 'achat magasin']);
const nombre = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** Ligne de public.purchase_orders (number, status, supplier_id, supplier_name, subtotal, shipping, currency, payment_date, created_at) → BonAchat. */
export function bonAchatLu(b: any): BonAchat {
  return {
    numero: b.number, statut: b.status, fournisseur: b.supplier_name || '—', creeLe: String(b.created_at).slice(0, 10),
    sousTotalEur: nombre(b.subtotal), portEur: nombre(b.shipping),
    devise: b.currency ?? null, fournisseurId: b.supplier_id ?? null, payeLe: b.payment_date ? String(b.payment_date).slice(0, 10) : null,
  };
}
const recus = (bons: BonAchat[]) => bons.filter(b => b.statut === 'received' && b.sousTotalEur !== null && b.sousTotalEur > 0);

/**
 * Bons d'une tournée en Suède (correctif du 8/12 : la commande Normal Valence, en euros chez un
 * fournisseur français, comptait comme une tournée). Rien de nouveau à saisir : un bon en couronnes
 * en est un ; un bon dans une autre devise aussi, s'il vient d'un fournisseur déjà payé en couronnes
 * (même fiche, ou même enseigne : « GEKAS » / « Gekås Ullared ») — un bon Gekås en euros d'août reste
 * dans sa tournée. Les autres sont rendus à part, jamais effacés en silence. Devise inconnue : gardé.
 */
export function bonsSuede(bons: BonAchat[]): { suede: BonAchat[]; horsSuede: BonAchat[] } {
  const enSek = (b: BonAchat) => b.devise == null || String(b.devise).trim().toUpperCase() === 'SEK';
  const sek = bons.filter(enSek);
  const fiches = new Set(sek.map(b => b.fournisseurId).filter((x): x is string => !!x));
  // « Autre », « Achat magasin » (ticket sans magasin) : des libellés de remplacement, pas des enseignes.
  const noms = Array.from(new Set(sek.map(b => b.fournisseur))).filter(n => !GENERIQUES.has(plier(n)));
  const suede: BonAchat[] = [], horsSuede: BonAchat[] = [];
  for (const b of bons) {
    const ok = enSek(b) || (!!b.fournisseurId && fiches.has(b.fournisseurId)) || noms.some(n => memeEnseigne(n, b.fournisseur));
    (ok ? suede : horsSuede).push(b);
  }
  return { suede, horsSuede };
}

/** Bons reçus hors des tournées en Suède (achats en France…), pour les montrer à part. */
export function bonsHorsTournee(bons: BonAchat[]): BonAchat[] {
  return bonsSuede(recus(bons)).horsSuede;
}

/** Regroupe les bons reçus d'achats en Suède en tournées ; port null (jamais 0) quand aucun bon de la tournée n'en porte. */
export function tourneesReelles(bons: BonAchat[], ecartJours = 2): TourneeReelle[] {
  const retenus = bonsSuede(recus(bons)).suede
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
    const achats = g.map(achatLe).sort();
    return {
      du: g[0].creeLe, au: g[g.length - 1].creeLe, achatDu: achats[0], achatAu: achats[achats.length - 1], bons: g.map(b => b.numero),
      magasins: Array.from(new Set(g.map(b => b.fournisseur))),
      marchandisesEur: r2(marchandises), portEur: port === null ? null : r2(port),
      tauxPort: port === null || marchandises <= 0 ? null : port / marchandises,
    };
  }).reverse();
}

/* Voyages (transport.voyages) rattachés aux tournées (correctif du 8/12, après le point 5) : les
   bons se saisissent souvent APRÈS le voyage (tickets du 1er au 10/11 saisis le 11/11), donc un
   voyage n'était classable qu'après coup, par la date de saisie du premier bon. Un voyage se
   rattache désormais par sa date de saisie d'origine (clé « du », inchangée), sinon par ses
   dates d'achat : du jour du départ (au plus AVANT_ACHAT_JOURS jours avant le premier achat)
   au dernier achat. Un voyage prévu (date future) attend ses bons, visible, jamais perdu. */
export const AVANT_ACHAT_JOURS = 3;
export const VOYAGE_FUTUR_MAX_JOURS = 180;
export const VOYAGE_PASSE_SANS_BON_JOURS = 30;

const ajouter = (jour: string, n: number) => new Date(Date.parse(jour) + n * 86_400_000).toISOString().slice(0, 10);
type Fenetre = { du: string; au: string; achatDu?: string; achatAu?: string };
const dansAchats = (t: Fenetre, d: string) => d >= ajouter(t.achatDu ?? t.du, -AVANT_ACHAT_JOURS) && d <= (t.achatAu ?? t.au);

/**
 * Un voyage par tournée au plus, et chaque voyage dans une seule tournée : d'abord la clé exacte
 * (date de saisie du premier bon, règle du point 5), puis la date d'achat la plus proche du premier
 * achat. Les voyages non rattachés sont « en attente » (prévus, ou bons pas encore saisis).
 */
export function rattacherVoyages<T extends Fenetre>(tournees: T[], dates: string[]): {
  parTournee: Array<{ date: string; rattachement: 'saisie' | 'achats' } | null>; enAttente: string[];
} {
  const libres = new Set(dates.filter(d => JOUR.test(d)));
  const parTournee: Array<{ date: string; rattachement: 'saisie' | 'achats' } | null> = tournees.map(t => {
    if (!libres.has(t.du)) return null;
    libres.delete(t.du);
    return { date: t.du, rattachement: 'saisie' as const };
  });
  tournees.forEach((t, i) => {
    if (parTournee[i]) return;
    const debut = t.achatDu ?? t.du;
    const d = Array.from(libres).filter(x => dansAchats(t, x))
      .sort((a, b) => Math.abs(jours(debut, a)) - Math.abs(jours(debut, b)) || a.localeCompare(b))[0];
    if (!d) return;
    libres.delete(d);
    parTournee[i] = { date: d, rattachement: 'achats' };
  });
  return { parTournee, enAttente: Array.from(libres).sort() };
}

/**
 * Date de voyage acceptable à la saisie : prévue (jusqu'à 180 jours), passée de 30 jours au plus
 * (bons pas encore saisis), ou rattachable à une tournée connue. Sinon refusée : une faute de frappe
 * sur un vieux voyage ne s'enregistre pas.
 */
export function voyageAccepte(tournees: Fenetre[], d: string, auj: string): { ok: true; motif: 'prevu' | 'recent' | 'tournee' } | { ok: false; erreur: string } {
  if (!JOUR.test(d) || Number.isNaN(Date.parse(d))) return { ok: false, erreur: 'date invalide' };
  if (d > auj) return d <= ajouter(auj, VOYAGE_FUTUR_MAX_JOURS) ? { ok: true, motif: 'prevu' } : { ok: false, erreur: `date à plus de ${VOYAGE_FUTUR_MAX_JOURS} jours` };
  if (tournees.some(t => t.du === d || dansAchats(t, d))) return { ok: true, motif: 'tournee' };
  if (d >= ajouter(auj, -VOYAGE_PASSE_SANS_BON_JOURS)) return { ok: true, motif: 'recent' };
  return { ok: false, erreur: `aucune tournée à cette date (plus de ${VOYAGE_PASSE_SANS_BON_JOURS} jours)` };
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
