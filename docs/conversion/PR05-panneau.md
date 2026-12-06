# PR05 — Panneau de synthèse des commandes

Le panneau de `/admin/paniers` utilise le client authentifié `adminFetch` et la route en lecture seule `/api/admin/conversion-intelligence`. Il couvre la boutique configurée par défaut pour cette route. Le suivi des paniers en direct garde son propre chargement et sa fréquence de rafraîchissement.

La synthèse se charge à l’ouverture puis au changement de fenêtre. Le choix couvre les 7, 30 ou 90 journées révolues en heure de Paris. Les requêtes précédentes sont annulées quand la fenêtre change ou que la page se ferme. Les erreurs de la synthèse restent confinées au panneau. En cas de dépassement de la limite de commandes, le panneau propose une fenêtre plus courte.

Les cartes affichent les compteurs Web, Marché et Canal inconnu. Les totaux TTC, les remboursements enregistrés et les captures Stripe attestées restent séparés par devise. Un montant partiel indique le nombre de commandes documentées. Un zéro documenté s’affiche en devise. Une somme indisponible est signalée. Les commandes payées sans devise restent dénombrées. Le panneau signale l’indisponibilité de la conversion historique et de la contribution sur cette cohorte.

Une commande liée à une tentative de checkout est comptée dans la couverture et classée Web si aucune preuve de passage en caisse ne contredit ce lien. La réponse agrégée n’expose aucun identifiant de tentative. Le nombre de commandes rattachées représente la couverture des preuves et ne constitue pas un nombre de paniers créés.

Le [contrat des données](PR05-synthese.md) détaille les preuves de rattachement, l’interprétation des montants et les garanties d’accès. Les changements apportés à l’écran se limitent à la consultation via le compte admin.

## Vérification et rollback

`node tests/recette/run.cjs tests/conversion-synthese-ui.test.cjs tests/synthese-commandes.test.cjs` vérifie le contrat des périodes, le rendu des canaux et devises, les montants manquants ou partiels, la coexistence avec le panneau en direct et l’authentification de l’API avec des fixtures.

Retirer l’import et le rendu de `SyntheseConversion` dans la page suffit à masquer le nouveau panneau. Aucune restauration de données n’est nécessaire.
