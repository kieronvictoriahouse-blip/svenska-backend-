# Conversion Engine · PR01 backend

Base de travail `45265bf`. Cette PR couvre la compatibilité serveur nécessaire au correctif de confirmation de la vitrine et les correctifs immédiats du plan.

| Chemin | Changement | Recette |
| --- | --- | --- |
| `src/app/api/checkout/route.ts` | Ajoute `order_id` à la réponse qui contient déjà `url`. La vitrine peut lier le retour à l'instantané du panier envoyé. Une adresse déclarée de test exige sa propre clé Stripe et n'utilise plus la clé live comme repli. | Le checkout de test sans clé n'initialise aucun client Stripe. Vérifier en test apparié avec la branche front que seule la révision associée à une commande confirmée est effacée. |
| `src/app/api/admin/paniers/route.ts` | Supprime l'effacement déclenché par la consultation du back-office. Conserve la fenêtre de lecture et les liens historiques avec les commandes. | L'exécution du GET avec un adaptateur en lecture seule retourne la commande liée. |
| `src/app/api/paniers/live/route.ts` | Le point d'entrée historique accuse réception des appels encore en cache sans enregistrer la navigation. Le panier fonctionnel reste dans la vitrine. | Le POST et son preflight répondent sans accès à la base. |
| `src/app/api/google-reviews/route.ts` | Réponse vide compatible si la source manque. Cache d'avis, requête partagée, délai borné et pause en cas de panne. | Vérifier les scénarios avec/sans configuration, panne et lectures concurrentes. |

Tests en fixtures et sans connexion distante. Lancer `node --test tests/pr01-backend.test.cjs` après installation des dépendances du backend. Le transport des données historiques vers le journal de Conversion Intelligence et une politique de purge séparée sont prévus dans les PR de rapprochement.

En cas d'incident, isoler le lot d'avis si nécessaire. Pour la confirmation, garder le comportement de sûreté qui conserve le panier tant que le retour n'est pas attesté. Conserver la lecture admin sans purge et ne pas réactiver le tracking historique depuis un rollback.
