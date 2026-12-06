import { NextRequest, NextResponse } from 'next/server';
import { BOUTIQUE_DEFAUT, boutiqueDeRequete, boutiqueStricte, configBoutique } from '@/lib/boutique';
import { normDevise } from '@/lib/devise';
import { type ProduitDevis, tariferLigneDevis } from '@/lib/conversion/devis';
import { composerDevisPublic, LIMITE_CORPS_DEVIS, lireDemandeDevis } from '@/lib/conversion/devis-public';
import { verifierPanier } from '@/lib/panier-dispo';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

const ENTETES = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Boutique',
  'Cache-Control': 'no-store',
};
const CHAMPS_PRODUIT = 'id, sort_order, price, frais, pickup_only, discount_type, discount_value, discount_start, discount_end, product_variants(label, price), categories(discount_type, discount_value, discount_start, discount_end)';
const CHAMPS_LIVRAISON = 'free_shipping_threshold, ship_promo_active, ship_promo_from, ship_promo_until, ship_promo_threshold, ship_promo_threshold_intl';
const CHAMPS_PROMO = 'kind, single_use_per_customer, is_active, max_uses, used_count, valid_from, valid_until, min_order, type, value';

type ProduitCatalogue = ProduitDevis & { sort_order: number | null };

class CorpsTropGrand extends Error {}

async function corpsJson(req: Request): Promise<unknown> {
  const declare = Number(req.headers.get('content-length'));
  if (declare > LIMITE_CORPS_DEVIS) throw new CorpsTropGrand();
  if (!req.body) return null;
  const reader = req.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let longueur = 0;
  let texte = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      longueur += value.byteLength;
      if (longueur > LIMITE_CORPS_DEVIS) throw new CorpsTropGrand();
      texte += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    // Une annulation ou un flux interrompu ne réserve aucun travail serveur supplémentaire.
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(texte + decoder.decode());
}

function refus(code: string, status: number, suite: Record<string, unknown> = {}) {
  return NextResponse.json({ code, ...suite }, { status, headers: ENTETES });
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: ENTETES });
}

export async function POST(req: NextRequest) {
  let corps: unknown;
  try {
    corps = await corpsJson(req);
  } catch (error) {
    return error instanceof CorpsTropGrand
      ? refus('QUOTE_REQUEST_TOO_LARGE', 413)
      : refus('INVALID_QUOTE_REQUEST', 400);
  }
  const demande = lireDemandeDevis(corps);
  if (!demande) return refus('INVALID_QUOTE_REQUEST', 400);

  const boutique = boutiqueDeRequete(req);
  const at = new Date();
  const payants = demande.items.filter((item) => !item.gift);
  const identifiants = Array.from(new Set(payants.map((item) => item.id)));
  const uuids = identifiants.filter((id) => !/^\d+$/.test(id));
  const numeros = identifiants.filter((id) => /^\d+$/.test(id)).map(Number);
  const lireProduits = async (colonne: 'id' | 'sort_order', valeurs: Array<number | string>) => {
    if (!valeurs.length) return [];
    const { data, error } = await supabaseAdmin.from('products').select(CHAMPS_PRODUIT)
      .eq('boutique_id', boutique).eq('is_active', true).in(colonne, valeurs);
    if (error) throw error;
    return (data || []) as unknown as ProduitCatalogue[];
  };

  try {
    const fiche = boutique === BOUTIQUE_DEFAUT ? null : await boutiqueStricte(boutique);
    if (boutique !== BOUTIQUE_DEFAUT && (!fiche || !fiche.actif)) return refus('SHOP_UNAVAILABLE', 503);
    const [configurationLivraison, parUuid, parNumero, ajustements, promotion] = await Promise.all([
      configBoutique(boutique, CHAMPS_LIVRAISON),
      lireProduits('id', uuids),
      lireProduits('sort_order', numeros),
      verifierPanier(demande.items, boutique),
      (async () => {
        if (!demande.promo_code) return null;
        const { data, error } = await supabaseAdmin.from('promo_codes').select(CHAMPS_PROMO)
          .eq('code', demande.promo_code).eq('boutique_id', boutique).maybeSingle();
        if (error) throw error;
        return data;
      })(),
    ]);
    if (ajustements.length) return refus('OUT_OF_STOCK', 409, { ajustements });

    const devise = normDevise(fiche?.devise);
    const catalogue = new Map<string, ProduitCatalogue>();
    for (const produit of parUuid) catalogue.set(produit.id.toLowerCase(), produit);
    for (const produit of parNumero) {
      if (produit.sort_order === null) continue;
      const cle = String(produit.sort_order);
      // Le checkout historique refuserait aussi une référence ancienne ambiguë.
      if (catalogue.has(cle)) return refus('PRODUCTS_NOT_FOUND', 409);
      catalogue.set(cle, produit);
    }

    const lignes = [];
    for (const article of payants) {
      const cle = /^\d+$/.test(article.id) ? String(Number(article.id)) : article.id;
      const produit = catalogue.get(cle);
      if (!produit) return refus('PRODUCTS_NOT_FOUND', 409);
      if (article.variant && !produit.product_variants?.some((variant) => variant.label === article.variant)) {
        return refus('VARIANT_UNAVAILABLE', 409);
      }
      const ligne = tariferLigneDevis(produit, article, devise, at);
      if (!ligne) return refus('SUBTOTAL_INVALID', 409);
      lignes.push(ligne);
    }

    const resultat = composerDevisPublic({ demande, lignes, boutique, devise, fiche, configurationLivraison, promotion, at });
    if (!resultat.ok) {
      if (resultat.code === 'PROMO_REFUSED') {
        return refus(resultat.code, 422, {
          reason: resultat.reason,
          ...(resultat.minimumMinor !== undefined ? { minimumMinor: resultat.minimumMinor } : {}),
        });
      }
      return refus(resultat.code, 422);
    }
    return NextResponse.json(resultat.quote, { headers: ENTETES });
  } catch {
    // Aucun détail de requête, identifiant, code promotionnel ou message amont ne part dans la réponse.
    return refus('QUOTE_UNAVAILABLE', 503);
  }
}
