# Rapprochement Odoo et contribution

Le miroir Odoo du back-office contient des en-têtes de pièces. Une facture d’achat validée et un ticket local sont rapprochables via l’identifiant Odoo de la pièce et le lien du connecteur vers le ticket. Un brouillon, une pièce sans lien ou un même identifiant relié à plusieurs tickets nécessitent une revue. La requête jointe restitue uniquement les volumes par type et devise dans une transaction en lecture seule.

## Constat en lecture seule du 6 décembre 2026

La vue fournisseur Odoo, avec les filtres « Factures fournisseurs » et « Ticket », affichait 11 pièces en euros. Les montants HT et TTC affichés étaient identiques pour les pièces de cette vue. Les signes ci-dessous reprennent l’affichage comptable d’Odoo.

| État affiché | Pièces | Total HT affiché | Total TTC affiché |
|---|---:|---:|---:|
| Comptabilisé | 6 | −236,59 € | −236,59 € |
| Partiellement réglé | 3 | −607,29 € | −607,29 € |
| Payé | 2 | −167,10 € | −167,10 € |
| Total de la vue | 11 | −1 010,98 € | −1 010,98 € |

Les 11 références d’achat visibles dans Odoo sont distinctes. La requête en lecture seule du journal local retrouve 11 identifiants Odoo, 11 correspondances exactes entre envoi, ticket validé et commande d’achat, et la même enveloppe de 1 010,98 € en valeur absolue. Dix pièces sont comptabilisées dans le miroir et une est encore indiquée en brouillon. La table de retour des factures fournisseurs est vide.

Les dix tickets comptabilisés dans le miroir contiennent 96 lignes. Toutes sont liées à un SKU du catalogue et portent un coût unitaire EUR positif. Le coût de stock rendu n’est pas renseigné sur ces lignes. Ces coûts permettent de rapprocher les marchandises achetées. Leur consommation par commande et les postes transport aval, préparation et emballage restent à justifier avant l’imputation à la contribution par panier. [Factures fournisseurs Odoo](https://swedish-cravings.odoo.com/odoo/vendor-bills), [Miroir Odoo du back-office](https://admin.swedishcravings.fr/admin/odoo).

## Lien entre réceptions et commandes clientes

La lecture agrégée du 6 décembre a retrouvé 11 pièces liées sans ambiguïté aux tickets validés et bons d’achat pour **1 010,98 €**. Le rapprochement de stock porte sur les 10 pièces comptabilisées pour **958,58 €**, datées du 2 septembre au 10 novembre 2026. La onzième reste en brouillon dans le miroir. La réception est retrouvée par l’identifiant du ticket et du bon d’achat, puis l’entrée par la référence exacte du bon ou de la réception et l’identifiant du produit. Les 96 groupes achat–produit et leurs **529 unités** concordent entre quantités achetées, réceptionnées et entrées dans le journal. Ils concernent 92 SKU distincts. [Requête de rapprochement](rapprochement-odoo-clients.sql)

Le périmètre client retient Swedish Cravings depuis le 2 septembre, hors commandes de test et hors statistiques, avec un statut de vente ou un remboursement renseigné. Sur 146 commandes, **116** ont une sortie d’expédition reliée par `stock_movements.order_id` pour un SKU concerné, après une entrée d’achat rapprochée. Les 355 mouvements représentent **467 unités sur 76 SKU**. Chaque commande tracée a une facture locale scellée, reliée à une pièce Odoo comptabilisée du même montant TTC en valeur absolue. Un même SKU peut être alimenté par plusieurs achats sur la période. [Requête de rapprochement](rapprochement-odoo-clients.sql)

Pour **206 sorties et 275 unités sur 96 commandes**, le journal permet d’isoler une seule entrée rapprochée à partir d’un stock nul, avec une chaîne continue de quantités et sans entrée intermédiaire. Les quantités sorties multipliées par le coût unitaire EUR enregistré sur ces lignes d’achat donnent **517,65 € de base d’achat documentée sur ce sous-ensemble**. Le total est calculé à la fin, sans arrondir chaque unité. Il ne couvre ni les autres sorties, ni le coût rendu en stock. Aucune des 96 lignes ne documente ce coût rendu et aucun coût logistique n’est rattaché à ces réceptions. [Requête de rapprochement](rapprochement-odoo-clients.sql)

La réception standard recalcule un PMP à partir du stock et du coût courant, tandis que le chemin ticket enregistre le dernier coût d’entrée sur la fiche produit. Le journal conserve les quantités avant et après mouvement et l’identifiant de commande à la sortie. Il ne porte ni coût unitaire daté ni identifiant de lot physique. Sur les sorties tracées, 32 mouvements mentionnent explicitement des composants de box. Ils attestent le produit sorti et sa quantité. L’imputation complète à une box vendue demande sa composition datée et le coût de ses composants et de son emballage. [Calcul du PMP à la réception](../../src/lib/reception-utils.ts), [Écriture du coût du ticket](../../src/app/api/tickets/route.ts), [Sortie des composants](../../src/lib/expedition.ts)

## Transport, remboursement et couverture

| Poste | Preuve observée | Couverture restante |
|---|---|---|
| Transport aval | Sur 35 commandes tracées hors retrait, 25 portent un coût positif, une expédition UGO et un suivi. Le champ opérationnel cumule **124,31 €**, sur la base de prix TTC pour l’alimentation UGO. Les 81 retraits sont comptés séparément. Le port facturé aux clients s’élève à **58,08 €** sur le périmètre EUR tracé. | Dix commandes hors retrait ont un coût absent ou nul. Le champ peut aussi être saisi à la main. Le rapprochement du coût HT applicable, des expéditions multiples et des retours demande les lignes de facturation transporteur et leur référence de suivi. |
| Remboursement | Une commande tracée porte un remboursement. Le détail avec référence Stripe unique, le cumul de commande, l’avoir Odoo comptabilisé et la contre-passation locale concordent. | Aucun mouvement de balance Stripe ou rapprochement bancaire ne confirme le décaissement dans ce périmètre. Aucun retour de stock n’est journalisé pour cette commande. La preuve comptable reste distincte de la preuve de règlement. |
| Frais Stripe et emballage | Aucune commande tracée ne porte à la fois un montant de frais Stripe et la preuve de balance Stripe attendue. Aucun coût d’emballage positif n’est renseigné. | Les frais Stripe réels et l’emballage gardent un état inconnu. |

[Requête de rapprochement](rapprochement-odoo-clients.sql), [Source du coût UGO](../../src/lib/logspher.ts)

La production ne contient pas les tables `conversion_order_cost_snapshots` ou `conversion_checkout_attempts`. La base d’achat isolée, les coûts de transport saisis et les écritures rapprochées constituent des preuves partielles avec des périmètres différents. Leur somme ne forme pas une contribution réalisée par panier créé. Le calcul complet exige une preuve datée pour les coûts des articles et composants à la sortie de stock, le transport et l’emballage, les règlements et remboursements effectifs, et la jointure vers les paniers.

Vérification reproductible depuis le backend, sur la référence du projet de production vérifiée par l’opérateur.

```sh
supabase db query --remote=<projet-production-verifie> --read-only --output json --file docs/conversion/rapprochement-odoo-clients.sql
```

Par défaut, cette lecture produit uniquement des agrégats. Dans une copie utilisée au sein du périmètre opérationnel autorisé, passer `detail_prive` à `true` produit le rapprochement analytique par identifiant de commande, uniquement pour les sorties justifiables. Chaque ligne restitue les quantités couvertes et la base d’achat EUR avant arrondi final. Le coût rendu réalisé reste absent. Cette projection en lecture seule ne remplit aucun champ de commande et ne crée aucune écriture comptable.

## Sources des postes contributifs

| Poste | Preuve à utiliser | Règle |
|---|---|---|
| Marchandises et cadeaux | Lignes d’achat HT, SKU ou variante, réception et coût unitaire daté | Le ticket et l’en-tête Odoo permettent de confirmer la pièce. Le coût figé au paiement reste estimé tant que la quantité et le coût HT de la ligne ne sont pas rapprochés. |
| Transport aller et retour | Ligne HT de facture transporteur et numéro de suivi ou référence commande | Attribuer une fois par expédition. Ventiler les frais multi-commandes avec une règle documentée. Le prix payé par le client et le devis transporteur ont des champs distincts. |
| Emballage | Facture HT et nomenclature de colis datée | Consommer le coût par unité matériel. Une borne de recette ne constitue pas un coût réalisé. |
| Frais Stripe et remboursements | Transaction de solde Stripe, facture ou avoir et règlement rapproché | L’écriture Odoo confirme le rapprochement. Elle ne s’ajoute pas aux frais Stripe déjà comptés. |
| Acquisition | Coût et attribution agrégés par canal, période et devise | Conserver la couverture et le niveau de preuve. Aucune inscription individuelle issue des outils d’audience. |

`odoo_factures_fournisseurs` ne contient ni lignes HT, ni TVA ventilée, ni SKU, ni référence de suivi. L’affectation des coûts à une commande exige une exportation Odoo limitée aux lignes utiles ou un accès lecture équivalent. Aucune proximité de date, de montant ou de nom de fournisseur ne suffit à justifier un coût réalisé.

Dans le modèle Conversion de recette, chaque poste des instantanés `conversion_order_cost_snapshots` conserve sa source précise, son statut `estimated` ou `realized` et son montant en unités mineures de la devise de la cohorte. Les postes manquants demeurent inconnus. Les pièces réelles et leurs identifiants restent dans le périmètre opérationnel.
