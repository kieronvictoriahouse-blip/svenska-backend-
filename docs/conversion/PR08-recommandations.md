# PR08 — Socle déterministe de recommandation

Le module `src/lib/conversion/recommandations.ts` classe des options déjà recalculées et vérifiées. Il ne consulte ni catalogue distant, ni Stripe, ni base. Il ne réserve pas de quota, n’affecte pas de groupe et ne publie aucune offre.

## Contrat d’intégration

| Entrée | Origine et responsabilité |
| --- | --- |
| Prix livré avant/après | Fournir deux devis fermes issus de PR02–03, avec port de base, supplément froid et total. Recalculer le panier complet, cadeaux et promotions compris, pour chaque option. Ne pas dériver l’économie du seuil de franco seul ni superposer un prix catalogue au devis. |
| Mode, destination et date | La devise, le pays, le mode, la présence de frais et l’échéance d’expédition restent identiques. Une option conduisant à un nouveau mode ou froid nécessite la décision explicite et un nouveau devis de référence. Une échéance nulle est réservée à l’absence de contrainte de date spécifique. |
| Éligibilité du contenu | Passer les ajustements de `verifierPanier` sur le panier complet projeté, avec les quantités déjà présentes et les lots partagés. La cotation confirme produit et variante. L’appelant confirme aussi produits réservés à une composition, cadeaux déclenchés et colis compatible avec le mode. Un contrôle absent ou non validé exclut l’option. |
| Variations analysées | Définir un ou deux ajouts et les éventuels retraits, par exemple un remplacement demandé. Le serveur doit évaluer le panier résultant de ces changements et revérifier sa disponibilité à l’application. Les associations et recettes donnent les motifs et rangs de pertinence. |
| Contribution prudente | Utiliser le format `MontantJustifie` de PR05 en unités mineures. Pour une projection, expliquer les coûts retenus en borne haute, y compris gestes, cadeaux, transport et emballage. Un coût après ajout non chiffrable exclut l’option. Si le coût du panier initial manque, le delta reste inconnu. |
| Geste commercial | `engagementMinor` représente uniquement le coût imputable à l’enveloppe du pilote, déjà inclus dans la contribution. Zéro convient à une suggestion contextuelle qui conserve les règles du panier. Tout engagement positif nécessite une autorisation du pilote et passe les plafonds fournis, puis exige une réservation au moment de l’exposition. |

Le classement retient deux choix maximum par pertinence décroissante, puis par total livré croissant. Deux options équivalentes se départagent sur l’identifiant stable, sans dépendre de l’ordre des entrées. Un complément peut coûter plus cher. Le résultat sépare économie et surcoût, tous deux positifs ou nuls. Le rang de marge ne décide pas du classement. La contribution estimée après choix doit rester strictement positive et atteindre le plancher fourni. Une contribution qui passe de 8 € à 7 € sur une commande déjà acquise reste une option si le plancher est respecté. Son delta vaut −1 € dans ce scénario. La contribution d’une vente récupérée est 7 €, avant comparaison avec le témoin sur tous les paniers assignés.

L’adaptateur doit choisir explicitement les champs de `choix` pour la réponse publique. `decisionInterne` reste côté serveur, y compris coûts, delta et budget. L’indicateur de réservation ne constitue pas un engagement. Revérifier budget cumulé, bras autorisé et données de contexte juste avant exposition. Pour une offre publique sans expérience autorisée, limiter l’entrée aux suggestions contextuelles sans engagement. Un retour vide laisse le panier et le checkout continuer sans emplacement dynamique. Ne pas réactiver les anciens calculs implicites de livraison ou d’upsell.

## Vérification et limites

Dans le worktree backend, exécuter `node tests/recette/run.cjs tests/recommandations.test.cjs`. Les cas synthétiques couvrent l’ordre des critères, les économies et surcoûts, le franco et le froid, le budget, la marge négative par rapport au panier initial, les données manquantes, l’expédition, les lots/quantités invalides et l’absence de secours en cas d’incertitude.

La composition éditoriale réelle, l’adaptateur de cotation et l’exposition client sont hors de ce commit. Les interfaces de catalogue, consentement, groupe témoin, réservation de budget et intégration dans la vitrine doivent être vérifiées dans la recette avant tout pilote. Ce lot ne change aucune promotion existante et son retrait du backend ne nécessite ni migration ni retrait de données.
