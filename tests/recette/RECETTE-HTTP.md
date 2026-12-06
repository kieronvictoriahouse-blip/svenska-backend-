# Recette HTTP locale avec PostgreSQL et PostgREST

## Disponibilité

`node tests/recette/integrated.cjs check` vérifie les exécutables et les dépendances Next sans démarrer de service. Sur le poste Windows actuel, Node et les dépendances Next sont accessibles. Les exécutables PostgreSQL natifs `postgres`, `initdb`, `pg_ctl`, `psql` et le binaire `postgrest` ne sont pas sur le PATH. En attendant ces binaires, le replay SQL PGlite et les fixtures HTTP existants restent exécutables.

PostgreSQL 17 ou ultérieur est requis pour rejouer le snapshot. Sous Windows, utiliser les archives natives des binaires PostgreSQL et PostgREST. Ajouter les répertoires qui contiennent les quatre commandes PostgreSQL et `postgrest.exe` au PATH du terminal de recette. Le mode natif fonctionne sans WSL ni Docker. Sur Linux ou macOS, utiliser les binaires équivalents avec un compte utilisateur ordinaire. [PostgreSQL Windows, archives de binaires](https://www.postgresql.org/download/windows/), [PostgREST, installation officielle](https://docs.postgrest.org/en/stable/explanations/install.html).

Les archives Windows de recette sont PostgreSQL 17.12 (EDB, build 3) et PostgREST 16.7. Les empreintes SHA-256 sont respectivement `6ae2465747d38647b156ad2465b16a3e463e88e4b22bd8e154333144c7b04ef4` et `a8961ea63ef2599247d8c3ad583f5880bc4cf1eb18f276a287700afefc81d5f2`. Extraire `pgsql/bin`, `pgsql/lib` et `pgsql/share` pour garder la distribution PostgreSQL portable et les extensions du projet. Ajouter `pgsql/bin` et le dossier de `postgrest.exe` au PATH du terminal courant. [Archive EDB et empreinte](https://www.enterprisedb.com/download-postgresql-binaries), [Version officielle PostgREST 16.7](https://github.com/PostgREST/postgrest/releases/tag/v16.7).

## Démarrage automatisé

Depuis la racine du worktree backend, exécuter ces commandes après mise à disposition des binaires.

```text
node tests/recette/integrated.cjs check
node tests/recette/integrated.cjs smoke
```

Le test crée un cluster PostgreSQL temporaire, applique la fixture minimale Supabase, le snapshot et le seed du dépôt, puis les migrations au-delà du snapshot. Il ajoute un produit et une commande de test. Il démarre PostgREST et Next sur des ports éphémères à `127.0.0.1`. Une passerelle HTTP locale adapte le chemin Supabase `/rest/v1` à PostgREST. Elle ne sert que cette famille de routes.

Next utilise une copie temporaire des sources et les dépendances du worktree. L’environnement transmis aux processus comprend uniquement les paramètres nécessaires au système et des clés générées pour ce test. Les fichiers d’environnement du projet ne sont pas copiés. Le garde Node existant limite les connexions TCP de Next au loopback. Aucun compte distant, webhook Stripe, transporteur, fournisseur de courrier ou service d’audience n’est requis.

## Vérifications et arrêt

Le test vérifie l’accès aux tentatives de paiement via deux rôles JWT séparés. Il cote ensuite un article en retrait, vérifie le refus d’un accès au reçu sans preuve, valide le précontrôle CORS du reçu court et sa mesure consentie, puis valide la capacité de réachat du reçu durable. L’enregistrement test est soumis deux fois pour confirmer son idempotence. La reprise est créée et ouverte via HTTP. Une requête PostgreSQL confirme l’unique inscription, le mode test et le stockage de l’empreinte et du panier assaini. Le test vérifie l’unicité de `Access-Control-Allow-Origin` sur les réponses de conversion et leurs précontrôles. `next.config.js` laisse les routes de conversion émettre leurs propres en-têtes et applique la règle générale aux autres routes historiques. Les services s’arrêtent en fin de test et le dossier temporaire annoncé conserve les journaux. Pour continuer une session locale après le test, exécuter `node tests/recette/integrated.cjs serve` et arrêter les services avec Ctrl+C. Chaque exécution crée ses propres services, clés et données.

Le projet utilise les fonctions minimales de `tests/recette/supabase-fixture.sql` avec le vrai moteur PostgreSQL et le vrai PostgREST. Les services Supabase Auth et Storage sont hors du scénario. La recette couvre les migrations et le trajet HTTP du devis et du reçu. Activer `SC_RECETTE_STRIPE_LOOPBACK=1` pour ajouter le scénario de paiement et de webhook avec les simulateurs Stripe et courrier liés au loopback. Le transporteur reste hors du scénario.

Le smoke devis et reçu a réussi sur ce poste avec 21 migrations, PostgreSQL 17.12, PostgREST 16.7 et Next 14.2.3. Les commandes et les journaux concernent une base et des processus temporaires.
