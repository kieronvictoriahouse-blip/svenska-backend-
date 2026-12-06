# PR05 — Synthèse Conversion Intelligence en lecture seule

## Accès et périmètre

`GET /api/admin/conversion-intelligence?boutique=sc&from=2026-11-06&to=2026-12-06` est une route réservée à l’admin via `requireAuth`. Les deux dates ensemble sont facultatives. La fenêtre par défaut couvre les 30 journées complètes précédentes en Europe/Paris. La borne finale est exclue, le maximum est de 90 jours et la cohorte repose sur `orders.created_at`, pas sur la date de capture ni de remboursement. Les changements d’heure sont pris en compte pour construire les bornes UTC. La réponse indique les deux conventions.

La lecture filtre une seule boutique, exclut les commandes test et celles marquées hors statistiques. Les pages sont ordonnées par date de création puis identifiant. Au-delà de 10 000 résultats, une réponse 422 demande de réduire la fenêtre au lieu de publier un total tronqué. La route ne lie aucun panier à une commande, ne lance aucun appel à Stripe ou Odoo et n’écrit pas en base.

## Ce qui est mesuré

| Sortie | Source et interprétation |
| --- | --- |
| `web`, `market`, `unknown` | `web` indique un enregistrement Snipcart historique attribuable au serveur. `market` utilise le marqueur exact de caisse prévu dans `/api/caisse`. Un conflit entre ces deux signaux ou l’absence de preuve reste dans `unknown`. La réponse indique la méthode de classification. Une simple session Stripe ne révèle pas le canal. |
| Commandes marquées payées ou remboursées | Le compteur payé couvre les commandes payées, confirmées, en préparation, expédiées partiellement ou complètement, livrées ou remboursées. Le compteur remboursé est le sous-ensemble au statut `refunded`. Un remboursement partiel peut laisser un autre statut et reste visible dans la mesure des montants enregistrés. |
| Total actuel des commandes TTC | `orders.total` pour les commandes marquées payées, séparé par devise et ramené en unités mineures. Des remboursements partiels réécrivent ce champ. Il s’agit du montant courant enregistré, et non de la capture initiale ou d’un chiffre d’affaires net homogène. |
| Remboursements TTC enregistrés | `orders.refunded_amount` dans les unités mineures de la devise d’origine. Un zéro sans détail pour un statut déjà remboursé est traité comme inconnu car d’anciens webhooks n’écrivaient que le statut. Pour les autres statuts, le zéro renseigné signifie « aucun montant enregistré ». La route n’en déduit ni date de remboursement, ni règlement bancaire, ni marge. |
| Captures TTC documentées et frais initiaux EUR | La contrepartie du règlement `montant_regle_devise` dans sa devise d’origine et `stripe_fee_eur` en EUR ne sont comptées que si `fx_source='stripe'` et la référence `stripe_balance_tx` attestent la provenance. Les frais initiaux ne reconstituent pas les frais nets d’un remboursement. Les champs absents, fréquents dans les commandes EUR historiques, ne sont ni estimés ni assimilés à zéro. |
| Conversion panier et contribution | États explicites `unavailable`. Les lignes historiques ne recomposent pas de cohorte acheteur fiable, et les ordres historiques ne réunissent pas forcément tous les coûts et mouvements nécessaires à `calculerContribution`. Le moteur de contribution préserve la même distinction entre réel, estimé et manquant. |

Chaque somme partielle indique `renseigne` et `manquant`. Sans montant justifié, la somme est `null`, tandis qu’un montant documenté de zéro reste zéro. La somme couvre seulement les lignes renseignées et n’est pas publiée comme un total complet. Les commandes marquées payées sans devise valide sont comptées séparément sans montant amalgamé. Les canaux sont toujours retournés même si leurs compteurs sont vides.

Aucun identifiant de commande, token, référence Stripe, note, adresse ou donnée client n’est renvoyé. Les lignes brutes restent côté serveur. Les migrations suivantes pourront rattacher les nouveaux checkouts à partir d’une preuve d’origine explicite. La synthèse initiale ne récupère pas d’historique de paniers et ne réinterprète pas les commandes passées à partir de signaux faibles non documentés.

## Vérification et rollback

`node tests/recette/run.cjs tests/synthese-commandes.test.cjs` couvre les changements d’heure parisiens, les périodes rejetées, l’authentification, les filtres par boutique et cohorte, la pagination, la provenance des canaux et des montants, les états inconnus, l’absence de données personnelles dans la réponse et les pannes de lecture. Les tests emploient des fixtures, avec trafic réseau extérieur bloqué par le harnais de recette. Aucun écran existant n’est modifié. Retirer la route ou la masquer à ses futurs consommateurs suffit à annuler cette tranche, sans restauration de données.
