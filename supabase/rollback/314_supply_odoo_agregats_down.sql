-- Retour arrière de 314 : les agrégats sont relus d'Odoo à chaque passage de la tâche
-- quotidienne ; les supprimer ne perd aucune donnée source.
DROP TABLE IF EXISTS supply.odoo_agregats;
