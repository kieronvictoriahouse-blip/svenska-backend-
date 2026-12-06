# PR00 · Recette backend

Depuis la racine d'un worktree de recette avec Node.js 24 et npm :

```sh
npm ci --ignore-scripts
npm ci --ignore-scripts --prefix tests/recette
node tests/recette/run.cjs
npm exec --no -- tsc --noEmit --incremental false
```

Dans un worktree qui réutilise déjà le `node_modules` du dépôt via un lien, omettre la première commande. Pour ne lancer qu'une suite, passer son chemin au lanceur, par exemple `node tests/recette/run.cjs tests/recette/network.test.cjs`. La compilation et le type-check utilisent le code du worktree et les dépendances verrouillées. Ils ne démarrent pas Next.

### Isolation

- Le lanceur vérifie que le worktree ne contient pas les fichiers d'environnement chargés par Next. Il utilise un environnement explicite et des identifiants fictifs Supabase, fondés sur une adresse de bouclage qui ne dirige vers aucun fournisseur. Aucun secret d'intégration n'est injecté.
- Le préchargement `loopback-only.cjs` bloque toute ouverture de socket TCP vers une destination autre que `127.0.0.1` ou `::1` dans le processus de test. Il couvre les chemins HTTP utilisés par le backend. Ce mécanisme complète la séparation des environnements. Il ne constitue pas un pare-feu système pour des commandes externes.
- `schema.test.mjs` reconstruit en mémoire le schéma historique `install/schema.sql`, son seed neutre et le delta de migrations à partir de 055. Le snapshot versionné contient 001–054 et la migration datée des profils clients. Les rôles et interfaces minimales Auth/Storage sont simulés par `supabase-fixture.sql`. Les vérifications du delta utilisent PostgreSQL 17 embarqué dans PGlite, avec deux produits injectés par le test. Le test vérifie aussi le caractère privé du coût d’achat et l’activation de RLS des paniers en cours.
- Le workflow `recette-conversion.yml` exécute la suite et le type-check sans secret, sans projet hébergé et sans diffusion. Les dossiers de travail contenant des données ou configurations réelles restent en dehors de ce runner.

### Passage à la recette intégrée

Le replay SQL est local et déterministe. Une recette intégrée vérifiera les rôles gérés par Supabase et PostgREST, les livraisons de webhooks Stripe en mode test, les factures, le transport et les e-mails dans des comptes distincts. Avant d'ouvrir ces flux, fournir les identifiants de recette via le gestionnaire de secrets approprié, contrôler le projet, le compte Stripe et le mode test, brancher un transport simulé et une boîte collectrice, puis configurer des crons désactivés tant que leurs contrats n'ont pas été vérifiés. Appliquer le snapshot/seed et le delta avec le protocole de migrations de l'instance vérifiée. Le runner `scripts/migrer.js` historique peut lire `.env.local` et n'est pas utilisé par ces tests.

Pour le contre-audit, comparer les migrations introduites depuis `dcd98c8` au delta effectivement affiché, relancer les tests réseau et examiner les droits de la vue catalogue et des paniers. Retour arrière PR00 : désactiver son workflow et ses scripts de recette. Aucun changement de schéma distant ni de comportement applicatif n'est requis.
