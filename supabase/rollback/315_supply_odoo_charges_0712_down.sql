-- Retour arrière des charges Odoo lues par Supply le 7/12/2026. Les données
-- sont HORS DÉPÔT (dépôt public, contre-audit Growth du 7/12, R1) :
-- lot-production-2026-12/supply-donnees/315_charges_odoo_0712.sql, appliqué
-- à la main en production. Ce fichier ne contient aucun montant.
-- Retire seulement ces sommes encore inchangées (même recu_le, mêmes comptes).
-- Une clé que le connecteur a renvoyée depuis porte un recu_le plus récent :
-- elle reste. Aucune donnée source perdue : ces sommes se relisent dans Odoo.
DELETE FROM supply.odoo_agregats
 WHERE boutique_id = 'sc'
   AND cle LIKE 'charges:%'
   AND recu_le = '2026-12-07 14:00:00+00'
   AND libelle IN ('Autres frais et commissions sur prestations de services', 'Marchandises',
                   'Autres matériaux et fournitures', 'Fournitures administratives', 'Transport en vente');
