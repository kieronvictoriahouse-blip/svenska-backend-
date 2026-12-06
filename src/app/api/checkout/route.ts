import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase';
import { livraisonBoutique, PAYS_FRAIS } from '@/lib/shipping';
import { calculerTotauxDevis, tariferLigneDevis, type LigneDevis, type RefusDevis } from '@/lib/conversion/devis';
import { cleVueCommande, creerVueCommande } from '@/lib/conversion/vue-commande';
import { correspondAuDevis, lireDevisAccepte, sessionRespecteDevis } from '@/lib/conversion/preuve-devis';
import {
  cleStripeTentative, empreinteTentative, enregistrerEvenementTentative, enregistrerSessionTentative,
  lireIdentiteTentative, reserverStockTentative, reserverTentative,
} from '@/lib/conversion/tentative';
import { evaluatePromo, PromoRefusal } from '@/lib/promo';
import { precommandeActive, SUFFIXE_PRECOMMANDE } from '@/lib/precommande';
import crypto from 'crypto';
import { secretServeur } from '@/lib/secret-interne';
import { BOUTIQUE_DEFAUT, boutiqueDeRequete, configBoutique, boutiqueStricte, type Boutique } from '@/lib/boutique';
import { normDevise, deviseStripe, versMinor, depuisMinor, montantMinimum, formatMontant } from '@/lib/devise';
import { etatSeuilUe } from '@/lib/seuil-ue';
import { verifierPanier, type Ajustement } from '@/lib/panier-dispo';
import { optionsStripeRecette } from '@/lib/conversion/prestataires-recette';

function verifyCustomerToken(token: string): string | null {
  try {
    /* Plus de repli « sd-customer-secret » : le dépôt est public, n'importe
       qui pouvait signer un jeton pour l'email de son choix (cf. secret-interne). */
    const CUSTOMER_SECRET = process.env.CUSTOMER_JWT_SECRET || process.env.SNIPCART_SECRET_KEY
      || secretServeur('CUSTOMER_JWT_SECRET', 'jeton-client');
    const dot = token.lastIndexOf('.');
    if (dot === -1) return null;
    const payload = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expected = crypto.createHmac('sha256', CUSTOMER_SECRET).update(payload).digest('base64url');
    if (sig !== expected) return null;
    const { email, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!email || Date.now() > exp) return null;
    return email as string;
  } catch { return null; }
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

const ADMIN_TEST_EMAILS = (process.env.ADMIN_TEST_EMAILS || '')
  .split(',').map(e => e.trim().toLowerCase()).filter(Boolean);

/* ── Langue du client chez Stripe ─────────────────────────────────
   La page de paiement suivait toujours le français, libellés compris,
   quelle que soit la langue du panier. */
type Langue = 'fr' | 'en' | 'sv';

/** « 9,90 € » en français et en suédois, « €9.90 » en anglais. */
const eur = (n: number, l: Langue) =>
  l === 'en' ? `€${n.toFixed(2)}` : `${n.toFixed(2).replace('.', ',')} €`;

const LIBELLES = {
  retrait:       { fr: 'Retrait en magasin (Click & Collect)', en: 'In-store pickup (Click & Collect)', sv: 'Hämtning i butik (Click & Collect)' },
  relais:        { fr: 'Livraison en point relais', en: 'Delivery to a relay point', sv: 'Leverans till utlämningsställe' },
  relaisGratuit: { fr: 'Livraison gratuite en point relais', en: 'Free delivery to a relay point', sv: 'Fri frakt till utlämningsställe' },
  relaisIntl:    { fr: 'Livraison en point relais — International', en: 'Delivery to a relay point — International', sv: 'Leverans till utlämningsställe — internationellt' },
  gratuite:      { fr: 'Livraison gratuite', en: 'Free delivery', sv: 'Fri frakt' },
  standard:      { fr: 'Livraison standard', en: 'Standard delivery', sv: 'Standardleverans' },
  // Produits frais (migration 070) : Chronopost Chrono 18 à domicile.
  frais:         { fr: 'Chronopost à domicile en 24 h (produits frais)', en: 'Chronopost home delivery in 24 h (fresh products)', sv: 'Chronopost hemleverans inom 24 h (färskvaror)' },
  portOffert:    { fr: 'port offert', en: 'free shipping', sv: 'fri frakt' },
  port:          { fr: 'port', en: 'shipping', sv: 'frakt' },
  supplement:    { fr: 'supplément frais', en: 'fresh supplement', sv: 'tillägg färskvaror' },
};

/* Rappel sous le bouton « Payer » : où va la commande, et le cadeau
   glissé dans le colis — Stripe n'affiche ni l'un ni l'autre. Pas de
   phrase « on vous prévient quand c'est prêt » au retrait : aucun email
   de ce type n'existe aujourd'hui. */
const RAPPEL = {
  relais:   { fr: 'Livraison : ', en: 'Delivery to: ', sv: 'Leverans till: ' },
  retrait:  { fr: 'Retrait : ', en: 'Pickup at: ', sv: 'Hämtas i butiken: ' },
  frais:    { fr: 'Livraison à domicile par Chronopost, en 24 h après l’expédition (produits frais).', en: 'Home delivery by Chronopost, within 24 h of dispatch (fresh products).', sv: 'Hemleverans med Chronopost, inom 24 h efter avsändning (färskvaror).' },
  cadeau:   { fr: 'Cadeau offert : ', en: 'Free gift: ', sv: 'Gåva: ' },
  cadeaux:  { fr: 'Cadeaux offerts : ', en: 'Free gifts: ', sv: 'Gåvor: ' },
};

/* Stripe n'affiche une image que par URL absolue en https. Celles du
   catalogue sont soit l'URL publique du stockage, soit un chemin du site
   (« /media/… », que la vitrine réécrit vers le stockage). */
function imageAbsolue(brut: unknown, vitrine: string): string | null {
  const s = String(brut || '').trim();
  if (!s) return null;
  try {
    const u = new URL(s, vitrine + '/');
    return u.protocol === 'https:' && u.href.length <= 2048 ? u.href : null;
  } catch { return null; }
}

const uneLigne = (s: unknown, max = 300) =>
  String(s || '').replace(/\s*[\r\n]+\s*/g, ', ').replace(/\s{2,}/g, ' ').trim().slice(0, max);

/* Panier qui demande plus que ce qui reste en vente (rupture, article
   masqué depuis, quantité au-delà du disponible) : refus AVANT tout
   paiement, jamais une ligne sautée en silence. `items` garde la forme
   que le panier affiche déjà (nom, disponible, demandé) ; `ajustements`
   dit ligne par ligne (index de la liste reçue) quoi retirer ou réduire,
   pour que le panier se recale seul et montre le nouveau total. */
function refusStock(ajustements: Ajustement[], langue: Langue) {
  return NextResponse.json({
    error: 'Stock insuffisant pour un ou plusieurs articles.',
    code: 'OUT_OF_STOCK',
    items: ajustements.map(a => ({ name: a.nom[langue] || a.nom.fr, available: a.max, requested: a.demande })),
    ajustements,
  }, { status: 409, headers: CORS });
}

/* Messages renvoyés au panier, qui affiche `error` tel quel quand il ne
   connaît pas le `code`. Le détail technique reste dans les logs : un
   acheteur n'a rien à faire d'un message d'API. */
const ERREURS = {
  serveur:  { fr: 'Le paiement n’a pas pu démarrer. Réessayez dans un instant.', en: 'Payment could not be started. Please try again in a moment.', sv: 'Betalningen kunde inte startas. Försök igen om en stund.' },
  commande: { fr: 'Votre commande n’a pas pu être enregistrée. Réessayez dans un instant.', en: 'Your order could not be saved. Please try again in a moment.', sv: 'Din beställning kunde inte sparas. Försök igen om en stund.' },
  devis: { fr: 'Le devis a changé. Vérifiez le total avant de payer.', en: 'The quote has changed. Check the total before paying.', sv: 'Priset har ändrats. Kontrollera totalsumman innan du betalar.' },
  sousTotal: { fr: 'Le montant des articles du panier est invalide.', en: 'The item subtotal is invalid.', sv: 'Varukorgens delsumma är ogiltig.' },
  produits: { fr: 'Les articles du panier ne sont plus disponibles.', en: 'Your basket items are no longer available.', sv: 'Varorna i korgen är inte längre tillgängliga.' },
  variante: { fr: 'Cette variante n’est plus disponible.', en: 'This variant is no longer available.', sv: 'Varianten är inte längre tillgänglig.' },
  minimum: { fr: 'Le minimum de commande n’est pas atteint.', en: 'The minimum order amount has not been reached.', sv: 'Minsta orderbelopp har inte uppnåtts.' },
  quantite: { fr: 'Une quantité du panier est invalide.', en: 'A quantity in your basket is invalid.', sv: 'Ett antal i varukorgen är ogiltigt.' },
  relais:   { fr: 'Choisissez un point relais pour finaliser la commande.', en: 'Please choose a relay point to complete your order.', sv: 'Välj ett utlämningsställe för att slutföra beställningen.' },
  promo:    { fr: 'Ce code ne peut pas être utilisé pour cette commande.', en: 'This code cannot be used for this order.', sv: 'Koden kan inte användas för den här beställningen.' },
  email:    { fr: 'Adresse email invalide.', en: 'Invalid email address.', sv: 'Ogiltig e-postadress.' },
  retrait:  { fr: 'Votre panier contient un produit disponible en retrait en magasin uniquement (click & collect). Sélectionnez ce mode de livraison pour finaliser la commande.', en: 'Your basket contains an item available for in-store pickup only (click & collect). Please select this delivery method to complete your order.', sv: 'Din varukorg innehåller en vara som bara kan hämtas i butik (click & collect). Välj det leveranssättet för att slutföra beställningen.' },
  pays:     { fr: 'Nous ne livrons pas encore ce pays en point relais.', en: 'We do not deliver to relay points in this country yet.', sv: 'Vi levererar ännu inte till utlämningsställen i det här landet.' },
  // Étape 3 : refus propres à une boutique autre que Swedish Cravings.
  boutiqueIndispo: { fr: 'Cette boutique est momentanément indisponible.', en: 'This shop is temporarily unavailable.', sv: 'Den här butiken är tillfälligt otillgänglig.' },
  retraitIndispo:  { fr: 'Le retrait en magasin n’est pas proposé par cette boutique. Choisissez une livraison.', en: 'In-store pickup is not offered by this shop. Please choose a delivery method.', sv: 'Den här butiken erbjuder inte hämtning i butik. Välj ett leveranssätt.' },
  livraisonIndispo: { fr: 'La livraison n’est pas encore disponible pour cette boutique.', en: 'Delivery is not yet available for this shop.', sv: 'Leverans är ännu inte tillgänglig för den här butiken.' },
  // Produits frais (migration 070)
  frais:      { fr: 'Votre panier contient un produit frais : il ne part pas en point relais. Choisissez la livraison Chronopost à domicile en 24 h, ou le retrait à l’atelier.', en: 'Your basket contains a fresh product, which cannot go to a relay point. Please choose Chronopost home delivery in 24 h, or pickup at the workshop.', sv: 'Din varukorg innehåller en färskvara, som inte kan skickas till ett utlämningsställe. Välj hemleverans med Chronopost inom 24 h, eller hämtning i ateljén.' },
  fraisSeul:  { fr: 'La livraison Chronopost à domicile est réservée aux paniers avec produits frais. Choisissez un point relais ou le retrait.', en: 'Chronopost home delivery is only for baskets with fresh products. Please choose a relay point or pickup.', sv: 'Hemleverans med Chronopost gäller bara varukorgar med färskvaror. Välj ett utlämningsställe eller hämtning.' },
};

/* Numéro de commande : count + 1, colonne UNIQUE. Une seule commande
   supprimée suffit à faire retomber le compte sur un numéro déjà pris.
   Aux essais suivants, on repart du plus grand numéro récent, un cran
   plus loin à chaque fois au cas où un paiement concurrent vient de le
   prendre. Préfixe : celui de la boutique (« SD- » pour Swedish Cravings). */
async function numeroCommande(essai: number, prefixe = 'SD-'): Promise<string> {
  const { count } = await supabaseAdmin.from('orders').select('id', { count: 'exact', head: true });
  let n = (count || 0) + 1;
  if (essai > 0) {
    const { data } = await supabaseAdmin
      .from('orders').select('order_number').order('created_at', { ascending: false }).limit(50);
    const nums = (data || [])
      .map((o: any) => parseInt(String(o.order_number || '').replace(/^\D+/, ''), 10))
      .filter(Number.isFinite);
    n = Math.max(n, Math.max(0, ...nums) + 1) + (essai - 1);
  }
  return `${prefixe}${String(n).padStart(4, '0')}`;
}

export async function POST(req: NextRequest) {
  // Langue des messages d'erreur : connue dès le corps lu, français sinon.
  let langue: Langue = 'fr';
  /* Vitrine d'origine (migration 066) : un panier ne paie que les
     produits, codes et offres de SA boutique. Sans paramètre, « sc ». */
  const b = boutiqueDeRequete(req);
  try {
    const body = await req.json();
    const at = new Date();
    const { items, customer_token, delivery_mode, promo_code, customer_note, relay_point_id, relay_point_name, relay_point_address, relay_point_pays, relay_carrier_uuid } = body;
    const identiteTentative = body.checkout_attempt == null ? null : lireIdentiteTentative(body.checkout_attempt);
    let { customer_email } = body;
    const langClient = ['fr', 'en', 'sv'].includes(body.lang) ? body.lang : null;
    langue = langClient || 'fr';
    const devisAccepte = body.devis_accepte == null ? null : lireDevisAccepte(body.devis_accepte);
    if (body.devis_accepte != null && !devisAccepte) {
      return NextResponse.json({ error: ERREURS.devis[langue], code: 'QUOTE_INVALID' }, { status: 400, headers: CORS });
    }
    if (body.checkout_attempt != null && (!identiteTentative || !devisAccepte)) {
      return NextResponse.json({ error: ERREURS.devis[langue], code: 'CHECKOUT_ATTEMPT_INVALID' }, {
        status: 400, headers: CORS,
      });
    }
    const cleVue = identiteTentative ? cleVueCommande() : null;
    if (!identiteTentative && process.env.CONVERSION_CHECKOUT_REQUIRE_ATTEMPT === '1') {
      return NextResponse.json({ error: ERREURS.devis[langue], code: 'CHECKOUT_ATTEMPT_REQUIRED' }, {
        status: 409, headers: CORS,
      });
    }
    if (identiteTentative && (process.env.CONVERSION_CHECKOUT_ATTEMPTS !== '1' || !cleVue)) {
      return NextResponse.json({ error: ERREURS.serveur[langue], code: 'CHECKOUT_ATTEMPTS_UNAVAILABLE' }, {
        status: 503, headers: CORS,
      });
    }
    /* Email demandé dans le panier (relance des paniers abandonnés) :
       une adresse mal formée est refusée ici plutôt que de partir chez
       Stripe puis de rater chaque relance. */
    if (typeof customer_email === 'string') customer_email = customer_email.trim().toLowerCase() || undefined;
    if (customer_email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(customer_email)) {
      return NextResponse.json({ error: ERREURS.email[langue], code: 'BAD_EMAIL' }, { status: 400, headers: CORS });
    }
    const isPickup = delivery_mode === 'pickup';
    const isMondialRelay = delivery_mode === 'mondial_relay';
    /* Produits frais (migration 070) : Chronopost Chrono 18 à domicile,
       proposé seulement aux paniers qui en contiennent (vérifié plus bas). */
    const isDomicileFrais = delivery_mode === 'domicile_frais';

    /* Étape 3 : une autre vitrine encaisse dans SA devise. Sa fiche est
       lue sans repli : absente, illisible ou inactive, on refuse plutôt
       que de débiter 149 kr comme 149 €. Swedish Cravings ne lit rien
       (fiche reste null) : son chemin est câblé en euros. */
    let fiche: Boutique | null = null;
    if (b !== BOUTIQUE_DEFAUT) {
      fiche = await boutiqueStricte(b);
      if (!fiche || fiche.actif === false) {
        return NextResponse.json({ error: ERREURS.boutiqueIndispo[langue], code: 'SHOP_UNAVAILABLE' }, { status: 503, headers: CORS });
      }
      /* Seuil européen de 10 000 € : garde-fou, pas la source légale. Une
         erreur de calcul laisse passer (journalisée). */
      const seuil = await etatSeuilUe().catch((e) => {
        console.error('[checkout] seuil UE illisible', e?.message);
        return null;
      });
      if (seuil?.niveau === 'bloque') {
        return NextResponse.json({ error: ERREURS.boutiqueIndispo[langue], code: 'EU_THRESHOLD' }, { status: 503, headers: CORS });
      }
    }
    const devise = fiche ? normDevise(fiche.devise) : 'EUR';
    const enEuro = devise === 'EUR';
    const cur = deviseStripe(devise);

    // Click & Collect : seulement si la boutique a un lieu de retrait.
    if (fiche && isPickup && fiche.retrait_sur_place === false) {
      return NextResponse.json({ error: ERREURS.retraitIndispo[langue], code: 'PICKUP_UNAVAILABLE' }, { status: 400, headers: CORS });
    }

    const recette = process.env.CONVERSION_RECIPE_MODE === '1';
    const isTestMode = recette || (!!customer_email && ADMIN_TEST_EMAILS.includes(customer_email.toLowerCase()));
    const stripeKey = isTestMode
      ? process.env.STRIPE_SECRET_KEY_TEST
      : process.env.STRIPE_SECRET_KEY;
    if (!stripeKey || (recette && !/^(sk|rk)_test_/.test(stripeKey))) {
      console.error('[checkout] clé Stripe absente');
      return NextResponse.json({ error: ERREURS.serveur[langue], code: 'SERVER_ERROR' }, { status: 500, headers: CORS });
    }

    const stripe = new Stripe(stripeKey, { apiVersion: '2026-04-22.dahlia', ...(recette ? optionsStripeRecette() : {}) });

    // Verify customer token and load profile for name + address
    let customerName = '';
    let customerAddress = '';
    const tokenEmail = customer_token ? verifyCustomerToken(customer_token) : null;
    if (tokenEmail) {
      customer_email = customer_email || tokenEmail;
      const { data: profile } = await supabaseAdmin
        .from('customer_profiles').select('name,address1,city,postal_code,country')
        .eq('email', tokenEmail).maybeSingle();
      if (profile) {
        customerName = profile.name || '';
        if (profile.address1) {
          customerAddress = [profile.address1, profile.city, profile.postal_code, profile.country || 'FR']
            .filter(Boolean).join(', ');
        }
      }
    }
    if (!Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: 'Panier vide' }, { status: 400, headers: CORS });
    }
    /* Quantité entière et positive : une quantité négative faisait baisser
       le sous-total, et toute valeur exotique finissait en erreur Stripe
       après la création du brouillon. */
    for (const it of items) {
      if (!it || typeof it !== 'object') {
        return NextResponse.json({ error: ERREURS.quantite[langue], code: 'BAD_QUANTITY' }, { status: 400, headers: CORS });
      }
      if (it.gift) continue;
      const q = Number(it.quantity);
      if (!Number.isInteger(q) || q < 1 || q > 999) {
        return NextResponse.json({ error: ERREURS.quantite[langue], code: 'BAD_QUANTITY' }, { status: 400, headers: CORS });
      }
      it.quantity = q;
    }
    /* Un colis en point relais sans point relais ne peut pas partir : le
       panier l'empêche, le serveur le refuse aussi. */
    if (isMondialRelay && !relay_point_id) {
      return NextResponse.json({ error: ERREURS.relais[langue], code: 'RELAY_POINT_REQUIRED' }, { status: 400, headers: CORS });
    }

    /* Normalisée et validée AVANT Stripe : le 28/08, une valeur d'env
       malformée a bloqué un client carte en main — « Not a valid URL »
       est un message pour développeur, pas pour un acheteur. Lue dès ici :
       les images des articles en dépendent. */
    const { urlVitrine } = await import('@/lib/urls-instance');
    const baseUrl = await urlVitrine(b);

    const lineItems: any[] = [];
    // Cadeaux du colis, dans les trois langues, pour le rappel chez Stripe.
    const cadeaux: Array<Record<Langue, string>> = [];
    const orderLines: Array<{ product_id: string; preorder?: boolean; variant?: string | null; name: string; name_en?: string; name_sv?: string; qty: number; price: number; image_url?: string }> = [];
    const lignesDevis: LigneDevis[] = [];
    let subtotalMinor = 0;
    /* Part du panier hors articles déjà en promotion : c'est la seule
       sur laquelle portent le code fidélité et le code ami. */
    let baseRemisableMinor = 0;
    let hasPickupOnly = false;
    let hasFrais = false;

    /* Calculé une fois pour tout le panier : le réservé se déduit des
       commandes, il ne dépend pas de la ligne qu'on examine. */
    const { quantitesReservees } = await import('@/lib/reserve');
    const { chargerLots, developper } = await import('@/lib/lots');
    const [reserve, lots] = await Promise.all([quantitesReservees(), chargerLots()]);

    /* Contrôle de stock côté serveur (l'UI peut être contournée), AVANT
       de composer la commande : même règle que le panier à l'affichage
       (lib/panier-dispo — disponible = rayon − réservé, articles hors
       ligne, box par leurs sachets, pré-commandes hors stock). Le 04/12,
       un article masqué à sa rupture était sauté ici sans rien dire :
       16 articles / 51,76 € au panier, 8 / 31,56 € chez Stripe. */
    const ajustements = await verifierPanier(items, b, { reserve, lots });
    if (ajustements.length) return refusStock(ajustements, langue);

    const giftClaims: Array<{ id: string; offer_id?: string }> = [];
    /* Box (migration 054) : ce sont leurs sachets qui sont en rayon. On
       cumule la demande du panier par sachet — box ET achats à l'unité —
       pour les cadeaux, plus bas : un cadeau ne prend pas la boîte que
       le panier paie déjà. */
    const demandeSachets: Record<string, number> = {};
    // Lignes devenues introuvables entre la vérification et la lecture ci-dessous.
    const disparues: number[] = [];

    for (let index = 0; index < items.length; index++) {
      const item = items[index];
      // Les cadeaux (offerts) sont mis de côté : validés + ajoutés à 0 € après le sous-total.
      if (item && item.gift) { giftClaims.push({ id: item.id, ...(typeof item.offer_id === 'string' ? { offer_id: item.offer_id } : {}) }); continue; }
      const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item.id);
      const sortOrder = isUUID ? NaN : parseInt(item.id);
      let q = supabaseAdmin.from('products').select('*, product_variants(*), categories(discount_type, discount_value, discount_start, discount_end)').eq('is_active', true).eq('boutique_id', b);
      q = isUUID ? q.eq('id', item.id) : q.eq('sort_order', sortOrder);
      const { data: product } = await q.maybeSingle();
      /* Vérifié hors ligne juste au-dessus : seul un article masqué entre-
         temps arrive ici. Jamais sauté en silence — refus plus bas. */
      if (!product) { disparues.push(index); continue; }
      if (product.pickup_only) hasPickupOnly = true;
      if (product.frais === true) hasFrais = true;

      /* Pré-commande (migration 065) : vendue SANS stock jusqu'à sa date de
         fin — on achète d'après les commandes reçues. Elle n'entre pas dans
         la demande par sachet : elle ne prend pas l'étagère des articles
         vendus en stock. */
      const precommande = precommandeActive(product);
      const compoBox = lots[product.id];
      if (precommande) {
        // rien sur l'étagère
      } else if (compoBox) {
        for (const it of compoBox) {
          demandeSachets[it.product_id] = (demandeSachets[it.product_id] || 0) + it.qty * item.quantity;
        }
      } else {
        demandeSachets[product.id] = (demandeSachets[product.id] || 0) + item.quantity;
      }

      const ligne = tariferLigneDevis(product, item, devise, at);
      if (!ligne) {
        const varianteAbsente = item.variant && !product.product_variants?.some((variant: { label: string }) =>
          variant.label === item.variant);
        const error = varianteAbsente ? ERREURS.variante[langue] : ERREURS.sousTotal[langue];
        const code = varianteAbsente ? 'VARIANT_UNAVAILABLE' : 'SUBTOTAL_INVALID';
        return NextResponse.json({ error, code }, { status: 400, headers: CORS });
      }
      const price = depuisMinor(ligne.unitMinor, devise);
      const suffix = ligne.variant ? ' — ' + ligne.variant : '';
      /* « — pré-commande » dans le nom de la ligne : il suit la commande
         partout (Stripe, facture, e-mails, écran de préparation). */
      const pre = (l: 'fr' | 'en' | 'sv') => (precommande ? SUFFIXE_PRECOMMANDE[l] : '');
      const name     = (product.name_fr || '') + suffix + pre('fr');
      const name_en  = (product.name_en || product.name_fr || '') + suffix + pre('en');
      const name_sv  = (product.name_sv || product.name_fr || '') + suffix + pre('sv');

      lignesDevis.push(ligne);
      subtotalMinor += ligne.totalMinor;
      baseRemisableMinor += ligne.remisableMinor;

      orderLines.push({
        product_id: product.id, variant: ligne.variant, name, name_en, name_sv, qty: item.quantity, price,
        ...(product.image_url ? { image_url: product.image_url } : {}),
        ...(precommande ? { preorder: true, preorder_ship_date: product.preorder_ship_date || null } : {}),
      });

      const image = imageAbsolue(product.image_url, baseUrl);
      lineItems.push({
        price_data: {
          currency: cur,
          product_data: {
            name: langue === 'en' ? name_en : langue === 'sv' ? name_sv : name,
            ...(image ? { images: [image] } : {}),
          },
          // Prix natif de la boutique, en unités mineures de sa devise.
          unit_amount: ligne.unitMinor,
        },
        quantity: item.quantity,
      });
    }

    /* Article masqué entre la vérification et sa lecture : on revérifie
       pour le nommer, et on refuse — le client verrait sinon un montant
       plus bas chez Stripe que dans son panier. */
    if (disparues.length) {
      const encore = await verifierPanier(items, b, { reserve, lots });
      return refusStock(encore.length ? encore : disparues.map(index => ({
        index, id: String(items[index].id), product_id: null, demande: items[index].quantity, max: 0,
        nom: { fr: 'Un article de votre panier', en: 'An item in your basket', sv: 'En vara i din varukorg' },
        ...(items[index].variant ? { variant: String(items[index].variant) } : {}),
      })), langue);
    }

    if (lineItems.length === 0) {
      return NextResponse.json({ error: ERREURS.produits[langue], code: 'PRODUCTS_NOT_FOUND' }, { status: 400, headers: CORS });
    }

    /* Le sous-total que le panier affichait : un écart veut dire que le
       client va lire chez Stripe un autre montant que chez nous. Le prix
       du serveur fait foi ; l'écart est écrit dans les logs pour qu'on
       le voie (prix en cache, remise mal recopiée…). */
    const subtotal = depuisMinor(subtotalMinor, devise);
    const baseRemisable = depuisMinor(baseRemisableMinor, devise);
    const affiche = Number(body.sous_total);
    if (Number.isFinite(affiche) && Math.abs(affiche - subtotal) > 0.01) {
      console.warn('[checkout] écart panier/serveur', JSON.stringify({ affiche, serveur: Math.round(subtotal * 100) / 100, lignes: orderLines.map(l => [l.product_id, l.qty, l.price]) }));
    }

    // ── Cadeau offert : validé 100% côté serveur (impossible de forcer un produit gratuit) ──
    // On n'ajoute le cadeau à 0 € que si : offre gift active + valide, sous-total (hors cadeau)
    // ≥ seuil, et le produit demandé fait bien partie des cadeaux éligibles.
    if (giftClaims.length > 0) {
      try {
        const { dansLaPeriode } = await import('@/lib/promo');
        const { data: gifts } = await supabaseAdmin
          .from('promo_codes').select('*').eq('type', 'gift').eq('is_active', true).eq('boutique_id', b)
          .order('created_at', { ascending: false });
        /* Plusieurs offres peuvent cohabiter (« Center offert » ET
           « 2 dipmix achetés, le 3e offert ») : chacune est jugée seule,
           sur le panier payé, et ne sert que les cadeaux qui lui sont
           rattachés. */
        const offres = (gifts || []).filter((p: any) =>
          // Dates jugées au jour de Paris, comme les codes (cf. @/lib/promo).
          dansLaPeriode(p, at) === 'ok' && (!p.max_uses || (p.used_count || 0) < p.max_uses));
        /* Combien de cadeaux le panier merite REELLEMENT — calcule ici,
           jamais depuis le panier. « 2 Piffi achetes, 1 dip offert »
           peut en accorder plusieurs ; l'ancien code n'en donnait qu'un
           quoi qu'il arrive. */
        const { cadeauxDus, listeIds } = await import('@/lib/cadeau');
        /* Compté sur les lignes VALIDÉES (produit actif, quantité
           contrôlée, payées) — jamais sur le panier brut. Les demandes de
           cadeau (`gift: true`) n'ont pas de quantité contrôlée : un
           « cadeau » portant l'identifiant d'un produit déclencheur et
           une quantité de 100 comptait comme 100 achats, et ouvrait droit
           à autant de cadeaux réclamés. */
        /* Instantané AVANT d'ajouter les cadeaux : un cadeau d'une offre
           ne doit pas compter comme achat déclencheur d'une autre. */
        const lignesPayees = orderLines.map(l => ({ product_id: l.product_id, qty: l.qty }));
        const pris = new Set<number>();   // indices des demandes déjà servies
        /* Cadeaux déjà servis, par produit : deux offres qui donnent le
           même produit ne doivent pas promettre deux fois la dernière boîte. */
        const servis: Record<string, number> = {};

        for (const offer of offres) {
          const dus = cadeauxDus(offer, lignesPayees, subtotal);
          if (dus <= 0) continue;
          const ids = listeIds((offer as any).gift_product_ids);
          /* On sert les cadeaux demandes, dans l'ordre, jusqu'a
             concurrence de ce qui est du. Un client qui en reclame trois
             pour deux merites en recoit deux. Une demande qui nomme son
             offre ne sert qu'elle ; sans nom (ancien panier), elle va à
             la première offre qui propose ce produit. */
          const retenus: Array<{ id: string; offer_id?: string }> = [];
          giftClaims.forEach((g, i) => {
            if (retenus.length >= dus || pris.has(i) || !ids.includes(g.id)) return;
            if (g.offer_id && g.offer_id !== (offer as any).id) return;
            pris.add(i);
            retenus.push(g);
          });

          for (const claim of retenus) {
            const { data: gp } = await supabaseAdmin
              .from('products')
              .select('id, name_fr, name_en, name_sv, image_url, is_active, track_stock, stock')
              .eq('id', claim.id).eq('is_active', true).eq('boutique_id', b).maybeSingle();
            /* Un cadeau en rupture n'est pas un cadeau : on l'omet
               plutot que de promettre ce qu'on ne peut pas mettre dans
               le carton. Le disponible tient compte du reserve. */
            /* « 2 dipmix achetés, le 3e offert » : le cadeau est souvent le
               même produit que ceux achetés, et deux offres peuvent donner
               le même. On retire donc aussi ce que le panier paie déjà et
               les cadeaux déjà servis. */
            const dispo = gp
              ? (Number(gp.stock) || 0) - (reserve[gp.id] || 0) - (demandeSachets[gp.id] || 0) - (servis[gp.id] || 0)
              : 0;
            const servable = gp && !(gp.track_stock === true && dispo <= 0);
            if (gp && servable) {
              servis[gp.id] = (servis[gp.id] || 0) + 1;
              orderLines.push({
                product_id: gp.id,
                name: (gp.name_fr || 'Cadeau') + ' (offert)',
                name_en: (gp.name_en || gp.name_fr || 'Gift') + ' (free gift)',
                name_sv: (gp.name_sv || gp.name_fr || 'Gåva') + ' (gåva)',
                qty: 1, price: 0,
                ...(gp.image_url ? { image_url: gp.image_url } : {}),
              });
              cadeaux.push({ fr: gp.name_fr || '', en: gp.name_en || gp.name_fr || '', sv: gp.name_sv || gp.name_fr || '' });
            }
          }
        }
      } catch (giftErr) {
        console.warn('[checkout] gift error (non-fatal):', giftErr);
      }
    }

    /* Cadeau de relance : le client arrive d'un email de relance dont
       l'offre de la semaine était un produit offert. Le jeton du brouillon
       d'origine fait foi — sans lui, rien n'est ajouté. */
    /* Relances : Swedish Cravings seulement pour l'instant — cadeauDeReprise
       ne connaît pas la boutique, et un cadeau SC n'a rien à faire dans le
       panier d'une autre vitrine. */
    if (body.reprise && b === BOUTIQUE_DEFAUT) {
      try {
        const { cadeauDeReprise } = await import('@/lib/relance-panier');
        const c = await cadeauDeReprise(body.reprise);
        if (c && !orderLines.some(l => l.product_id === c.id && l.price === 0)) {
          orderLines.push({
            product_id: c.id,
            name: (c.name_fr || 'Cadeau') + ' (offert)',
            name_en: (c.name_en || c.name_fr || 'Gift') + ' (free gift)',
            name_sv: (c.name_sv || c.name_fr || 'Gåva') + ' (gåva)',
            qty: 1, price: 0,
            ...(c.image_url ? { image_url: c.image_url } : {}),
          });
          cadeaux.push({ fr: c.name_fr || '', en: c.name_en || c.name_fr || '', sv: c.name_sv || c.name_fr || '' });
        }
      } catch (e) { console.warn('[checkout] cadeau de relance (non bloquant):', e); }
    }

    if (!Number.isSafeInteger(subtotalMinor) || subtotalMinor <= 0) {
      return NextResponse.json({ error: ERREURS.sousTotal[langue], code: 'SUBTOTAL_INVALID' }, { status: 400, headers: CORS });
    }

    /* Code promo — mêmes règles et même vocabulaire de refus que
       /api/promo/validate. Tout refus remonte au panier (PROMO_REFUSED +
       reason) : un code ignoré en silence faisait payer plein tarif un
       client à qui le panier venait d'afficher la remise. Le coupon Stripe
       n'est créé qu'au moment d'ouvrir la session. */
    let discountAmount = 0;
    let promoCodeId: string | null = null;
    let isFreeShippingPromo = false;
    const codeSaisi = typeof promo_code === 'string' ? promo_code.toUpperCase().trim() : '';
    let pilote: { reservationId: string; version: string; quoteId: string; cartId: string; tentativeId: string } | null = null;
    const refuserPilote = () => NextResponse.json({ error: ERREURS.devis[langue], code: 'CHECKOUT_PILOT_UNAVAILABLE' }, {
      status: 409, headers: CORS,
    });

    if (body.conversion_pilot != null) {
      const { reservationId, version, quoteId } = body.conversion_pilot;
      if (!recette || !identiteTentative || !isPickup || !devisAccepte || codeSaisi || items.some((item: { gift?: boolean }) => item.gift) ||
          typeof reservationId !== 'string' || typeof version !== 'string' || typeof quoteId !== 'string') return refuserPilote();
      const [{ lireDemandeDevis }, { chargerDevis }, { verifierReservationCheckoutRecette }] = await Promise.all([
        import('@/lib/conversion/devis-public'), import('@/lib/conversion/charger-devis'), import('@/lib/conversion/checkout-offres-recette'),
      ]);
      const demande = lireDemandeDevis({ items, delivery_mode: 'pickup', country: devisAccepte.pays });
      if (!demande) return refuserPilote();
      const actuel = await chargerDevis(demande, b, at);
      if (!actuel.ok || actuel.quote.quote_id !== quoteId) return refuserPilote();
      pilote = { reservationId, version, quoteId, cartId: identiteTentative.cartId, tentativeId: identiteTentative.id };
      const droit = await verifierReservationCheckoutRecette({ ...pilote, phase: 'lire', boutique: b, devise, isTest: isTestMode });
      if (!droit.ok) return refuserPilote();
      discountAmount = depuisMinor(droit.remiseMinor, devise);
    }

    if (codeSaisi) {
      const refuser = (reason: PromoRefusal, minOrder = 0) => NextResponse.json(
        { error: ERREURS.promo[langue], code: 'PROMO_REFUSED', reason, ...(minOrder ? { min_order: minOrder } : {}) },
        { status: 400, headers: CORS },
      );
      const { data: promo, error: promoErr } = await supabaseAdmin
        .from('promo_codes').select('*').eq('code', codeSaisi).eq('boutique_id', b).maybeSingle();
      if (promoErr) console.error('[checkout] lecture du code promo', promoErr.message);
      if (promoErr || !promo) return refuser('invalid');

      if (promo.kind) {
        // Code fidélité ou code ami (@/lib/fidelite).
        const { evaluerCodePerso } = await import('@/lib/fidelite');
        const verdict = await evaluerCodePerso(promo, { email: customer_email, base: baseRemisable });
        if (!verdict.ok) return refuser(verdict.reason);
        discountAmount = verdict.discount;
      } else {
        // Usage du client vérifié avant d'évaluer (une seule requête, si utile)
        let alreadyUsedByCustomer = false;
        if (promo.single_use_per_customer && customer_email) {
          const { data: existingUsage } = await supabaseAdmin
            .from('promo_code_usages')
            .select('id')
            .eq('promo_code_id', promo.id)
            .eq('customer_email', customer_email.toLowerCase())
            .maybeSingle();
          alreadyUsedByCustomer = !!existingUsage;
        }

        const verdict = evaluatePromo(promo, { subtotal, alreadyUsedByCustomer, now: at });
        if (!verdict.ok) return refuser(verdict.reason, verdict.minOrder);
        discountAmount = verdict.discount;
        isFreeShippingPromo = verdict.freeShipping;
      }
      promoCodeId = promo.id;
    }

    const shipCfg = await configBoutique(b, '*').catch((e) => {
      if (devisAccepte) throw e;
      console.error('[checkout] lecture white_label_config', e?.message || e);
      return null;
    });
    const mode = isPickup ? 'pickup' : isMondialRelay ? 'mondial_relay' : isDomicileFrais ? 'domicile_frais' : 'delivery';
    const resultat = calculerTotauxDevis({
      subtotalMinor,
      discountMinor: versMinor(discountAmount, devise),
      codePortOffert: isFreeShippingPromo,
      devise,
      mode,
      pays: isMondialRelay ? relay_point_pays : mode === 'delivery' ? devisAccepte?.pays : undefined,
      fiche,
      configurationLivraison: shipCfg,
      frais: hasFrais,
      retraitSeulement: hasPickupOnly,
      at,
    });
    if (!resultat.ok) {
      const erreurs: Record<RefusDevis, string> = {
        COUNTRY_NOT_SERVED: ERREURS.pays[langue],
        FRESH_DELIVERY_ONLY: ERREURS.fraisSeul[langue],
        FRESH_HOME_ONLY: ERREURS.frais[langue],
        MIN_TOTAL: ERREURS.minimum[langue] + ' (' + formatMontant(montantMinimum(devise), devise, langue) + ')',
        PICKUP_ONLY: ERREURS.retrait[langue],
        PICKUP_UNAVAILABLE: ERREURS.retraitIndispo[langue],
        SHIPPING_NOT_CONFIGURED: ERREURS.livraisonIndispo[langue],
        SUBTOTAL_INVALID: ERREURS.sousTotal[langue],
      };
      return NextResponse.json({ error: erreurs[resultat.code], code: resultat.code }, {
        status: resultat.code === 'SHIPPING_NOT_CONFIGURED' ? 503 : 400,
        headers: CORS,
      });
    }
    const devis = resultat.devis;
    if (devisAccepte && !correspondAuDevis(devisAccepte, devis, devise)) {
      return NextResponse.json({
        error: ERREURS.devis[langue], code: 'QUOTE_CHANGED', devis: { ...devis, currency: devise },
        lines: lignesDevis.map(({ product_id, quantity, variant, unitMinor, totalMinor }) =>
          ({ product_id, quantity, variant, unitMinor, totalMinor })),
      }, { status: 409, headers: CORS });
    }
    const shippingCost = depuisMinor(devis.shippingMinor, devise);
    const grandTotal = depuisMinor(devis.totalMinor, devise);

    const reservation = identiteTentative && cleVue ? await reserverTentative({
      identite: identiteTentative,
      boutique: b,
      isTest: isTestMode,
      empreinte: empreinteTentative(cleVue, {
        devise, devis, orderLines, lineItems, customer_email, customerAddress, customerName,
        relay_point_id, relay_point_name, relay_point_address, relay_carrier_uuid, customer_note,
        promoCodeId, langue, langClient, newsletterOptIn: body.newsletter_optin === true, pilote,
      }),
      at,
    }) : null;
    if (reservation && !reservation.ok) {
      return NextResponse.json({ error: ERREURS.devis[langue], code: reservation.code }, {
        status: 409, headers: CORS,
      });
    }
    const tentative = reservation?.tentative ?? null;
    if (tentative && !await reserverStockTentative(tentative.id, developper(orderLines.filter(l => !l.preorder), lots))) {
      return NextResponse.json({ error: ERREURS.produits[langue], code: 'CHECKOUT_STOCK_CONFLICT' }, {
        status: 409, headers: CORS,
      });
    }
    if (pilote) {
      const { verifierReservationCheckoutRecette } = await import('@/lib/conversion/checkout-offres-recette');
      const droit = await verifierReservationCheckoutRecette({ ...pilote, phase: 'lier', boutique: b, devise, isTest: isTestMode });
      if (!droit.ok || droit.remiseMinor !== devis.discountMinor) return refuserPilote();
    }

    // Créer la commande en statut pending AVANT Stripe
    const brouillon = {
      status:           'pending',
      ...(tentative ? { conversion_attempt_id: tentative.id } : {}),
      customer_email:   customer_email || null,
      // Jeton du lien « reprendre mon panier » envoyé par la relance.
      ...(customer_email && !tentative ? { recovery_token: (await import('@/lib/relance-panier')).jetonRelance() } : {}),
      ...(langClient ? { lang: langClient } : {}),
      customer_name:    customerName || null,
      // For pickup, Stripe won't collect address — store profile address now
      ...(isPickup && customerAddress ? { shipping_address: customerAddress } : {}),
      subtotal,
      shipping:         shippingCost,
      discount:         depuisMinor(devis.discountMinor, devise),
      total:            grandTotal,
      lines:            orderLines,
      delivery_mode:    mode,
      /* Le transporteur du point relais choisi : c'est lui qui doit
         produire l'etiquette. Sans cette valeur, tout partait en
         Mondial Relay, y compris un point Shop2Shop. */
      relay_carrier_uuid: isMondialRelay ? (relay_carrier_uuid || null) : null,
      ...(isTestMode ? { is_test: true } : {}),
      ...(isMondialRelay && relay_point_id ? {
        relay_point_id,
        relay_point_name: relay_point_name || null,
        relay_point_address: relay_point_address || null,
        // Pays par défaut : celui de la boutique (France pour Swedish Cravings).
        relay_point_pays: devis.pays,
      } : {}),
      ...(codeSaisi && (devis.discountMinor > 0 || isFreeShippingPromo) ? { promo_code: codeSaisi } : {}),
      ...(customer_note ? { notes: String(customer_note).slice(0, 1000) } : {}),
      // Swedish Cravings : la base pose 'sc' par défaut, insertion inchangée.
      ...(b !== BOUTIQUE_DEFAUT ? { boutique_id: b } : {}),
      // Devise : la base pose 'EUR' par défaut, écrite seulement hors euro.
      ...(!enEuro ? { currency: devise } : {}),
    };

    /* L'insertion n'était pas vérifiée : sur un numéro déjà pris, la
       session Stripe partait sans commande rattachée (metadata vide) et le
       paiement atterrissait hors du circuit normal. On retente sur un
       doublon de numéro ; sinon, on s'arrête ici, AVANT tout paiement. */
    let draftOrder: { id: string; order_number: string } | null = null;
    if (tentative) {
      const { data, error } = await supabaseAdmin.from('orders')
        .select('id, order_number').eq('conversion_attempt_id', tentative.id).maybeSingle();
      if (error) throw new Error('Lecture du brouillon indisponible');
      draftOrder = data;
    }
    for (let essai = 0; essai < 3 && !draftOrder; essai++) {
      const { data, error } = await supabaseAdmin
        .from('orders')
        .insert({ ...brouillon, order_number: await numeroCommande(essai, fiche?.prefixe_commande || 'SD-') })
        .select('id, order_number')
        .single();
      if (!error && data) { draftOrder = data; break; }
      if (error?.code === '23505' && tentative) {
        const requete = await supabaseAdmin.from('orders')
          .select('id, order_number').eq('conversion_attempt_id', tentative.id).maybeSingle();
        if (requete.error) throw new Error('Rapprochement du brouillon indisponible');
        if (requete.data) { draftOrder = requete.data; break; }
      }
      console.error('[checkout] brouillon non créé', JSON.stringify({ essai, code: error?.code, message: error?.message }));
      if (error?.code !== '23505') break; // autre chose qu'un numéro en double : inutile d'insister
    }
    if (!draftOrder) {
      return NextResponse.json({ error: ERREURS.commande[langue], code: 'ORDER_CREATE_FAILED' }, { status: 500, headers: CORS });
    }

    const orderId = draftOrder.id;
    if (tentative?.stripe_session_id) {
      const session = await stripe.checkout.sessions.retrieve(tentative.stripe_session_id);
      if (session.status === 'expired') {
        await enregistrerEvenementTentative(session.id, 'expired');
        return NextResponse.json({ error: ERREURS.devis[langue], code: 'CHECKOUT_ATTEMPT_CLOSED' }, {
          status: 409, headers: CORS,
        });
      }
      if (session.status !== 'open' || !session.url || !sessionRespecteDevis(session, devis, devise)) {
        return NextResponse.json({ error: ERREURS.devis[langue], code: 'CHECKOUT_RECONCILIATION_REQUIRED' }, {
          status: 409, headers: CORS,
        });
      }
      return NextResponse.json({ url: session.url, order_id: orderId }, { headers: CORS });
    }

    /* Paniers en cours : le panier suivi en direct est rattaché à sa
       commande, l'écran /admin/paniers suit ensuite son statut. Jamais
       bloquant : le paiement passe même si ce suivi échoue. */
    if (typeof body.panier_sid === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(body.panier_sid)) {
      try {
        await supabaseAdmin.from('live_carts').update({ order_id: orderId, updated_at: new Date().toISOString() }).eq('sid', body.panier_sid);
      } catch { /* migration 069 absente */ }
    }

    const retour = tentative && cleVue
      ? '#order_id=' + orderId + '&order_view=' + creerVueCommande(cleVue, orderId, tentative.expires_at)
      : '?order_id=' + orderId;
    const successUrl = `${baseUrl}/success.html${retour}`;
    const cancelUrl  = `${baseUrl}/panier.html`;

    const rappel: string[] = [];
    if (isMondialRelay && relay_point_name) {
      rappel.push(RAPPEL.relais[langue] + [uneLigne(relay_point_name, 120), uneLigne(relay_point_address)].filter(Boolean).join(', '));
    } else if (isPickup && uneLigne(shipCfg?.address)) {
      rappel.push(RAPPEL.retrait[langue] + uneLigne(shipCfg?.address));
    } else if (isDomicileFrais) {
      rappel.push(RAPPEL.frais[langue]);
    }
    const nomsCadeaux = cadeaux.map(c => c[langue]).filter(Boolean);
    if (nomsCadeaux.length) {
      rappel.push((nomsCadeaux.length > 1 ? RAPPEL.cadeaux : RAPPEL.cadeau)[langue] + nomsCadeaux.join(', '));
    }
    const messageValidation = rappel.join(' · ').slice(0, 1200);

    const stripeCouponId = devis.discountMinor > 0 ? (await stripe.coupons.create({
      amount_off: devis.discountMinor, currency: cur, duration: 'once',
    }, tentative ? { idempotencyKey: cleStripeTentative(tentative.id, 'coupon') } : undefined)).id : null;

    let nomLivraison: string;
    if (isPickup) {
      nomLivraison = LIBELLES.retrait[langue];
    } else if (isMondialRelay) {
      nomLivraison = devis.portBaseOffert ? LIBELLES.relaisGratuit[langue]
        : devis.international
          ? LIBELLES.relaisIntl[langue] + ' (' + formatMontant(shippingCost, devise, langue) + ')'
          : LIBELLES.relais[langue];
    } else if (isDomicileFrais) {
      const port = devis.portBaseOffert ? LIBELLES.portOffert[langue]
        : LIBELLES.port[langue] + ' ' + eur(depuisMinor(devis.portBaseMinor, devise), langue);
      const supplement = eur(depuisMinor(devis.supplementFraisMinor, devise), langue);
      nomLivraison = (LIBELLES.frais[langue] + ' — ' + port + ' + ' + LIBELLES.supplement[langue] + ' ' + supplement).slice(0, 100);
    } else {
      nomLivraison = devis.portBaseOffert ? LIBELLES.gratuite[langue] : LIBELLES.standard[langue];
    }

    const paysDomicile = isDomicileFrais ? PAYS_FRAIS : devisAccepte ? [devis.pays]
      : livraisonBoutique(fiche, shipCfg, { relais: false, at }).paysDomicile;

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: lineItems,
      customer_email: customer_email || undefined,
      locale: langue,
      /* Téléphone : seulement quand un colis part — le transporteur s'en
         sert (étiquette, SMS d'arrivée au relais). En Click & Collect, ce
         n'était qu'un champ de plus avant de pouvoir payer. */
      phone_number_collection: { enabled: !isPickup },
      // Adresse de facturation exigée par la facture Factur-X (EN 16931).
      billing_address_collection: 'required',
      ...(messageValidation ? { custom_text: { submit: { message: messageValidation } } } : {}),
      ...(stripeCouponId ? { discounts: [{ coupon: stripeCouponId }] } : {}),
      /* Livraison à domicile (plus proposée par le panier, gardée pour les
         anciens liens) : le pays n'est connu que chez Stripe, après le
         calcul du port — on la limite donc à la France, seul tarif appliqué
         ici. L'ancienne liste laissait partir la Suisse ou le Royaume-Uni
         à 4,90 €. */
      ...(isPickup || isMondialRelay ? {} : {
        shipping_address_collection: {
          allowed_countries: paysDomicile as NonNullable<Stripe.Checkout.SessionCreateParams['shipping_address_collection']>['allowed_countries'],
        },
      }),
      shipping_options: [{
        shipping_rate_data: {
          type: 'fixed_amount',
          fixed_amount: { amount: devis.shippingMinor, currency: cur },
          display_name: nomLivraison,
        },
      }],
      /* promo_code_id : l'usage du code est compté par le webhook, au
         paiement — plus ici, où chaque panier abandonné consommait un
         usage (max_uses, codes à usage unique). */
      /* boutique : seulement hors Swedish Cravings, pour garder la session
         Stripe de « sc » identique à l'octet près. */
      metadata: {
        order_id: orderId,
        ...(tentative ? { conversion_attempt_id: tentative.id } : {}),
        ...(pilote ? { conversion_pilot: pilote.reservationId, conversion_pilot_version: pilote.version, conversion_pilot_quote: pilote.quoteId } : {}),
        ...(promoCodeId ? { promo_code_id: promoCodeId } : {}),
        ...(b !== BOUTIQUE_DEFAUT ? { boutique: b } : {}),
        /* Case « nouveautés » cochée dans le panier : l'inscription à la
           newsletter se fait au paiement (session-payee), pas avant —
           un panier abandonné n'inscrit personne. */
        ...(body.newsletter_optin === true ? { newsletter: '1', ...(langClient ? { lang: langClient } : {}) } : {}),
      },
      /* Hors euro seulement : la commande se retrouve depuis le paiement
         (rapprochement des versements), et Adaptive Pricing est coupé
         pour que le client paie bien dans la devise de la boutique. */
      ...(!enEuro ? {
        payment_intent_data: { metadata: { order_id: orderId, order_number: draftOrder.order_number, boutique: b } },
      } : {}),
      ...(!enEuro || devisAccepte ? { adaptive_pricing: { enabled: false } } : {}),
      /* 3 h au lieu de 24 : l'expiration déclenche la 1re relance
         (webhook checkout.session.expired). Un client qui revient après
         repasse par le panier, qui recrée une session. */
      expires_at: tentative ? Math.floor(Date.parse(tentative.expires_at) / 1000) : Math.floor(Date.now() / 1000) + 3 * 3600,
      success_url: successUrl,
      cancel_url:  cancelUrl,
    }, tentative ? { idempotencyKey: cleStripeTentative(tentative.id, 'session') } : undefined);

    if (tentative && !await enregistrerSessionTentative(tentative.id, session.id)) {
      return NextResponse.json({ error: ERREURS.serveur[langue], code: 'CHECKOUT_RECONCILIATION_REQUIRED' }, {
        status: 503, headers: CORS,
      });
    }
    if (!session.url || (devisAccepte && !sessionRespecteDevis(session, devis, devise))) {
      console.error('[checkout] montant de session non vérifié', { orderId });
      // Aucun lien de paiement n'est exposé. Ce brouillon ne déclenche pas de relance.
      const { error } = await supabaseAdmin.from('orders')
        .update({ stripe_session_id: session.id, recovery_skip_reason: 'devis Stripe non vérifié' })
        .eq('id', orderId).eq('status', 'pending');
      if (error) console.error('[checkout] devis non vérifié : enregistrement incomplet', { orderId });
      try {
        await stripe.checkout.sessions.expire(session.id);
        if (tentative) await enregistrerEvenementTentative(session.id, 'expired');
      } catch {
        console.error('[checkout] devis non vérifié : expiration à rapprocher', { orderId });
      }
      return NextResponse.json({ error: ERREURS.serveur[langue], code: 'STRIPE_DEVIS_MISMATCH' }, { status: 502, headers: CORS });
    }

    return NextResponse.json({ url: session.url, order_id: orderId }, { headers: CORS });
  } catch (e: unknown) {
    /* Le détail (message Stripe ou base, paramètre fautif) ne part que
       dans les logs ; le client reçoit un message dans sa langue. */
    const err = e as any;
    const msg   = err?.message || 'Unknown error';
    const type  = err?.type  || err?.name  || '';
    const param = err?.param || '';
    const code  = err?.code  || err?.statusCode || '';
    console.error('[checkout]', JSON.stringify({ msg, type, param, code }));
    return NextResponse.json({ error: ERREURS.serveur[langue], code: 'SERVER_ERROR' }, { status: 500, headers: CORS });
  }
}
