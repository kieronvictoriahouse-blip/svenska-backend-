# PR04 · Réservation de stock et traitements après paiement

## Parcours

La tentative bloque les composants physiques suivis en stock avant la création du brouillon et de la session Stripe. PostgreSQL verrouille les produits dans l’ordre des UUID, puis déduit les engagements payés, les reliquats et les autres réservations. Une réservation ancienne sans session publiée peut être expirée. Une session publiée exige une confirmation de Stripe avant libération, même si sa durée théorique est dépassée. Les achats test forment une partition séparée. Le stock physique continue de changer lors de l’expédition, comme auparavant.

Une transition atomique valide la session liée, ferme la tentative, pose la commande payée, libère sa réservation transitoire et inscrit le travail post-paiement. La même référence de panier payée ne peut plus redémarrer, y compris si un ancien lien de reprise a été ouvert entre-temps. La vitrine conserve une révision locale plus récente et propose explicitement un nouveau panier si nécessaire.

Le worker et le cron existant reprennent les traitements par commande avec un bail borné. Les jalons couvrent le règlement Stripe réel, la facture, la comptabilité, la fidélité, la confirmation client, la notification interne, l’envoi de facture et l’étiquette quand son automatisme existant est autorisé. Le comptage promo se fait dans la transition atomique. Un effet local en échec est replanifié avec un délai croissant. Si SMTP ou le transporteur peut avoir accepté un effet sans en avoir confirmé le résultat, le worker conserve l’état à rapprocher au lieu de renvoyer en double. La route admin `/api/admin/conversion-payment-jobs` permet de constater une exécution ou de remettre un effet en file après vérification auprès du prestataire.

## Mise en recette et repli

Appliquer la migration puis configurer `CONVERSION_RECIPE_MODE=1`, une clé Stripe exclusivement test, `CONVERSION_CHECKOUT_ATTEMPTS=1`, `CONVERSION_PAYMENT_WORKER=1`, une clé de reçu propre à la recette et les origines de recette. `CONVERSION_CHECKOUT_REQUIRE_ATTEMPT=1` exige le contrat idempotent après passage de toutes les pages. Pour les courriels, le collecteur local `CONVERSION_RECIPE_EMAIL_URL` reçoit des fixtures par HTTP sur le bouclage, sans SMTP, avec une clé d’idempotence. Le cron de recette ignore Odoo et les chemins d’automatisation live.

Arrêter les nouvelles tentatives avant de désactiver le traitement. Maintenir les consommateurs, les clés de lecture et les tables jusqu’à la fermeture des sessions ouvertes. Aucune suppression de ledger au rollback. Le compte Stripe test et les canaux transport, facturation et e-mail de la future recette hébergée nécessitent des accès séparés.

Les tests rejouent les migrations, vérifient la concurrence de réservation, refusent une session étrangère, publient le travail une seule fois et recouvrent le bail expiré. Ils vérifient aussi le rejeu de jalons et le traitement prudent d’une réponse externe perdue. [Verrous PostgreSQL](https://www.postgresql.org/docs/17/sql-select.html#SQL-FOR-UPDATE-SHARE) · [Idempotence Stripe](https://docs.stripe.com/api/idempotent_requests)
