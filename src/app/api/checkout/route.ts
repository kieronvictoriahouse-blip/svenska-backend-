import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import { supabaseAdmin } from '@/lib/supabase';
import { livraisonBoutique, SUPPLEMENT_FRAIS, PAYS_FRAIS } from '@/lib/shipping';
import { evaluatePromo, PromoRefusal } from '@/lib/promo';
import { effectiveUnitPrice, isDiscountActive, resolveDiscount } from '@/lib/product-price';
import { precommandeActive, SUFFIXE_PRECOMMANDE } from '@/lib/precommande';
import crypto from 'crypto';
import { secretServeur } from '@/lib/secret-interne';
import { BOUTIQUE_DEFAUT, boutiqueDeRequete, configBoutique, boutiqueStricte, type Boutique } from '@/lib/boutique';
import { normDevise, deviseStripe, versMinor, montantMinimum, formatMontant } from '@/lib/devise';
import { etatSeuilUe } from '@/lib/seuil-ue';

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

/* Nom affiché pour un article du panier qui n'existe plus du tout en base. */
const ARTICLE_INCONNU = { fr: 'Un article de votre panier', en: 'An item in your basket', sv: 'En vara i din varukorg' };

/* Messages renvoyés au panier, qui affiche `error` tel quel quand il ne
   connaît pas le `code`. Le détail technique reste dans les logs : un
   acheteur n'a rien à faire d'un message d'API. */
const ERREURS = {
  serveur:  { fr: 'Le paiement n’a pas pu démarrer. Réessayez dans un instant.', en: 'Payment could not be started. Please try again in a moment.', sv: 'Betalningen kunde inte startas. Försök igen om en stund.' },
  commande: { fr: 'Votre commande n’a pas pu être enregistrée. Réessayez dans un instant.', en: 'Your order could not be saved. Please try again in a moment.', sv: 'Din beställning kunde inte sparas. Försök igen om en stund.' },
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
    const { items, customer_token, delivery_mode, promo_code, customer_note, relay_point_id, relay_point_name, relay_point_address, relay_point_pays, relay_carrier_uuid } = body;
    let { customer_email } = body;
    const langClient = ['fr', 'en', 'sv'].includes(body.lang) ? body.lang : null;
    langue = langClient || 'fr';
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

    const isTestMode = !!customer_email && ADMIN_TEST_EMAILS.includes(customer_email.toLowerCase());
    const stripeKey = isTestMode
      ? (process.env.STRIPE_SECRET_KEY_TEST || process.env.STRIPE_SECRET_KEY)
      : process.env.STRIPE_SECRET_KEY;
    if (!stripeKey) {
      console.error('[checkout] clé Stripe absente');
      return NextResponse.json({ error: ERREURS.serveur[langue], code: 'SERVER_ERROR' }, { status: 500, headers: CORS });
    }

    const stripe = new Stripe(stripeKey, { apiVersion: '2026-04-22.dahlia' });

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
    const orderLines: Array<{ product_id: string; name: string; name_en?: string; name_sv?: string; qty: number; price: number; image_url?: string }> = [];
    let subtotal = 0;
    /* Part du panier hors articles déjà en promotion : c'est la seule
       sur laquelle portent le code fidélité et le code ami. */
    let baseRemisable = 0;
    let hasPickupOnly = false;
    let hasFrais = false;
    const stockErrors: Array<{ name: string; available: number; requested: number }> = [];

    /* Calculé une fois pour tout le panier : le réservé se déduit des
       commandes, il ne dépend pas de la ligne qu'on examine. */
    const { quantitesReservees } = await import('@/lib/reserve');
    const { chargerLots } = await import('@/lib/lots');
    const [reserve, lots] = await Promise.all([quantitesReservees(), chargerLots()]);
    const giftClaims: Array<{ id: string; offer_id?: string }> = [];
    /* Box (migration 054) : ce sont leurs sachets qui sont en rayon. On
       cumule ici la demande du panier par sachet — box ET achats à
       l'unité — pour la confronter au disponible après la boucle. Une
       box et le même sachet à l'unité se disputent la même étagère. */
    const demandeSachets: Record<string, number> = {};
    const boxDuPanier: Array<{ id: string; name: string; qty: number }> = [];

    for (const item of items) {
      // Les cadeaux (offerts) sont mis de côté : validés + ajoutés à 0 € après le sous-total.
      if (item && item.gift) { giftClaims.push({ id: item.id, ...(typeof item.offer_id === 'string' ? { offer_id: item.offer_id } : {}) }); continue; }
      const isUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(item.id);
      const sortOrder = isUUID ? NaN : parseInt(item.id);
      let q = supabaseAdmin.from('products').select('*, product_variants(*), categories(discount_type, discount_value, discount_start, discount_end)').eq('is_active', true).eq('boutique_id', b);
      q = isUUID ? q.eq('id', item.id) : q.eq('sort_order', sortOrder);
      const { data: product } = await q.maybeSingle();
      if (!product) {
        /* Article qui n'est plus en ligne (masqué à la rupture, désactivé) :
           le panier du client en garde une copie et l'affiche toujours. Le
           sauter faisait payer le reste sans prévenir, ou — seul au panier —
           échouer le paiement sur un message générique (« réessayez »), sans
           fin. On le signale comme épuisé : le panier sait l'afficher. */
        let hl = supabaseAdmin.from('products').select('name_fr').eq('boutique_id', b);
        hl = isUUID ? hl.eq('id', item.id) : hl.eq('sort_order', sortOrder);
        const { data: horsLigne } = await hl.maybeSingle();
        stockErrors.push({
          name: horsLigne?.name_fr || ARTICLE_INCONNU[langue],
          available: 0,
          requested: item.quantity,
        });
        continue;
      }
      if (product.pickup_only) hasPickupOnly = true;
      if (product.frais === true) hasFrais = true;

      /* Contrôle de stock côté serveur (l'UI peut être contournée).
         On compare au DISPONIBLE — stock physique moins ce qui est déjà
         dû à des commandes payées non expédiées. Comparer au stock brut
         laisserait vendre deux fois la même boîte : elle est encore en
         rayon, mais elle appartient déjà à quelqu'un. */
      /* Pré-commande (migration 065) : vendue SANS stock jusqu'à sa date de
         fin — on achète d'après les commandes reçues. Elle n'entre ni dans
         le contrôle de stock ni dans la demande par sachet : elle ne doit
         pas prendre l'étagère des articles vendus en stock. */
      const precommande = precommandeActive(product);
      const compoBox = lots[product.id];
      if (precommande) {
        // rien à confronter au disponible
      } else if (compoBox) {
        for (const it of compoBox) {
          demandeSachets[it.product_id] = (demandeSachets[it.product_id] || 0) + it.qty * item.quantity;
        }
        boxDuPanier.push({ id: product.id, name: product.name_fr || product.id, qty: item.quantity });
      } else {
        demandeSachets[product.id] = (demandeSachets[product.id] || 0) + item.quantity;
      }

      if (!precommande && !compoBox && product.track_stock === true && typeof product.stock === 'number') {
        const dispo = product.stock - (reserve[product.id] || 0);
        if (dispo <= 0 || item.quantity > dispo) {
          stockErrors.push({
            name: product.name_fr || product.id,
            available: Math.max(0, dispo),
            requested: item.quantity,
          });
        }
      }

      const variant = item.variant
        ? (product.product_variants || []).find((v: { label: string }) => v.label === item.variant)
        : null;
      /* Remise par article (migration 049) : appliquée ici, côté serveur,
         sur le prix de base (produit ou variante). C'est CE prix qui part
         chez Stripe — l'affichage front n'est qu'un miroir, jamais cru. */
      const basePrice = variant ? variant.price : product.price;
      // Remise produit prioritaire, sinon remise de la catégorie (migration 052).
      const remise    = resolveDiscount(product, product.categories);
      const price     = effectiveUnitPrice(basePrice, remise);
      const suffix   = item.variant ? ` — ${item.variant}` : '';
      /* « — pré-commande » dans le nom de la ligne : il suit la commande
         partout (Stripe, facture, e-mails, écran de préparation). */
      const pre = (l: 'fr' | 'en' | 'sv') => (precommande ? SUFFIXE_PRECOMMANDE[l] : '');
      const name     = (product.name_fr || '') + suffix + pre('fr');
      const name_en  = (product.name_en || product.name_fr || '') + suffix + pre('en');
      const name_sv  = (product.name_sv || product.name_fr || '') + suffix + pre('sv');

      subtotal += price * item.quantity;
      if (!isDiscountActive(remise)) baseRemisable += price * item.quantity;

      orderLines.push({
        product_id: product.id, name, name_en, name_sv, qty: item.quantity, price,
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
          unit_amount: versMinor(price, devise),
        },
        quantity: item.quantity,
      });
    }

    // Panier fait seulement d'articles hors ligne : leur liste part plus bas (OUT_OF_STOCK).
    if (lineItems.length === 0 && stockErrors.length === 0) {
      return NextResponse.json({ error: 'Produits introuvables' }, { status: 400, headers: CORS });
    }

    // Stock insuffisant → on refuse la commande AVANT tout paiement.
    /* Box : chaque sachet doit couvrir TOUTE la demande du panier. Si un
       sachet manque, c'est la box qui est refusée (le client ne voit pas
       ses composants), avec le nombre de box encore possibles. */
    if (boxDuPanier.length) {
      const ids = Object.keys(demandeSachets);
      const { data: sachets } = await supabaseAdmin
        .from('products').select('id, name_fr, stock, track_stock').in('id', ids);
      const parId = Object.fromEntries((sachets || []).map((p: any) => [p.id, p]));
      const dispoSachet = (id: string): number | null => {
        const p = parId[id];
        if (!p || p.track_stock !== true || typeof p.stock !== 'number') return null;
        return p.stock - (reserve[id] || 0);
      };
      for (const bx of boxDuPanier) {
        let possibles: number | null = null;
        for (const it of lots[bx.id]) {
          const d = dispoSachet(it.product_id);
          if (d === null) continue;
          /* Ce que le reste du panier prend déjà sur ce sachet. */
          const autres = (demandeSachets[it.product_id] || 0) - it.qty * bx.qty;
          const p = Math.floor(Math.max(0, d - autres) / it.qty);
          possibles = possibles === null ? p : Math.min(possibles, p);
        }
        if (possibles !== null && bx.qty > possibles) {
          stockErrors.push({ name: bx.name, available: possibles, requested: bx.qty });
        }
      }
    }

    if (stockErrors.length > 0) {
      return NextResponse.json(
        { error: 'Stock insuffisant pour un ou plusieurs articles.', code: 'OUT_OF_STOCK', items: stockErrors },
        { status: 409, headers: CORS },
      );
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
          dansLaPeriode(p) === 'ok' && (!p.max_uses || (p.used_count || 0) < p.max_uses));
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

    // Verrou : un produit "retrait uniquement" (frais, fragile…) impose le click & collect
    // pour toute la commande. On refuse tout autre mode côté serveur (l'UI peut être contournée).
    if (hasPickupOnly && !isPickup) {
      return NextResponse.json(
        { error: ERREURS.retrait[langue], code: 'PICKUP_ONLY' },
        { status: 400, headers: CORS },
      );
    }

    /* Produits frais (migration 070) : jamais en point relais. Ils partent
       en Chronopost Chrono 18 à domicile (France), ou se retirent à
       l'atelier. Cette livraison n'est proposée qu'aux paniers frais, et
       seulement par Swedish Cravings. */
    if (hasFrais && !isPickup && !isDomicileFrais) {
      return NextResponse.json({ error: ERREURS.frais[langue], code: 'FRESH_HOME_ONLY' }, { status: 400, headers: CORS });
    }
    if (isDomicileFrais && (!hasFrais || fiche)) {
      return NextResponse.json({ error: ERREURS.fraisSeul[langue], code: 'FRESH_DELIVERY_ONLY' }, { status: 400, headers: CORS });
    }

    console.log('[checkout] lineItems:', JSON.stringify(lineItems), 'subtotal:', subtotal);

    if (subtotal <= 0) {
      return NextResponse.json({ error: 'Subtotal invalide (prix produit à 0 ou manquant en base)', subtotal }, { status: 400, headers: CORS });
    }

    /* Code promo — mêmes règles et même vocabulaire de refus que
       /api/promo/validate. Tout refus remonte au panier (PROMO_REFUSED +
       reason) : un code ignoré en silence faisait payer plein tarif un
       client à qui le panier venait d'afficher la remise. Le coupon Stripe
       n'est créé qu'au moment d'ouvrir la session. */
    let discountAmount = 0;
    let coupon: Stripe.CouponCreateParams | null = null;
    let promoCodeId: string | null = null;
    let isFreeShippingPromo = false;
    const codeSaisi = typeof promo_code === 'string' ? promo_code.toUpperCase().trim() : '';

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
        /* Montant fixe et non pourcentage Stripe : un pourcentage
           porterait aussi sur les articles déjà en promotion. */
        coupon = { amount_off: versMinor(verdict.discount, devise), currency: cur, duration: 'once' };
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

        const verdict = evaluatePromo(promo, { subtotal, alreadyUsedByCustomer });
        if (!verdict.ok) return refuser(verdict.reason, verdict.minOrder);
        if (promo.type === 'percent' && verdict.discount > 0) {
          coupon = { percent_off: Number(promo.value), duration: 'once' };
          discountAmount = verdict.discount;
        } else if (promo.type === 'fixed' && verdict.discount > 0) {
          coupon = { amount_off: versMinor(verdict.discount, devise), currency: cur, duration: 'once' };
          discountAmount = verdict.discount;
        } else if (promo.type === 'free_shipping') {
          isFreeShippingPromo = true;
        }
      }
      promoCodeId = promo.id;
    }

    // Barème + opération « livraison offerte » : le serveur fait autorité,
    // le front n'affiche qu'une estimation.
    /* Config de LA boutique du panier. Une erreur de lecture retombe sur
       le barème par défaut, comme l'ancienne lecture qui l'ignorait :
       pas de paiement bloqué pour ça. */
    const shipCfg = await configBoutique(b, '*').catch((e) => {
      console.error('[checkout] lecture white_label_config', e?.message || e);
      return null;
    });
    /* Swedish Cravings (fiche null) : barème de lib/shipping inchangé.
       Autre boutique : ses propres pays et montants, dans sa devise. */
    const livraison = livraisonBoutique(fiche, shipCfg, { pays: isDomicileFrais ? 'FR' : relay_point_pays, relais: isMondialRelay });
    // Boutique sans livraison configurée : jamais les barèmes de SC.
    if (fiche && !isPickup && livraison.configIncomplete) {
      return NextResponse.json({ error: ERREURS.livraisonIndispo[langue], code: 'SHIPPING_NOT_CONFIGURED' }, { status: 503, headers: CORS });
    }
    const isInternational = livraison.international;
    /* Un pays hors barème (ex. Suisse, encore proposée par l'ancien panier)
       partait au tarif France. On refuse plutôt que de vendre à perte. */
    if (isMondialRelay && !livraison.servi) {
      return NextResponse.json(
        { error: ERREURS.pays[langue], code: 'COUNTRY_NOT_SERVED' },
        { status: 400, headers: CORS },
      );
    }
    const shipRules = livraison.rules;

    const freeShipping = subtotal >= shipRules.threshold || isFreeShippingPromo;
    /* Produits frais : le supplément s'ajoute au port normal et reste dû
       même franco atteint ou code « livraison offerte » (décision du
       19/11/2026 : le Chrono 18 coûte ~12 € TTC le colis). */
    const portBase = isPickup ? 0 : (freeShipping ? 0 : shipRules.cost);
    const supplementFrais = isDomicileFrais ? SUPPLEMENT_FRAIS : 0;
    const shippingCost = Math.round((portBase + supplementFrais) * 100) / 100;
    const grandTotal = Math.max(0, subtotal - discountAmount) + shippingCost;
    // Minimum Stripe dans la devise de la boutique (0,50 € pour l'euro).
    const minimum = montantMinimum(devise);
    if (grandTotal < minimum) {
      const detail = enEuro
        ? `${grandTotal.toFixed(2)} € < 0.50 €`
        : `${formatMontant(grandTotal, devise, langue)} < ${formatMontant(minimum, devise, langue)}`;
      return NextResponse.json({ error: `Total minimum de commande non atteint (${detail})` }, { status: 400, headers: CORS });
    }

    // Créer la commande en statut pending AVANT Stripe
    const brouillon = {
      status:           'pending',
      customer_email:   customer_email || null,
      // Jeton du lien « reprendre mon panier » envoyé par la relance.
      ...(customer_email ? { recovery_token: (await import('@/lib/relance-panier')).jetonRelance() } : {}),
      ...(langClient ? { lang: langClient } : {}),
      customer_name:    customerName || null,
      // For pickup, Stripe won't collect address — store profile address now
      ...(isPickup && customerAddress ? { shipping_address: customerAddress } : {}),
      subtotal,
      shipping:         shippingCost,
      discount:         discountAmount > 0 ? Math.round(discountAmount * 100) / 100 : 0,
      total:            grandTotal,
      lines:            orderLines,
      delivery_mode:    isPickup ? 'pickup' : isMondialRelay ? 'mondial_relay' : isDomicileFrais ? 'domicile_frais' : 'delivery',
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
        relay_point_pays: relay_point_pays || (fiche ? livraison.pays : 'FR'),
      } : {}),
      ...(codeSaisi && (discountAmount > 0 || isFreeShippingPromo) ? { promo_code: codeSaisi } : {}),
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
    for (let essai = 0; essai < 3 && !draftOrder; essai++) {
      const { data, error } = await supabaseAdmin
        .from('orders')
        .insert({ ...brouillon, order_number: await numeroCommande(essai, fiche?.prefixe_commande || 'SD-') })
        .select('id, order_number')
        .single();
      if (!error && data) { draftOrder = data; break; }
      console.error('[checkout] brouillon non créé', JSON.stringify({ essai, code: error?.code, message: error?.message }));
      if (error?.code !== '23505') break; // autre chose qu'un numéro en double : inutile d'insister
    }
    if (!draftOrder) {
      return NextResponse.json({ error: ERREURS.commande[langue], code: 'ORDER_CREATE_FAILED' }, { status: 500, headers: CORS });
    }

    const orderId = draftOrder.id;

    /* Paniers en cours : le panier suivi en direct est rattaché à sa
       commande, l'écran /admin/paniers suit ensuite son statut. Jamais
       bloquant : le paiement passe même si ce suivi échoue. */
    if (typeof body.panier_sid === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(body.panier_sid)) {
      try {
        await supabaseAdmin.from('live_carts').update({ order_id: orderId, updated_at: new Date().toISOString() }).eq('sid', body.panier_sid);
      } catch { /* migration 069 absente */ }
    }

    const successUrl = `${baseUrl}/success.html?order_id=${orderId}`;
    const cancelUrl  = `${baseUrl}/panier.html`;
    console.log('[checkout] successUrl:', successUrl, 'orderId:', orderId);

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

    const stripeCouponId = coupon ? (await stripe.coupons.create(coupon)).id : null;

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
        // Autre boutique : les pays de SA livraison (son barème est unique).
        // Produits frais : Chrono 18, France seulement.
        shipping_address_collection: { allowed_countries: (isDomicileFrais ? PAYS_FRAIS : fiche ? livraison.paysDomicile : ['FR', 'MC']) as any },
      }),
      shipping_options: [
        isPickup
          ? {
              shipping_rate_data: {
                type: 'fixed_amount',
                fixed_amount: { amount: 0, currency: cur },
                display_name: LIBELLES.retrait[langue],
              },
            }
          : isMondialRelay
          ? {
              shipping_rate_data: {
                type: 'fixed_amount',
                fixed_amount: { amount: freeShipping ? 0 : versMinor(shipRules.cost, devise), currency: cur },
                display_name: freeShipping
                  ? LIBELLES.relaisGratuit[langue]
                  : isInternational
                  ? `${LIBELLES.relaisIntl[langue]} (${enEuro ? eur(shipRules.cost, langue) : formatMontant(shipRules.cost, devise, langue)})`
                  : LIBELLES.relais[langue],
              },
            }
          : isDomicileFrais
          ? {
              shipping_rate_data: {
                type: 'fixed_amount',
                fixed_amount: { amount: versMinor(shippingCost, devise), currency: cur },
                // Le détail (port + supplément) se lit chez Stripe, comme dans le panier.
                display_name: `${LIBELLES.frais[langue]} — ${freeShipping
                  ? LIBELLES.portOffert[langue]
                  : `${LIBELLES.port[langue]} ${eur(shipRules.cost, langue)}`} + ${LIBELLES.supplement[langue]} ${eur(SUPPLEMENT_FRAIS, langue)}`.slice(0, 100),
              },
            }
          : freeShipping
          ? {
              shipping_rate_data: {
                type: 'fixed_amount',
                fixed_amount: { amount: 0, currency: cur },
                display_name: LIBELLES.gratuite[langue],
              },
            }
          : {
              shipping_rate_data: {
                type: 'fixed_amount',
                // Même barème que le panier (lib/shipping) — plus de 4,90 € en dur.
                fixed_amount: { amount: versMinor(shipRules.cost, devise), currency: cur },
                display_name: LIBELLES.standard[langue],
              },
            },
      ],
      /* promo_code_id : l'usage du code est compté par le webhook, au
         paiement — plus ici, où chaque panier abandonné consommait un
         usage (max_uses, codes à usage unique). */
      /* boutique : seulement hors Swedish Cravings, pour garder la session
         Stripe de « sc » identique à l'octet près. */
      metadata: {
        order_id: orderId,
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
        adaptive_pricing: { enabled: false },
      } : {}),
      /* 3 h au lieu de 24 : l'expiration déclenche la 1re relance
         (webhook checkout.session.expired). Un client qui revient après
         repasse par le panier, qui recrée une session. */
      expires_at: Math.floor(Date.now() / 1000) + 3 * 3600,
      success_url: successUrl,
      cancel_url:  cancelUrl,
    });

    return NextResponse.json({ url: session.url }, { headers: CORS });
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
