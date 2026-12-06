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

Les 11 références d’achat sont différentes et correspondent au format des tickets d’achat. Une référence exacte a été retrouvée dans la liste des envois visible du back-office. Le bloc des factures fournisseurs relevées était vide. Le rapprochement des dix autres pièces et la ventilation par SKU n’ont pas été établis. La vérification de la liste d’achats a été interrompue lorsque le contrôle Chrome a perdu l’identification de l’URL. Les totaux d’Odoo ne sont pas imputés à des commandes clientes. [Factures fournisseurs Odoo](https://swedish-cravings.odoo.com/odoo/vendor-bills), [Miroir Odoo du back-office](https://admin.swedishcravings.fr/admin/odoo).

| Poste | Preuve à utiliser | Règle |
|---|---|---|
| Marchandises et cadeaux | Lignes d’achat HT, SKU ou variante, réception et coût unitaire daté | Le ticket et l’en-tête Odoo permettent de confirmer la pièce. Le coût figé au paiement reste estimé tant que la quantité et le coût HT de la ligne ne sont pas rapprochés. |
| Transport aller et retour | Ligne HT de facture transporteur et numéro de suivi ou référence commande | Attribuer une fois par expédition. Ventiler les frais multi-commandes avec une règle documentée. Le prix payé par le client et le devis transporteur ont des champs distincts. |
| Emballage | Facture HT et nomenclature de colis datée | Consommer le coût par unité matériel. Une borne de recette ne constitue pas un coût réalisé. |
| Frais Stripe et remboursements | Transaction de solde Stripe, facture ou avoir et règlement rapproché | L’écriture Odoo confirme le rapprochement. Elle ne s’ajoute pas aux frais Stripe déjà comptés. |
| Acquisition | Coût et attribution agrégés par canal, période et devise | Conserver la couverture et le niveau de preuve. Aucune inscription individuelle issue des outils d’audience. |

`odoo_factures_fournisseurs` ne contient ni lignes HT, ni TVA ventilée, ni SKU, ni référence de suivi. L’affectation des coûts à une commande exige une exportation Odoo limitée aux lignes utiles ou un accès lecture équivalent. Aucune proximité de date, de montant ou de nom de fournisseur ne suffit à justifier un coût réalisé.

Références attendues dans les instantanés `conversion_order_cost_snapshots` : source précise, statut `estimated` ou `realized`, montant en unités mineures de la devise de la cohorte. Les postes manquants demeurent inconnus. Les pièces réelles et leurs identifiants restent dans le périmètre opérationnel.
