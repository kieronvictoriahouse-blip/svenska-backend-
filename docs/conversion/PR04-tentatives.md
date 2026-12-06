# Conversion Engine · PR04 · Tentatives

Le nouveau flux est protégé par `CONVERSION_CHECKOUT_ATTEMPTS=1` et exige un devis accepté. Un client fournit `checkout_attempt = { id, cartId, revision }`. `id` et `cartId` sont des UUID v4 aléatoires. La révision est le marqueur opaque de la vitrine. Si le couple n'est pas compatible avec le devis, le paiement ne s'ouvre pas.

La migration additive `20261206115625_conversion_checkout_attempts.sql` concentre les contraintes d'unicité sur le panier actif, la révision réglée, la session et son brouillon. Aucune adresse de contact n'est enregistrée dans la table de tentative. Les accès publics sont retirés. Une relance du même essai réutilise le brouillon et la session, ou les clés Stripe stables pour créer les objets dont la réponse a été perdue. On ne rend pas une URL tant que la session n'est pas rattachée. En cas d'ambiguïté, l'essai attend un rapprochement. Le webhook suit les états ouvert, différé, payé, refusé et expiré sans revenir en arrière après encaissement. Les écritures refusées donnent un statut réessayable. Le cron historique indique une erreur partielle au lieu de déclarer l'ensemble réussi.

### Recette isolée

- `node tests/recette/run.cjs -- tests/pr03-checkout.test.cjs tests/pr01-backend.test.cjs tests/recette/schema.test.mjs`
- Le PostgreSQL éphémère applique le schéma historique et cette migration, vérifie le verrou logique du panier actif, la révision réglée et les droits des rôles.
- Les fixtures Stripe vérifient le même essai relancé, un autre essai concurrent pour un panier actif, et le comportement avant activation.
- Confirmer la réponse d'une vraie session sandbox, la reprise après paiement asynchrone et les reprises du consommateur de notifications avant activation.

### Retour arrière et parties restantes

Couper le signal qui permet aux clients d'envoyer le nouveau contrat et conserver la capacité de rapprocher les sessions déjà ouvertes. La table et les liens ne sont pas supprimés au rollback. Garder l'ancien parcours de confirmation protégé par PR01. Ce lot prépare l'état de tentative. La réservation du stock entre paniers distincts, la file durable qui rend chaque effet post-paiement rejouable et l'intégration de tous les événements de rapprochement restent des étapes séparées du plan.
