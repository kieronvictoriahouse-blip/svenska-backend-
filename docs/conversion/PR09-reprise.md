# PR09 — Noyau de reprise demandée

`src/lib/conversion/reprise-panier.ts` prépare un panier pour une nouvelle cotation et génère un jeton de reprise opaque de 256 bits. L’appelant fournit la durée de validité explicite. Le module applique une borne de 30 jours et refuse le jeton dès la date d’expiration ou la révocation. L’émission, l’expiration et l’empreinte SHA‑256 liée à cette famille de jetons constituent les seuls champs issus de la génération à conserver. Le jeton brut sert à construire le lien demandé. Il doit rester absent des journaux, de l’audience et des données de personnalisation.

Le format de sauvegarde repose sur la validation de la demande de devis existante. Il retient les identifiants des articles payants, quantités, variantes, mode et pays. Les cadeaux, codes de promotion et preuves de devis doivent être réévalués au retour. Une adresse, un point relais, un prix imposé et les champs étrangers au contrat sont refusés. Le panier restauré doit repasser par le devis canonique. Le serveur vérifie alors le stock, les variantes et conditions de vente, puis la disponibilité de la livraison pour ce panier.

Le lot se limite à la bibliothèque sans point d’entrée. L’intégration opérationnelle dépend du rapprochement PR04 et de la définition du stockage court, du périmètre de boutique, de la preuve de demande, de la révocation et de la suppression. Le parcours de reprise devra rattacher le jeton à ce périmètre et vérifier que le panier reste reprenable, notamment après un paiement. Un lien ouvert sert à consulter le panier à coter. Une tentative de paiement conserve ses propres preuves et contrôles.

La consultation ou l’envoi demandé, les choix commerciaux et les relances historiques restent des traitements distincts. Aucune lecture des contacts ni aucun envoi ne passe par ce module. L’activation de l’envoi, les textes et la conservation effective dépendent des décisions prévues au plan.

## Vérification et rollback

`node tests/recette/run.cjs tests/reprise-panier.test.cjs tests/devis.test.cjs` vérifie la génération et le cloisonnement des jetons, l’expiration exacte et la révocation, la validation commune avec le devis, et l’absence de contacts, montants ou droits promotionnels dans les entrées restaurées. Les fixtures utilisent un panier synthétique.

Le retrait de la bibliothèque, de ses tests et de cette note suffit à annuler ce lot. Il ne crée ni route ni état à restaurer.
