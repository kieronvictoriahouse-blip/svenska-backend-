# Backend de recette hébergée

## Préparer le candidat

Utiliser un projet Preview Vercel dédié et une base Supabase vide créée pour la recette. Constituer un artefact backend depuis les seuls fichiers suivis du SHA candidat. Exclure les fichiers `.env*`, `.vercel`, les sauvegardes et les journaux. Dans la copie à déployer, retirer les crons de `vercel.json`. Le projet et les domaines publics en service ne participent pas à cette opération. [Variables système Vercel](https://vercel.com/docs/environment-variables/system-environment-variables).

Vérifier la référence du projet Supabase sur le tableau de bord avant chaque ouverture du SQL Editor ou de la CLI. Sur une base Supabase neuve, appliquer le snapshot d’installation, rétablir les paramètres de session et appliquer le delta après le snapshot dans l’ordre du lanceur natif. Préparer les données synthétiques dans ce périmètre. La fixture `supabase-fixture.sql` du lanceur natif remplace localement Auth et Storage. Elle ne s’applique pas à un projet Supabase géré. [Migrations Supabase](https://supabase.com/docs/guides/deployment/database-migrations).

## Configuration et contrôles

| Paramètre | Valeur ou preuve attendue |
|---|---|
| Vercel | `VERCEL_ENV=preview` fourni par Vercel. `CONVERSION_RECIPE_VERCEL_PROJECT_ID` doit correspondre à `VERCEL_PROJECT_ID` du projet dédié. |
| Base | `CONVERSION_RECIPE_SUPABASE_REF` concorde avec `NEXT_PUBLIC_SUPABASE_URL`. Clés Supabase du projet de recette uniquement. |
| Vitrine | `NEXT_PUBLIC_FRONT_URL` et `CONVERSION_CART_ALLOWED_ORIGIN` correspondent à l’origine HTTPS de l’artefact vitrine de recette. |
| Stripe | `CONVERSION_RECIPE_MODE=1`, clés `STRIPE_SECRET_KEY_TEST` et `STRIPE_WEBHOOK_SECRET_TEST` du même bac à sable. Prescrire les événements `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired` et journaliser les codes de livraison. [Stripe Checkout](https://docs.stripe.com/checkout/fulfillment). |
| Paiement et reprise | Activer `CONVERSION_CHECKOUT_ATTEMPTS=1`, `CONVERSION_PAYMENT_WORKER=1`, `CONVERSION_CART_REGISTRATION_MODE=test`, `CONVERSION_CART_RECOVERY_MODE=test`. Préserver l’accès au worker autorisé durant le checkout et le retour arrière. |
| Notifications | `conversion_recipe_mail` reçoit le contrôle d’idempotence, le nombre de pièces jointes et l’empreinte du contenu. Employer des comptes fictifs `@example.invalid`. Vérifier une preuve client, une preuve interne et la pièce PDF de la facture. Aucun transport SMTP/Resend. |
| Transport | Étiquettes automatiques désactivées. Les suggestions relais/frais sont testées avec la fixture locale. Le raccordement hébergé exige les caractéristiques d’un bac à sable transport indépendant et une vérification d’éligibilité par mode. |

Une preview mal configurée retourne 503 avant ses routes API. Le projet Preview de recette n’exécute que les crons nécessaires à Conversion parmi les crons existants et ne reçoit que le webhook Stripe. Les comptes de recette doivent avoir une origine nommée et un accès limité. Vérifier la livraison du webhook et le fonctionnement CORS depuis la vitrine réelle de recette avec les protections retenues. [Protection Vercel](https://vercel.com/docs/deployment-protection).

## Désactivation

Désactiver les nouveaux checkouts et offres, traiter les sessions déjà ouvertes dans le bac à sable et observer les baux de travail jusqu’à un état terminal. Conserver les liens émis le temps du test. Retirer ensuite le webhook test et les accès de recette selon la durée choisie. Le dossier de mise en production conservé dans le dossier de coordination traite séparément le rollback de la boutique.
