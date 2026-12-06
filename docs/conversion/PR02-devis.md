# PR02 — Calcul du devis côté serveur

## Points de contrôle pour le contre-audit

- `src/lib/conversion/devis.ts` valorise chaque unité du catalogue et additionne les unités mineures. Le seuil compare le sous-total marchandises après remise article ou catégorie et avant la remise panier. Il réutilise `product-price.ts`, `devise.ts` et le barème de `shipping.ts`.
- Une commande en retrait ne paie aucun port. Le relais utilise le pays du point. Chronopost frais reste limité au panier frais livré en France par Swedish Cravings. Le supplément froid reste dû au franco et pour un code port offert. Le domicile historique est calculable sur demande explicite dans ses pays autorisés.
- `src/app/api/panier/devis/route.ts` lit catalogue, stock, configuration et code applicable dans la boutique. La source du prix est la ligne produit et sa variante active, sans prix fourni par l’appelant. Une ancienne référence `sort_order` numérique reste lisible. Le prix de base du produit est repris en l’absence de variante choisie. Une sélection devenue introuvable est signalée.
- La route peut accepter des demandes de cadeaux à zéro euro. Elles n’entrent ni dans le seuil ni dans le sous-total. Leur attribution, les quotas, le stock réservable et la vérification d’adresse ou de point relais relèvent du paiement. Les codes personnels ou à usage par client sont chiffrés sans leur remise dans le devis public et accompagnés d’un indicateur de validation nécessaire. Ne pas traiter les montants estimatifs comme une remise confirmée. L’autorisation et la politique de confidentialité du panier ne changent pas.
- La date de calcul est injectée. Les remises et barèmes suivent le jour de Paris. La vérification de disponibilité conserve la règle de précommande existante, pour éviter de modifier la date de clôture des précommandes pendant l’ajout de la cotation.

## Contrat public

Requête `POST /api/panier/devis`, JSON, par exemple

```json
{
  "items": [
    { "id": "12345678-1234-1234-1234-123456789012", "quantity": 1, "variant": "Grand format" }
  ],
  "country": "FR",
  "delivery_mode": "mondial_relay",
  "revision": 3
}
```

Le code est facultatif dans `promo_code`. La boutique suit le choix `?boutique=` ou l’en-tête `X-Boutique`, comme le catalogue. Le corps est limité à 20 000 octets et 100 lignes. Les quantités payantes restent dans la plage 1–999.

- `lines` contient les lignes payantes, dont `unitMinor` et `totalMinor`. Un montant 1 900 en EUR vaut 19,00 €. La remise panier `discountMinor` n’est pas comprise dans le prix unitaire des lignes.
- `options` liste les modes cotés. Chaque mode porte son pays, son port standard, le supplément froid, le franco et le total. Les options non cotables sont dans `unavailable`. Le montant de port et le total de tête concernent `selected` et sont nuls au sens JSON si aucun mode n’est sélectionné. `selection_error` dit pourquoi une sélection explicite n’a pas donné de devis.
- `status: "estimate"` et `requires` exposent les données à compléter. Le relais reste indicatif tant que le serveur de paiement ne valide pas le point, et la livraison à domicile attend l’adresse. `status: "firm"` signifie ici que les paramètres de prix connus suffisent, sans constituer une réservation de stock ni un droit au paiement.
- `quote_id` compare le contenu chiffré, `revision` permet au navigateur d’écarter une réponse devenue périmée et `expiresAt` indique l’échéance de rafraîchissement. Ces champs ne remplacent pas la reconstruction du devis côté checkout. Comparer les lignes, la devise et les montants sur un devis recalculé avant Stripe, et vérifier les conclusions de livraison/promo à partir des sources fiables du paiement.
- La réponse est sans cache et ne publie ni coûts d’achat, ni contact, ni état des quotas, ni jeton de relance. La route ne crée aucune commande, session Stripe ou réservation. Les défaillances de lecture sont distinguées des ruptures et des codes promotionnels refusés.

## Vérification et mise en service

`node --test tests/devis.test.cjs` couvre le franco au centime, la France et l’étranger, les variantes, les remises, les devises, les pays et modes incompatibles, les cadeaux, les codes personnels et le contrat HTTP. Les requêtes d’intégration remplacent le catalogue et la disponibilité par des fixtures locales. Les montants ne sont pas vérifiés avec une session Stripe réelle dans ce lot.

La PR02 expose un contrat de consultation. Le raccord de la vitrine et du checkout est une étape distincte. En cas d’indisponibilité, garder un état de livraison à confirmer. Les clients anciens qui n’appellent pas la route restent sur leur parcours.
