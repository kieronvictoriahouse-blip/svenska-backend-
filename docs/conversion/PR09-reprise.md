# PR09 — Noyau de reprise demandée

`src/lib/conversion/reprise-panier.ts` prépare un panier pour une nouvelle cotation et génère un jeton de reprise opaque de 256 bits. L’appelant fournit la durée de validité explicite. Le module applique une borne de 30 jours et refuse le jeton dès la date d’expiration ou la révocation. L’émission, l’expiration et l’empreinte SHA‑256 liée à cette famille de jetons constituent les seuls champs issus de la génération à conserver. Le jeton brut sert à construire le lien demandé. Il doit rester absent des journaux, de l’audience et des données de personnalisation.

Le format de sauvegarde repose sur la validation de la demande de devis existante. Il retient les identifiants des articles payants, quantités, variantes, mode et pays. Les cadeaux, codes de promotion et preuves de devis doivent être réévalués au retour. Une adresse, un point relais, un prix imposé et les champs étrangers au contrat sont refusés. Le panier restauré doit repasser par le devis canonique. Le serveur vérifie alors le stock, les variantes et conditions de vente, puis la disponibilité de la livraison pour ce panier.

## Reprise demandée

`POST /api/panier/reprise` accepte trois actions pour la boutique de la vitrine.

| Action | Entrée | Résultat |
| --- | --- | --- |
| `create` | `requested:true`, `cartId` UUID v4, lignes du panier, mode et pays | HTTP 201 renvoie `token` et `expiresAt`. La vitrine construit le lien dans le fragment de l’URL, par exemple `#reprise=<jeton>`, et le propose à copier après le clic explicite. Le lien expire après sept jours. Une nouvelle sauvegarde remplace le lien précédent du même panier. |
| `open` | `token` | HTTP 200 renvoie le `cartId` et le panier assaini. La vitrine retire le fragment de l’URL après lecture, rétablit le panier et recote au prix et au stock du jour. Une tentative de paiement conserve ses propres preuves et contrôles. Un lien hors périmètre, révoqué, expiré ou associé à un panier déjà payé renvoie le même résultat neutre HTTP 404. |
| `revoke` | `token` | HTTP 204 après suppression de la sauvegarde, y compris si le lien a déjà été supprimé. |

La migration `20261206124012_conversion_cart_recoveries.sql` conserve une demande par panier, boutique et partition d’exécution. Le serveur fixe l’heure de demande et le stockage ne reçoit que l’empreinte du jeton. L’ouverture et la création vérifient les tentatives et commandes payées dans la même partition. Une route active nécessite `CONVERSION_CART_RECOVERY_MODE=test` ou `live`. En recette, `CONVERSION_RECIPE_MODE=1` interdit le mode live, l’origine est vérifiée par `CONVERSION_CART_ALLOWED_ORIGIN` et aucun service externe n’est utilisé. La réponse reste privée et sans cache.

`purgerReprisesExpirees(isTest)` est destinée à la tâche opérationnelle existante. Elle utilise l’heure SQL et retourne le nombre de sauvegardes expirées supprimées dans la partition demandée. La révocation supprime immédiatement la sauvegarde. Aucun horaire ni service supplémentaire n’est requis.

Le lien direct ne requiert aucune coordonnée. Sa demande ne vaut pas consentement commercial.

Dans la recette locale, l’action `email` de la même route exige `requested:true` et le `token` d’un lien existant. Elle est réservée à une vitrine et à un collecteur HTTP en bouclage, avec `CONVERSION_RECIPE_MODE=1`, `CONVERSION_CART_RECOVERY_MODE=test` et `CONVERSION_RECIPE_EMAIL_URL` configurée. Le destinataire synthétique est `reprise@example.invalid`. Aucun champ d’adresse n’est accepté. Le message est capturé par le collecteur local. La preuve explicite, la réservation et la confirmation de collecte sont liées à l’empreinte du jeton et disparaissent avec la sauvegarde. La réservation évite les appels concurrents et une même clé d’idempotence lie les reprises à la collecte locale. HTTP 204 confirme que le message fictif a été collecté, HTTP 202 indique une réservation en cours et HTTP 404 fait revenir au lien direct quand la collecte est indisponible sur ce périmètre.

Hors de cette recette, le parcours utilise le lien direct. Une future option d’envoi demandé vers un destinataire réel devra vérifier la demande du destinataire et conserver une preuve de service distincte. Un envoi commercial requiert la réservation de contact commune C12 avant toute sollicitation. La seule saisie d’une adresse ne déclenche aucun de ces traitements.

## Vérification et rollback

`node tests/recette/run.cjs tests/reprise-panier.test.cjs tests/reprise-route.test.cjs tests/recette/reprise-stockage.test.mjs tests/devis.test.cjs` vérifie la génération et le cloisonnement des jetons, l’expiration exacte et la révocation, la validation commune avec le devis et l’absence de contacts, montants ou droits promotionnels dans les entrées restaurées. La migration est testée sous PostgreSQL embarqué avec un panier synthétique et une commande payée. La recette vérifie aussi la séparation des partitions et la purge idempotente.

`CONVERSION_CART_RECOVERY_READ_ONLY=1` suspend les nouvelles sauvegardes et maintient l’ouverture et la révocation des liens déjà remis. Retirer `CONVERSION_CART_RECOVERY_MODE` arrête aussi les ouvertures. La tâche de purge reste utilisable pendant cette transition. La suppression des relations suit la durée de conservation validée.
