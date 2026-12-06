# PR08 et PR10 — Offres contextuelles et quotas en recette

## API de consultation

`POST /api/panier/recommandations` accepte le même corps que `POST /api/panier/devis` et le même en-tête `X-Boutique`. Il renvoie `{ quote_id, offers }` avec `Cache-Control: no-store`. `quote_id` désigne le panier de départ. Le navigateur n’affiche une réponse que si la demande correspond encore au panier et si cet identifiant égale celui du devis affiché. Un changement de panier, mode, promotion, pays ou magasin invalide l’affichage. L’ajout repasse par les outils habituels du panier et le devis réel prévaut jusqu’au checkout.

- Le chargeur commun consulte le catalogue et les variantes actifs de la boutique, les promotions existantes et le stock par `verifierPanier`. La réponse publique du devis conserve son contrat. Le moteur recalcule chaque panier qui correspond à une association éditoriale. Les associations référencent des SKU du même catalogue et des quantités bornées.
- Le retrait conserve son devis ferme. Les offres relayées ou livrées restent indicatives et exigent une destination vérifiée et un colis compatible selon les règles de la recette dédiée. Une précommande, un cadeau non validé, une promotion exigeant un contrôle client, une incompatibilité fraîche, une rupture ou un changement implicite de mode retire l’option. Une panne masque l’emplacement. [Raccordement des offres expédiées](PR08-offres-transport.md)
- Une offre publique contient son identifiant, son motif, les lignes à ajouter/retirer, le total livré, son écart et les composantes de port. L’API exclut les coûts, les budgets, les seuils de contribution et les données de cohorte. La réponse vide n’entraîne aucune écriture ni ancien moteur de secours.

## Bornes économiques

Le catalogue recette est une configuration serveur versionnée avec boutique, devise, expiration, source et plancher. Sa borne de coût unitaire est explicite par SKU. Il prévoit des bornes fixes ou en points de base, par mode, pour taxe sur TTC, transport, emballage, préparation, paiement, cotisations, autres coûts variables et acquisition. Les coûts unitaires absents, les bornes expirées ou la devise différente retirent l’option. Un zéro n’est utilisé que s’il est renseigné dans la configuration pertinente ou que le flux exclut le poste, par exemple aucun cadeau ni retour dans le devis en cours.

Le calcul réemploie le moteur de contribution PR05 après la remise et le port canoniques. Les valeurs sont des estimations basses utilisées en mémoire. La contribution estimée du traitement doit rester positive et au-dessus du plancher approuvé. Le classement se fait selon la pertinence de l’association puis le coût livré client. Une alternative peut diminuer la contribution sur un achat spontané tant que son économie basse reste profitable. Le budget de concession du catalogue contextuel vaut zéro. Une concession monétaire passe par un processus distinct.

## Affectation et réservation

- `conversion_experiments` contient les règles de recette, les affectations et les réservations. Aucun pilote n’est inséré par la migration. Toute ligne commence inactive, avec un budget, un plafond unitaire et un quota à zéro. Un seul pilote actif par boutique. La version, la devise et la fenêtre de dates font partie du périmètre.
- Le serveur utilise un jeton aléatoire dédié et l’algorithme déterministe de PR10 pour produire le bras. La base conserve l’empreinte du jeton et l’affectation obtenue. La première affectation gagne, même si le serveur recalcule ultérieurement un autre bras. La RPC vérifie la part témoin de la version. Le témoin reçoit le parcours normal. Aucun identifiant opérationnel, d’audience ou de compte n’est stocké dans ces tables.
- Les RPC sont `SECURITY INVOKER` et ne sont exécutables que par `service_role`. Les tables sont sous RLS dans un schéma privé. Leur accès est indépendant de l’API du catalogue. Le verrou PostgreSQL par pilote sérialise entrée et sortie de quota. L’UUID de réservation est la clé idempotente et un panier n’a qu’une concession active ou consommée par pilote.
- Réservé et consommé comptent sans chevauchement vers le budget et le quota. Une validation conforme au plancher, à la devise, au montant et aux règles du panier se fait avant tout engagement. Un arrêt refuse une nouvelle réservation et toute reprise d’une réservation encore ouverte. Les engagements précédents restent disponibles pour rapprochement. La libération suppose un abandon confirmé ou l’expiration terminale dans un futur raccord, après vérification des paiements différés. Une consommation confirmée est irréversible dans ce ledger. [PostgreSQL, verrous de ligne](https://www.postgresql.org/docs/17/explicit-locking.html), [Supabase, sécurisation de la Data API](https://supabase.com/docs/guides/api/securing-your-api)

L’adaptateur `reservations-offres.ts` est privé. Il est vérifié avec une preuve synthétique, des identifiants fictifs et une clé HMAC de test. Pour une activation ultérieure, il faudra une politique commerciale approuvée avec consentement ou autre base applicable validée, des bornes validées, une mesure séparée et maturée par panier assigné, y compris les paniers sans achat, un contrôle par version, date et boutique au paiement et une règle documentée de reprise et d’arrêt. Les garde-fous du dossier Growth Machine réservent les prix, le port, les promotions, le panier et le paiement au Conversion Engine. Growth reçoit les résultats agrégés par bras et par version à mesurer, avec les couvertures de coûts. Une action commerciale engageante reste soumise à autorisation.

## Parcours HTTP du pilote

`POST /api/panier/recommandations/pilote` reçoit `{phase, choixRecette, devis, quote_id, cartId, jeton, preuve, reservation_id?}`. Le corps `devis` reste identique à la consultation. La première phase `affecter` exige `choixRecette: true`, un jeton dédié et une preuve courte fournie après le choix explicite dans une fixture. La preuve se compose de l’échéance en millisecondes et d’une signature base64url, séparées par un point. La signature HMAC-SHA256 couvre `JSON.stringify(['swedish-cravings:conversion:choix-recette:v1', boutique, version, cartId, jeton, expiration])`. La fenêtre maximale est de 30 minutes. Le secret reste côté serveur.

L’affectation renvoie le bras, la version et le `quote_id`. La seconde phase `reserver` exige une clé UUID stable et vérifie à nouveau le devis avant de réserver. Elle ne présente la concession fictive qu’après accord du ledger. Un code promo ou un cadeau déjà présent, une promesse de transport incomplète ou un devis modifié ferme l'éligibilité. Le montant hypothétique est recalculé par le chargeur commun sans écrire un code promotionnel. La vitrine de recette présente le total fictif séparément du devis de paiement.

`CONVERSION_PILOTE_OFFRES` précise la version du catalogue, la devise, `partTemoinPb`, `plancherContributionMinor`, `plafondPanierMinor`, `budgetPeriodeMinor` et `engagementMinor`. La base conserve le contrôle du quota, du budget et de l’affectation. Le test ouvre un serveur HTTP de bouclage, vérifie les échecs de preuve, puis confirme les affectations et réservations dans le PostgreSQL embarqué.


## Raccord checkout de recette

`verifierReservationCheckoutRecette` exige les deux drapeaux recette, une base sur boucle locale et Stripe test. Il reçoit la boutique, la devise, la version, la réservation, le `quoteId` de départ recalculé côté serveur, le `cartId` de la tentative et son identifiant. Le serveur lit d’abord les centimes réservés, vérifie les montants du devis sous remise, puis lie la tentative enregistrée avant création de la session Stripe. Un nouveau contrôle sur la même tentative est idempotent. Une autre tentative, un autre panier ou un autre devis sont refusés.

La consommation exige le rapprochement de la tentative payée et de la commande de test correspondante. Le registre conserve seulement les HMAC de liaison en plus de l’empreinte du jeton d’expérience. Une expiration ou un refus de paiement confirmé peut libérer le quota encore réservé. Une capture réglée ou un paiement différé conserve son engagement. Après confirmation explicite en vitrine, le checkout de recette demande le montant réservé et crée le coupon dans le compte Stripe test ou le prestataire simulé. La consultation des offres ne crée aucun coupon.

La synthèse admin en recette rattache les bras aux paniers au moyen d’une empreinte dédiée versionnée. Elle restitue les cohortes agrégées en intention de traiter avec les paniers sans achat, la couverture des coûts et la contribution incrémentale lorsque les deux bras disposent de coûts réalisés. Aucun identifiant de panier, d’audience ou de motivation individuelle ne traverse l’API de synthèse.


## Reproduire et arrêter

Exécuter les suites depuis le backend de recette.

```sh
node tests/recette/run.cjs tests/offres-recette.test.cjs tests/recette/offres-pilote.test.mjs tests/devis.test.cjs tests/recommandations.test.cjs tests/simulation-pilote.test.cjs
```

Le test route passe par le chargeur et la tarification réels avec Supabase simulé. Le test PGlite rejoue la migration, vérifie les permissions par rôle et soumet plusieurs réservations pour les dernières places. PGlite exécute ces appels sur un seul moteur embarqué. Vérifier également le verrou depuis deux connexions PostgreSQL dans la recette intégrée avant toute activation à quotas finis.

Pour ouvrir la consultation en recette locale, régler explicitement `CONVERSION_OFFRES_RECETTE=1` avec Supabase HTTP sur `127.0.0.1` ou `::1`. Fournir `CONVERSION_CATALOGUE_OFFRES` en reprenant la structure de `tests/offres-recette.test.cjs` avec des SKU fictifs. L’adaptateur d’affectation exige également `CONVERSION_AFFECTATION_CLE`, clé dédiée de 32 octets en base64url. Le garde de recette hébergée autorise le retrait après vérification du projet Vercel, de la référence Supabase dédiée et des identifiants Stripe test. Les offres expédiées attendent une intégration transport hébergée isolée. Un environnement Vercel de production reste bloqué.

Pour retirer les propositions, désactiver la configuration recette et le pilote. Conserver les affectations et les engagements pour réconciliation, traiter les libérations depuis les résultats vérifiés et purger selon les durées approuvées. Le devis, le panier normal et les commandes gardent leur fonctionnement.
