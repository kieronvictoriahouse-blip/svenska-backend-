# PR05 — Cohorte opérationnelle et contribution par panier créé

## Registre et contrat vitrine

Après la première mutation réussie qui crée un panier non vide, la vitrine appelle `POST /api/panier/enregistrement` avec `{"cartId":"<UUID v4>"}` et le signal de boutique du checkout. Le même identifiant stable accompagne `checkout_attempt.cartId`. L’appel est indépendant du devis, de l’ajout au panier et du paiement. Son rejeu est idempotent et conserve l’heure du premier enregistrement serveur. HTTP 204 confirme l’enregistrement ou le rejeu, 404 signale le mode désactivé et 503 une indisponibilité transitoire.

Le registre accepte uniquement l’identifiant opérationnel, la boutique et la partition déterminée côté serveur. Les références d’audience, identifiants client, lignes du panier, prix, adresses et promotions restent hors du registre. L’origine navigateur est bornée à `CONVERSION_CART_ALLOWED_ORIGIN`, ou à `https://www.swedishcravings.fr` par défaut. Une origine permise encadre le navigateur. Le nombre de paniers enregistrés reste une mesure des créations déclarées par la vitrine et demande une surveillance de sa couverture et des anomalies.

`CONVERSION_CART_REGISTRATION_MODE` prend **test** ou **live**. Toute autre valeur désactive les écritures. En mode `CONVERSION_RECIPE_MODE=1`, seul **test** est accepté. Le passage en **live**, la durée de conservation effective et la base légale de cette collecte opérationnelle suivent les décisions du plan. Ce lot ne branche aucun service d’audience ou de personnalisation.

## Rapprochement et couverture

La migration `20261206123108_conversion_cart_cohort.sql` ajoute un registre privé avec dédoublonnage par boutique, environnement et panier. La cohorte utilise la date de première inscription et une fenêtre en journées civiles de Paris. Elle joint les tentatives sur la même clé, les commandes par `orders.conversion_attempt_id` et le règlement par la session Stripe commune. Elle compte séparément les paniers ayant une tentative dans la fenêtre sans preuve d’inscription. Les commandes exclues des statistiques écartent leur panier de la cohorte. Les tentatives de test et les canaux historiques restent séparés de cette population. Aucune correspondance par e-mail ou rapprochement rétroactif n’est utilisé.

Le panneau distingue les paniers inscrits, ceux avec au moins une tentative, ceux avec un paiement rapproché et ceux encore en observation. La maturité opérationnelle commence après 30 jours écoulés depuis l’inscription. Une tentative ouverte, un état payé incohérent, une capture sans commande ou plusieurs règlements dans le même panier restent à résoudre. Les paniers observés sans paiement et sans tentative irrésolue entrent au dénominateur avec une contribution commerciale de commande nulle. Le résultat peut évoluer avec les remboursements et rapprochements tardifs.

Une moyenne n’est publiée que si la cohorte mature est exploitable et si les coûts et règlements de ses commandes sont couverts dans une devise unique. Les tentatives sans preuve d’inscription rendent le dénominateur incomplet. Les coûts manquants conservent une valeur de contribution inconnue. Une estimation documentée conserve le statut estimé. La couverture comptable d’une commande ne présume pas de l’attribution d’un effet commercial ou de l’exhaustivité des dépenses d’acquisition sur les paniers non convertis.

## Preuves économiques

| Fait | Source utilisée |
| --- | --- |
| Capture initiale | La transition de la tentative vers `paid` fige le TTC et le port de la commande visée, après concordance de la session Stripe, de la boutique et de l’environnement. Une réécriture après remboursement ne modifie pas le snapshot. |
| Prix d’achat et cadeaux | `products.cost_price` strictement positif, en EUR, figé au paiement pour les lignes datées de la commande. Le PMP reste une estimation. Un produit absent, un lot sans ventilation ou un coût par défaut non établi laisse son poste inconnu. |
| TVA initiale | Facture d’origine scellée et unique avec devise, TTC et ventilation cohérents avec la capture. L’agrégat de TVA suffit pour obtenir la recette nette totale hors taxe quand aucun remboursement non ventilé n’intervient. |
| Transport, emballage et frais | `orders.transport_cost_real` et `orders.packaging_cost` positifs pour les commandes EUR. Un retrait documente un coût de transport nul. Les frais initiaux de paiement ressortent des champs de règlement Stripe prouvés et sont lus après leur arrivée, indépendamment de la date du snapshot. |
| Remboursements | Le cumul de la commande doit correspondre aux mouvements rapprochés. Le statut historique remboursé sans montant et l’absence de preuve restent inconnus. Le crédit de retour, le coût net des frais et la ventilation nécessaires sont à justifier séparément. |
| Autres postes | La préparation, les cotisations, l’acquisition et les dépenses variables demandent des justificatifs unitaires réconciliables. Les colonnes réservées aux coûts justifiés et mouvements rapprochés acceptent des preuves normalisées, avec une source et un statut. Un montant absent n’est pas estimé par un taux par défaut. |

Le rôle serveur seul peut lire ou alimenter ces preuves. Le portail admin reçoit uniquement des agrégats. Les identifiants du registre, tentatives et commandes, les références Stripe et les éléments de rapprochement financier bruts restent côté serveur.

## Contrat Growth Machine

L’API admin `GET /api/admin/conversion-intelligence` expose `cohorte.schemaVersion = 1`. Les compteurs de couverture et les états `realisee`, `estimee` ou `indisponible` accompagnent le montant et la moyenne. Les dates, la boutique et l’indicateur de recette figurent dans la réponse existante. Les montants sont en unités mineures de la devise indiquée. La moyenne peut contenir une fraction d’unité mineure. Cet agrégat peut servir de lecture opérationnelle et de référence de qualité. Un futur pilote commercial utilise son propre jeton de finalité et sa cohorte d’assignation autorisée.

## Vérification et rollback

`node tests/recette/run.cjs tests/cohorte-paniers.test.cjs tests/contribution.test.cjs tests/conversion-synthese-ui.test.cjs tests/synthese-commandes.test.cjs tests/recette/schema.test.mjs` vérifie le contrat d’enregistrement, sa partition, la jointure et les permissions PostgreSQL, le snapshot malgré une modification du catalogue et du total, les remboursements, la couverture et le rendu admin. La recette utilise des paniers, coûts et règlements fictifs.

Retirer `CONVERSION_CART_REGISTRATION_MODE` arrête les inscriptions. Le checkout reste autonome. Pour revenir au panneau historique, restaurer la version antérieure de l’API admin et du composant. La migration est additive. La suppression des relations et leur purge suivent le calendrier de conservation validé. Un arrêt technique immédiat peut désactiver le déclencheur du snapshot sans modifier les états de paiement.
