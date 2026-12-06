# Conversion Engine · PR03 backend

Le checkout recalcule chaque ligne et le port via `src/lib/conversion/devis.ts`, utilisé également par `/api/panier/devis`. Les centimes sont la référence, y compris au seuil exact. Les remises Stripe sont fixées en unités mineures. Le serveur fixe un seul tarif de livraison avec le supplément froid séparé avant envoi.

Pour les clients capables d'envoyer le devis accepté, comparer hors Stripe les montants, la devise, le pays et le mode. En cas d'écart, `409 QUOTE_CHANGED` apporte un nouveau total sans brouillon ni création d'une session. Un devis compatible est comparé aux champs retournés par Stripe avant de restituer l'URL. Une incohérence bloque le lien, enregistre un motif de non-relance et tente d'expirer la session. Le point d'entrée historique accepte encore les requêtes des scripts anciens.

Tests sans réseau dans `tests/pr03-checkout.test.cjs`. Ils simulent Stripe au niveau de son adaptateur, vérifient les charges passées à Checkout, le panier frais remisé, le franco au centime, un changement avant création et une expiration avant redirection sur divergence. Exécuter également les tests PR01 et PR02. La réponse Stripe réelle pour chaque mode, notamment quand Stripe demande l'adresse avant de fixer le port, doit être vérifiée en sandbox avant activation du flux de devis ferme.

Une mise en service se fait après la parité en recette et l'accord du propriétaire. La vitrine incompatible avec ce contrat peut revenir au parcours standard désactivé pour la fonction de devis ferme. Le moteur de calcul serveur reste la référence. Conserver les protections PR01 et reprendre les sessions déjà ouvertes dans le rapprochement.
