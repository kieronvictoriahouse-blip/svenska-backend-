# Conversion Engine · PR04 · Tentatives

Le nouveau flux est protégé par `CONVERSION_CHECKOUT_ATTEMPTS=1` et exige un devis accepté. Un client fournit `checkout_attempt = { id, cartId, revision }`. `id` et `cartId` sont des UUID v4 aléatoires. La révision est le marqueur opaque de la vitrine. Si le couple n'est pas compatible avec le devis, le paiement ne s'ouvre pas.

La migration additive `20261206115625_conversion_checkout_attempts.sql` concentre les contraintes d'unicité sur le panier actif, la révision réglée, la session et son brouillon. Aucune adresse de contact n'est enregistrée dans la table de tentative. Les accès publics sont retirés. Une relance du même essai réutilise le brouillon et la session, ou les clés Stripe stables pour créer les objets dont la réponse a été perdue. On ne rend pas une URL tant que la session n'est pas rattachée. En cas d'ambiguïté, l'essai attend un rapprochement. Le webhook suit les états ouvert, différé, payé, refusé et expiré sans revenir en arrière après encaissement. Il associe strictement le mode signé à l'instance Stripe et peut fonctionner dans un environnement entièrement test. Les écritures refusées donnent un statut réessayable. Le rapprochement périodique maintient les tentatives des sessions payées correspondant à la commande et exclut leurs brouillons du balayage historique par ancienneté.

Le parcours avec tentative exige aussi `CONVERSION_ORDER_VIEW_SECRET`, une valeur aléatoire dédiée au serveur d’au moins 32 caractères. Le jeton de lecture est signé pour une commande et expire sept jours après la fin prévue de sa session. L'empreinte de requête est calculée sous clé avec un domaine distinct. La route refuse les jetons absents, invalides, expirés ou associés à une autre commande et ne renvoie pas la référence de la tentative. Seul un reçu signé et payé peut fournir les références et variantes payantes pour un nouveau devis de réachat. La migration doit précéder les routes utilisant le nouveau lien. Conserver le secret et les routes nécessaires pendant la durée des liens valides lors d'un rollback. Les anciennes commandes gardent leur accès historique.

Le règlement conserve le sous-total brut, la remise et le port tels que Stripe les fournit. La confirmation et la facture reçoivent les mêmes montants. Les tentatives suivies ne déclenchent pas de relance historique à l'expiration.

### Recette isolée

- `node tests/recette/run.cjs -- tests/pr03-checkout.test.cjs tests/pr01-backend.test.cjs tests/recette/schema.test.mjs`
- Le PostgreSQL éphémère applique le schéma historique et cette migration, vérifie le verrou logique du panier actif, la révision réglée et les droits des rôles.
- Les fixtures Stripe vérifient le même essai relancé, un autre essai concurrent pour un panier actif, et le comportement avant activation.
- Confirmer la réponse d'une vraie session sandbox, la reprise après paiement asynchrone et les reprises du consommateur de notifications avant activation.

### Retour arrière et parties restantes

Couper le signal qui permet aux clients d'envoyer le nouveau contrat et conserver la capacité de rapprocher les sessions déjà ouvertes. La table et les liens ne sont pas supprimés au rollback. Garder l'ancien parcours de confirmation protégé par PR01. Ce lot prépare l'état de tentative. La réservation du stock entre paniers distincts, la file durable qui rend chaque effet post-paiement rejouable et l'intégration de tous les événements de rapprochement restent des étapes séparées du plan.
