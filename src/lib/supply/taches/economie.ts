import { growthDb } from '@/lib/growth/db';
import { jourDe } from '@/lib/growth/moteurs/pie/commun';
import type { ContexteTache, ResultatTache, Tache } from '@/lib/growth/types';
import { calculerContribution, type MontantJustifie, type PosteContribution } from '@/lib/conversion/contribution';
import { supabaseAdmin } from '@/lib/supabase';
import { ajouterJours, estime, manquant, reel, versMinor } from '../commun';
import { ecrireFaits, type FaitNouveau, lireParametres, mesure, remplacerDerivee, supplyDb, toutLire } from '../db';
import { postesComptables, transportSortant } from '../finance/sources';
import { agreger, type LigneVente, sousRentables } from '../rentabilite/agregats';
import { type CommandeEco, entreeCommande, type InstantaneConversion, type LigneEconomie, lignesEconomie, type ProduitEco, type ReglagesEco, resumeEconomie } from '../rentabilite/economie';
import { lireAgregatsOdoo } from './compta';

/* ═══════════════════════════════════════════════════════════════
   TÂCHE S06 · ÉCONOMIE PAR LIGNE (supply.economie_lignes)

   Lecture seule : commandes payées (growth.v_paid_orders), colonnes de
   coût des commandes, instantanés de coût de Conversion
   (public.conversion_order_cost_snapshots, absents tant que leur lot
   n'est pas appliqué), factures payées (taxe), frais Stripe lus par S10,
   produits et fournisseur habituel. Écriture : supply.economie_lignes
   et supply.faits. 400 jours recalculés à chaque passage.
   ═══════════════════════════════════════════════════════════════ */

const FENETRE_JOURS = 400;
const tableAbsente = (e: unknown) => /PGRST205|does not exist|Could not find the table/i.test(String((e as any)?.message || e));
const nombre = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const minorOuNull = (v: unknown) => { const n = nombre(v); return n === null || n < 0 ? null : versMinor(n); };

async function parLots<T>(ids: string[], lire: (lot: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 150) out.push(...await lire(ids.slice(i, i + 150)));
  return out;
}

export function reglagesEconomie(params: Record<string, any>): ReglagesEco {
  const taux = params['cotisations.taux'];
  const t = taux && typeof taux === 'object' ? (Number(taux.urssaf) || 0) + (Number(taux.cfp) || 0) : null;
  const f = params['economie.couts_par_commande'] || {};
  const eur = (k: string) => (typeof f[k] === 'number' && f[k] >= 0 ? versMinor(f[k]) : null);
  // Hypothèses provisoires (§ 3, 7/12) : appliquées sauf refus explicite du titulaire (false).
  const h = params['economie.hypotheses'] && typeof params['economie.hypotheses'] === 'object' ? params['economie.hypotheses'] : {};
  return { tauxCotisations: t && t > 0 && t < 1 ? t : null, preparationMinor: eur('preparation_eur'), autresVariablesMinor: eur('autres_variables_eur'),
    emballageCaisseMinor: eur('emballage_caisse_eur'), emballageWebMinor: eur('emballage_web_eur'),
    hypotheseTempsTitulaire: h.temps_titulaire_non_compte !== false, hypotheseAucunAutreVariable: h.aucun_autre_cout_variable !== false };
}

/** Comptes que le titulaire confirme comme emballages (economie.comptes_emballages) ; absent = aucun, 6026 mis à part. */
export function comptesEmballages(params: Record<string, any>): string[] {
  const v = params['economie.comptes_emballages'];
  return Array.isArray(v) ? v.filter((c: unknown): c is string => typeof c === 'string' && /^60\d{2,6}$/.test(c)) : [];
}

/** Les 12 mois (AAAA-MM) qui finissent au mois du jour donné. */
export function douzeMois(auj: string): string[] {
  const [a, m] = auj.split('-').map(Number);
  return Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(a, m - 1 - i, 1)).toISOString().slice(0, 7)).reverse();
}

/** Médiane des coûts réels d'étiquette par mode de livraison (expéditions web, coût > 0). */
export function medianesTransport(envois: Array<{ mode: string | null; minor: number | null }>): Record<string, { minor: number; envois: number }> {
  const par = new Map<string, number[]>();
  for (const e of envois) if (e.mode && e.mode !== 'pickup' && e.minor !== null && e.minor > 0) par.set(e.mode, [...(par.get(e.mode) || []), e.minor]);
  const out: Record<string, { minor: number; envois: number }> = {};
  for (const [mode, v] of Array.from(par.entries())) {
    const s = [...v].sort((x, y) => x - y);
    const mid = Math.floor(s.length / 2);
    out[mode] = { minor: s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2), envois: s.length };
  }
  return out;
}

/**
 * Frais de paiement lus par S10 (mouvements_stripe) pour une commande : une vente web par
 * son numéro de commande ; une vente de caisse (Tap to Pay, sans numéro de commande chez
 * Stripe) par le numéro de SA facture. Ce numéro vient de public.invoices :
 * orders.invoice_number n'est pas renseigné pour la caisse (constat du 7/12, 68 sur 68).
 * Somme des frais de ses factures rattachées ; null si aucun mouvement, jamais 0.
 */
export function fraisLus(numeroCommande: string | null, numerosFacture: Array<string | null | undefined>, fraisPar: Map<string, number>): number | null {
  if (numeroCommande && fraisPar.has('commande:' + numeroCommande)) return fraisPar.get('commande:' + numeroCommande)!;
  const cles = Array.from(new Set(numerosFacture.filter((n): n is string => typeof n === 'string' && n.length > 0)))
    .map(n => 'facture:' + n).filter(c => fraisPar.has(c));
  return cles.length ? cles.reduce((s, c) => s + fraisPar.get(c)!, 0) : null;
}

/** Dernier prix de ticket validé par produit, en € (prix en couronnes ÷ change du ticket), hors port d'approche. */
export function derniersPrixTicket(lignes: Array<{ product_id: string; releve_le: string; prix_sek: number | string; change_estime: number | string; source: string }>): Map<string, number> {
  const dernier = new Map<string, { jour: string; eur: number }>();
  for (const l of lignes) {
    const eur = Number(l.prix_sek) / Number(l.change_estime);
    if (l.source !== 'ticket' || !(eur > 0) || !Number.isFinite(eur)) continue;
    const jour = String(l.releve_le).slice(0, 10);
    const d = dernier.get(l.product_id);
    if (!d || jour > d.jour) dernier.set(l.product_id, { jour, eur: Math.round(eur * 10000) / 10000 });
  }
  return new Map(Array.from(dernier.entries()).map(([k, v]) => [k, v.eur]));
}

const economieLignes: Tache = async (ctx: ContexteTache): Promise<ResultatTache> => {
  const debut = new Date();
  const auj = jourDe(ctx.maintenant);
  const depuis = ajouterJours(auj, -FENETRE_JOURS);
  const [payees, params, produitsBruts, habituels, agregats, prixTickets] = await Promise.all([
    toutLire((de, a) => growthDb().from('v_paid_orders').select('id, order_number, jour, status, lines, shipping, total, currency, canal')
      .eq('boutique_id', ctx.boutique).gte('jour', depuis).lte('jour', auj).order('id').range(de, a), 'commandes payées'),
    lireParametres(ctx.boutique),
    toutLire((de, a) => supabaseAdmin.from('products').select('id, cost_price, bundle_items, category_id').eq('boutique_id', ctx.boutique).order('id').range(de, a), 'produits'),
    toutLire((de, a) => supabaseAdmin.from('product_suppliers').select('product_id, supplier_id').eq('is_preferred', true).order('product_id').range(de, a), 'fournisseurs habituels'),
    // Comptabilité (§ 3) : charges mensuelles par compte, remontées d'Odoo (314), sommes seulement.
    lireAgregatsOdoo(ctx.boutique),
    toutLire((de, a) => supplyDb().from('prix_fournisseurs').select('product_id, releve_le, prix_sek, change_estime, source, magasin, source_ref')
      .eq('boutique_id', ctx.boutique).eq('source', 'ticket').order('product_id').order('releve_le').order('magasin').order('source_ref').range(de, a), 'prix des tickets')
      .catch(e => { if (tableAbsente(e)) return []; throw e; }),
  ]);
  const ids = payees.map((o: any) => String(o.id));
  const [couts, instantanes, factures, frais] = await Promise.all([
    parLots(ids, async lot => {
      const r = await supabaseAdmin.from('orders').select('id, invoice_number, refunded_amount, transport_cost_real, packaging_cost, stripe_fee_eur, fx_source, stripe_balance_tx, delivery_mode').in('id', lot);
      if (r.error) throw new Error('coûts des commandes : ' + r.error.message);
      return r.data || [];
    }),
    parLots(ids, async lot => {
      const r = await supabaseAdmin.from('conversion_order_cost_snapshots').select('order_id, currency, pmp_marchandises_minor, pmp_cadeaux_minor, couts_justifies').in('order_id', lot);
      if (r.error && tableAbsente(r.error)) return [];
      if (r.error) throw new Error('instantanés Conversion : ' + r.error.message);
      return r.data || [];
    }),
    parLots(ids, async lot => {
      const r = await supabaseAdmin.from('invoices').select('order_id, number, total_tva, total_ttc, status, finalized_at').in('order_id', lot).eq('status', 'paid');
      if (r.error) throw new Error('factures : ' + r.error.message);
      return r.data || [];
    }),
    // Frais réels lus par S10 : vente web rattachée par numéro de commande, vente de caisse par numéro de facture.
    toutLire((de, a) => supplyDb().from('mouvements_stripe').select('commande, facture, frais_minor').eq('boutique_id', ctx.boutique)
      .gte('jour', ajouterJours(depuis, -3)).or('commande.not.is.null,facture.not.is.null').order('mouvement_id').range(de, a), 'frais Stripe')
      .catch(e => { if (tableAbsente(e)) return []; throw e; }),
  ]);

  const franchise = params['fiscal.franchise_tva'] !== false;
  const fournisseur = new Map(habituels.map((h: any) => [String(h.product_id), String(h.supplier_id)]));
  const tickets = derniersPrixTicket(prixTickets as any[]);
  const produits = new Map<string, ProduitEco>(produitsBruts.map((p: any) => [String(p.id), {
    cout: nombre(p.cost_price), lot: Array.isArray(p.bundle_items) && p.bundle_items.length > 0,
    categorieId: p.category_id || null, fournisseurId: fournisseur.get(String(p.id)) || null,
    coutTicket: tickets.get(String(p.id)) ?? null,
  }]));
  const coutsPar = new Map(couts.map((c: any) => [String(c.id), c]));

  // Postes répartis depuis la comptabilité (12 mois), et médiane des étiquettes réelles par mode de livraison.
  const fenetre = douzeMois(auj);
  const commandesParMois: Record<string, number> = {};
  for (const o of payees) { const m = String(o.jour).slice(0, 7); commandesParMois[m] = (commandesParMois[m] || 0) + 1; }
  const compta = postesComptables(agregats, commandesParMois, fenetre, comptesEmballages(params));
  const reglages: ReglagesEco = {
    ...reglagesEconomie(params),
    emballageCompta: compta.emballage, preparationCompta: compta.preparation, autresCompta: compta.autres,
    transportMedian: medianesTransport(payees.filter((o: any) => o.canal !== 'caisse').map((o: any) => {
      const k = coutsPar.get(String(o.id)) || {};
      return { mode: k.delivery_mode ?? null, minor: minorOuNull(k.transport_cost_real) };
    })),
  };
  const instPar = new Map<string, InstantaneConversion>(instantanes.filter((s: any) => s.currency === 'EUR').map((s: any) => [String(s.order_id), {
    pmpMarchandisesMinor: nombre(s.pmp_marchandises_minor), pmpCadeauxMinor: nombre(s.pmp_cadeaux_minor),
    coutsJustifies: (s.couts_justifies && typeof s.couts_justifies === 'object' ? s.couts_justifies : {}) as Partial<Record<PosteContribution, MontantJustifie>>,
  }]));
  const facturesPar = new Map<string, any[]>();
  for (const f of factures) if (f.finalized_at) facturesPar.set(String(f.order_id), [...(facturesPar.get(String(f.order_id)) || []), f]);
  // Numéros de facture par commande (invoices.order_id est du texte) : seule clé d'une vente de caisse.
  const numerosPar = new Map<string, string[]>();
  for (const f of factures) {
    const cle = String(f.order_id).toLowerCase();
    if (typeof f.number === 'string' && f.number) numerosPar.set(cle, [...(numerosPar.get(cle) || []), f.number]);
  }
  const fraisPar = new Map<string, number>();
  for (const m of frais) {
    const cle = m.commande ? 'commande:' + m.commande : 'facture:' + m.facture;
    fraisPar.set(cle, (fraisPar.get(cle) || 0) + Number(m.frais_minor || 0));
  }

  const lignes: LigneEconomie[] = [];
  const ventes: LigneVente[] = [];
  const contributions = new Map<string, ReturnType<typeof calculerContribution>>();
  for (const o of payees) {
    const id = String(o.id);
    const k = coutsPar.get(id) || {};
    const devise = String(o.currency || 'EUR');
    const totalMinor = minorOuNull(o.total);
    const rembourseMinor = minorOuNull(k.refunded_amount ?? 0);
    if (totalMinor === null || rembourseMinor === null) continue;
    const fs = facturesPar.get(id) || [];
    const facture = fs.length === 1 && minorOuNull(fs[0].total_ttc) === totalMinor ? minorOuNull(fs[0].total_tva) : null;
    const verifie = k.fx_source === 'stripe' && k.stripe_balance_tx && rembourseMinor === 0 ? minorOuNull(k.stripe_fee_eur) : null;
    const lu = fraisLus(o.order_number || null, [k.invoice_number, ...(numerosPar.get(id.toLowerCase()) || [])], fraisPar);
    const commande: CommandeEco = {
      id, numero: o.order_number || null, jour: String(o.jour).slice(0, 10), canal: o.canal === 'caisse' ? 'caisse' : 'web', devise,
      totalMinor, portMinor: minorOuNull(o.shipping) ?? 0, rembourseMinor, livraison: k.delivery_mode || null,
      transportMinor: minorOuNull(k.transport_cost_real), emballageMinor: minorOuNull(k.packaging_cost),
      frais: verifie !== null ? { minor: verifie, source: 'balance_stripe' } : lu !== null ? { minor: lu, source: 'mouvements_stripe' } : null,
      taxeMinor: facture !== null ? facture : franchise ? 0 : null,
      lignes: (Array.isArray(o.lines) ? o.lines : []).filter((l: any) => l && typeof l === 'object').map((l: any) => ({
        productId: typeof l.product_id === 'string' ? l.product_id.toLowerCase() : null,
        quantite: Number(l.qty) || 0, prixUnitaireMinor: minorOuNull(l.price) ?? 0,
      })),
    };
    const c = calculerContribution(entreeCommande(commande, instPar.get(id) || null, produits, reglages));
    contributions.set(id, c);
    for (const l of lignesEconomie(commande, c, produits)) {
      lignes.push(l);
      ventes.push({ commande: id, productId: l.product_id || 'inconnu', recetteMinor: l.recette_minor,
        axes: { produit: l.product_id, mois: l.jour.slice(0, 7), canal: l.canal, categorie: l.categorie_id, fournisseur: l.fournisseur_id } });
    }
  }

  // § 3 (7/12) : lignes web des 90 derniers jours, celles que lit la veille MIE, et source de chaque poste.
  const depuis90 = ajouterJours(auj, -90);
  const web90 = lignes.filter(l => l.canal === 'web' && l.jour >= depuis90);
  const resumeWeb = resumeEconomie(web90);
  const sources: Record<string, Record<string, number>> = {};
  for (const id of Array.from(new Set(web90.map(l => l.order_id)))) {
    const c = contributions.get(id);
    if (!c) continue;
    for (const [poste, m] of Object.entries(c.couts)) {
      if (poste === 'acquisition') continue;
      const s = m.etat === 'missing' ? 'manquant' : String(m.source || '').split(':')[0];
      const p = sources[poste] || (sources[poste] = {});
      p[s] = (p[s] || 0) + 1;
    }
  }

  const mois = auj.slice(0, 7);
  const duMois = resumeEconomie(lignes.filter(l => l.jour.startsWith(mois)));
  const tout = resumeEconomie(lignes);
  const parProduit = agreger(ventes, contributions, 'produit');
  const faibles = sousRentables(parProduit);
  // Transport sortant du mois : coût réel des étiquettes (cron livraisons), commandes payées du mois ; caisse hors champ.
  const transportMois = transportSortant(payees.filter((o: any) => String(o.jour).startsWith(mois) && o.canal !== 'caisse').map((o: any) => {
    const k = coutsPar.get(String(o.id)) || {};
    return { delivery_mode: k.delivery_mode ?? null, transport_cost_real: nombre(k.transport_cost_real) };
  }));
  const faits: FaitNouveau[] = [
    { domaine: 'charges', cle: 'charges.transport_sortant.mois', valeur: transportMois.valeur, periodeDebut: mois + '-01', periodeFin: auj, detail: transportMois.detail },
    { domaine: 'rentabilite', cle: 'resultat.contribution.mois', periodeDebut: mois + '-01', periodeFin: auj,
      valeur: !duMois.commandes ? reel(0, 'S06 : aucune commande payée ce mois', 'B')
        : !duMois.manquantes ? (duMois.estimees ? estime(duMois.contributionMinor, 'S06 contribution avant acquisition') : reel(duMois.contributionMinor, 'S06 contribution avant acquisition', 'B'))
        : manquant('S06 : ' + duMois.manquantes + ' commande(s) sans contribution'),
      quantite: duMois.commandes,
      detail: { ...duMois, partiel_minor: duMois.contributionMinor, avant_acquisition: true } },
    mesure('rentabilite', 'rentabilite.couverture_commandes', tout.commandes ? Math.round((tout.couvertes / tout.commandes) * 1000) / 10 : 0, 'S06 economie_lignes', 'B',
      { commandes: tout.commandes, couvertes: tout.couvertes, manquantes: tout.manquantes, postes_manquants: tout.postesManquants, fenetre_jours: FENETRE_JOURS }, auj),
    mesure('rentabilite', 'rentabilite.couverture_web_90j', web90.length ? Math.round((web90.filter(l => l.contribution_minor !== null).length / web90.length) * 1000) / 10 : 0,
      'S06 economie_lignes (web, 90 jours)', 'B', {
        lignes: web90.length, lignes_calculables: web90.filter(l => l.contribution_minor !== null).length,
        lignes_realisees: web90.filter(l => l.etat === 'realized').length,
        commandes: resumeWeb.commandes, couvertes: resumeWeb.couvertes, manquantes: resumeWeb.manquantes,
        postes_manquants: resumeWeb.postesManquants, sources_par_poste: sources,
        comptabilite: compta.detail,
        hypotheses: { temps_titulaire_non_compte: reglages.hypotheseTempsTitulaire, aucun_autre_cout_variable: reglages.hypotheseAucunAutreVariable },
        note: 'realized exige une pièce pour chaque poste ; la marge calculable est la contribution non nulle (realized ou estimated)',
      }, auj),
    mesure('rentabilite', 'rentabilite.produits_sous_rentables', faibles.length, 'S06 agrégat produit', 'C',
      { seuil_taux: 0.15, produits: faibles.slice(0, 20).map(a => ({ product_id: a.cle, taux: a.tauxContribution, recette_minor: a.recetteCouverteMinor })) }, auj),
  ];
  const compteurs = { commandes: payees.length, lignes: lignes.length, couvertes: tout.couvertes, manquantes: tout.manquantes, instantanes_conversion: instPar.size };
  if (ctx.simulation) return { statut: 'ok', message: 'simulation : rien écrit', compteurs };
  await remplacerDerivee('economie_lignes', ctx.boutique, lignes.map(l => ({ boutique_id: ctx.boutique, ...l, calcule_le: new Date().toISOString() })), 'boutique_id,order_id,ligne', debut);
  await ecrireFaits(ctx.boutique, faits, ctx.maintenant);
  return { statut: 'ok', compteurs };
};

export const TACHES_SUPPLY_ECONOMIE: Record<string, Tache> = { 'supply.economie_lignes': economieLignes };
