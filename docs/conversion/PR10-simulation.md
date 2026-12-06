# PR10 — Simulation du pilote d’incitation

`src/lib/conversion/simulation-pilote.ts` est une bibliothèque serveur pure. Elle permet de rejouer des hypothèses et des compteurs fictifs en recette. La règle fournit sa version, sa devise, sa part témoin en points de base, son plancher de contribution et ses deux plafonds. Le module travaille sans valeur commerciale par défaut.

## Affectation et cohorte

Le calcul HMAC utilise un jeton opaque dédié à la finalité du pilote et une clé serveur fournie par l’appelant. La référence de version fait partie du calcul. Le résultat contient uniquement la version et le bras. L’intégration devra obtenir la première affectation dès la décision d’éligibilité et avant affichage, après vérification des conditions d’accès à la finalité concernée. Elle devra conserver cette affectation pour la cohorte autorisée, y compris si le panier n’est jamais exposé. Une affectation vérifiée déjà connue est rendue telle quelle. Un changement de version en présence d’une affectation antérieure impose une décision explicite. Pendant un pilote, version, clé et part témoin sont figées pour les nouvelles affectations de la même cohorte.

Les données de simulation emploient des jetons fictifs. L’intégration future doit décider et documenter la base légale, le choix d’activation, la révocation, la durée de conservation et le rapprochement minimal de la contribution. Les identifiants d’audience ou les coordonnées ne servent pas à l’affectation.

## Budget et contribution

La simulation vérifie l’éligibilité courante et exclut le bras témoin du geste. L’appelant fournit la contribution basse après le geste, chiffrée avec les résultats de `calculerContribution` et dans la devise de la règle. Elle doit être strictement positive et atteindre le plancher. Une contribution basse estimée doit recevoir des coûts prudents de la part de l’appelant. Une baisse par rapport au panier initial ne constitue pas un motif de rejet isolé.

Les compteurs de période et de panier comprennent les sommes déjà réservées et consommées, chacune comptée une seule fois. La simulation vérifie les deux plafonds sur les sommes projetées, au centime près. Un excès, un coût inconnu ou une incohérence donnent un résultat bloqué. Le résultat admissible fournit seulement les compteurs projetés. Le passage à un pilote actif dépend toujours d’une réservation et d’une consommation atomiques avec idempotence, d’un seul geste actif par règle et des contrôles de devis, de cumul et de stock au paiement.

Pour la projection, les deux taux hypothétiques ont pour dénominateur tous les paniers assignés, dans chaque bras. Les contributions avant et après offre incluent déjà les coûts et le geste propres à la commande. Le coût spécifique par panier de traitement porte sur les coûts supplémentaires absents de ces contributions. La mesure projetée est `p1 × M1 − p0 × M0 − coût spécifique`. Les moyennes hypothétiques peuvent donner des fractions de centime tandis que les montants de commande restent entiers.

Une commande qui se serait faite dans les deux bras voit une variation de `M1 − M0`. La contribution de la commande réellement récupérée vaut `M1` dans le scénario où le témoin n’aurait rien acheté. Aucun de ces scénarios ne permet d’attribuer un effet causal à une commande individuelle. En exploitation, comparer les sommes réellement rapprochées par panier assigné, après maturation de la cohorte et avec couverture des données. Le taux de point mort renvoyé par la simulation est le premier nombre entier de points de base atteignant l’équilibre, quand le scénario a une contribution après offre positive et peut atteindre l’équilibre.

## Vérification et rollback

`node tests/recette/run.cjs tests/simulation-pilote.test.cjs` emploie des hypothèses explicites et le calcul de contribution sur des captures fictives. Il couvre la stabilité de l’affectation, la conservation de la cohorte existante, les deux plafonds, le témoin, la réévaluation de l’éligibilité, la contribution manquante ou basse, les cas spontanés et récupérés, le coût de traitement et le point mort.

La simulation ajoute une bibliothèque et des tests sans point d’entrée applicatif. Son retrait ne demande aucune restauration. Les paramètres réels, la commercialisation, les budgets engageants et leur activation restent soumis à autorisation.
