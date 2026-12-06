# C12 — Réservation commune avant une relance commerciale

Le chemin existant de R1/R2, utilisé par le webhook héritier et le cron, passe désormais par `src/lib/conversion/contact-growth-c12.ts`. Sans `CONVERSION_COMMERCIAL_RECOVERY_ENABLED=1` et clé serveur commune valide, il s’arrête avant la lecture de la commande. Le mode recette interdit tout accès au transport de relance commerciale. Le lien de reprise expressément demandé à PR09 reste utilisable séparément.

Après vérification de l’état du brouillon et préparation du message, Conversion demande une réservation fraîche au service Growth. Le contrat transporte uniquement un pseudonyme de contact, une référence d’idempotence opaque, l’heure serveur et la finalité. L’adresse et l’identifiant brut du brouillon ne sont pas transmis à Growth. La clé `CONVERSION_GROWTH_CONTACT_KEY_SECRET` sert à dériver deux empreintes séparées par domaine. La convention de cette clé et du pseudonyme doit être alignée avec Claude avant une recette d’interopérabilité.

Ce premier périmètre vise Swedish Cravings. La signature C12 actuelle ne permet pas de vérifier la boutique de la preuve commerciale pour une autre vitrine.

Le statut Growth `reserved` avec `acquired:true` et un identifiant de réservation valide précède toute prise locale. La prise sur le rang de relance reste conditionnée à l’éligibilité du brouillon. Une prise manquée libère la réservation puisque le transport n’a pas été appelé. Le succès du transport est confirmé par `sent`. La date d’envoi historique n’est inscrite qu’après cette confirmation. Un incident après appel au transport laisse l’état `review` ou une réservation non résolue, et le marquage du brouillon empêche une nouvelle sollicitation automatique. Les réponses et logs de ce nouveau chemin omettent l’adresse du destinataire.

Les commits Growth observés `57e9909`, `447fb02` et `6d7d52c` contiennent le socle G00 et le réglage de plafond, sans l’implémentation G05 des deux RPC. L’activation dépend de la politique commune, du rapprochement des preuves commerciales et de la recette à deux branches. La migration ou le réglage Growth absent ne déclenche aucun secours dans Conversion.

## Vérification et rollback

`node tests/recette/run.cjs tests/contact-growth-c12.test.cjs` emploie des RPC et un transport fictifs. Il couvre le blocage avant lecture, l’ordre des appels, les entrées pseudonymes, un rejeu concurrent, les libérations de quota avant transport et les résultats à rapprocher après transport.

Pour interrompre les demandes, retirer `CONVERSION_COMMERCIAL_RECOVERY_ENABLED`. Les réservations déjà acquises et les marquages de rapprochement restent disponibles. La réactivation d’un envoi commercial ou la modification des plafonds requiert l’autorisation déjà prévue au plan.
