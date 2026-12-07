import { growthDb } from '@/lib/growth/db';
import { jourDe } from '@/lib/growth/moteurs/pie/commun';
import type { ContexteTache, ResultatTache, Tache } from '@/lib/growth/types';
import { calculerContribution, type MontantJustifie, type PosteContribution } from '@/lib/conversion/contribution';
import { supabaseAdmin } from '@/lib/supabase';
import { ajouterJours, estime, manquant, reel, versMinor } from '../commun';
import { ecrireFaits, type FaitNouveau, lireParametres, mesure, remplacerDerivee, supplyDb, toutLire } from '../db';
import { transportSortant } from '../finance/sources';
import { agreger, type LigneVente, sousRentables } from '../rentabilite/agregats';
import { type CommandeEco, entreeCommande, type InstantaneConversion, type LigneEconomie, lignesEconomie, type ProduitEco, type ReglagesEco, resumeEconomie } from '../rentabilite/economie';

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
  return { tauxCotisations: t && t > 0 && t < 1 ? t : null, preparationMinor: eur('preparation_eur'), autresVariablesMinor: eur('autres_variables_eur'),
    emballageCaisseMinor: eur('emballage_caisse_eur'), emballageWebMinor: eur('emballage_web_eur') };
}

const economieLignes: Tache = async (ctx: ContexteTache): Promise<ResultatTache> => {
  const debut = new Date();
  const auj = jourDe(ctx.maintenant);
  const depuis = ajouterJours(auj, -FENETRE_JOURS);
  const [payees, params, produitsBruts, habituels] = await Promise.all([
    toutLire((de, a) => growthDb().from('v_paid_orders').select('id, order_number, jour, status, lines, shipping, total, currency, canal')
      .eq('boutique_id', ctx.boutique).gte('jour', depuis).lte('jour', auj).order('id').range(de, a), 'commandes payées'),
    lireParametres(ctx.boutique),
    toutLire((de, a) => supabaseAdmin.from('products').select('id, cost_price, bundle_items, category_id').eq('boutique_id', ctx.boutique).order('id').range(de, a), 'produits'),
    toutLire((de, a) => supabaseAdmin.from('product_suppliers').select('product_id, supplier_id').eq('is_preferred', true).order('product_id').range(de, a), 'fournisseurs habituels'),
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
      const r = await supabaseAdmin.from('invoices').select('order_id, total_tva, total_ttc, status, finalized_at').in('order_id', lot).eq('status', 'paid');
      if (r.error) throw new Error('factures : ' + r.error.message);
      return r.data || [];
    }),
    // Frais réels lus par S10 : vente web rattachée par numéro de commande, vente de caisse par numéro de facture.
    toutLire((de, a) => supplyDb().from('mouvements_stripe').select('commande, facture, frais_minor').eq('boutique_id', ctx.boutique)
      .gte('jour', ajouterJours(depuis, -3)).or('commande.not.is.null,facture.not.is.null').order('mouvement_id').range(de, a), 'frais Stripe')
      .catch(e => { if (tableAbsente(e)) return []; throw e; }),
  ]);

  const reglages = reglagesEconomie(params);
  const franchise = params['fiscal.franchise_tva'] !== false;
  const fournisseur = new Map(habituels.map((h: any) => [String(h.product_id), String(h.supplier_id)]));
  const produits = new Map<string, ProduitEco>(produitsBruts.map((p: any) => [String(p.id), {
    cout: nombre(p.cost_price), lot: Array.isArray(p.bundle_items) && p.bundle_items.length > 0,
    categorieId: p.category_id || null, fournisseurId: fournisseur.get(String(p.id)) || null,
  }]));
  const coutsPar = new Map(couts.map((c: any) => [String(c.id), c]));
  const instPar = new Map<string, InstantaneConversion>(instantanes.filter((s: any) => s.currency === 'EUR').map((s: any) => [String(s.order_id), {
    pmpMarchandisesMinor: nombre(s.pmp_marchandises_minor), pmpCadeauxMinor: nombre(s.pmp_cadeaux_minor),
    coutsJustifies: (s.couts_justifies && typeof s.couts_justifies === 'object' ? s.couts_justifies : {}) as Partial<Record<PosteContribution, MontantJustifie>>,
  }]));
  const facturesPar = new Map<string, any[]>();
  for (const f of factures) if (f.finalized_at) facturesPar.set(String(f.order_id), [...(facturesPar.get(String(f.order_id)) || []), f]);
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
    const cleFrais = [o.order_number && 'commande:' + o.order_number, k.invoice_number && 'facture:' + k.invoice_number].find(x => x && fraisPar.has(x));
    const lu = cleFrais ? fraisPar.get(cleFrais)! : null;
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
