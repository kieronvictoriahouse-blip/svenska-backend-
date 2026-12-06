-- Retour arrière de 102 : supprime uniquement les objets PIE du schéma growth.
DELETE FROM growth.jobs WHERE code LIKE 'pie.%';
DELETE FROM growth.settings WHERE key LIKE 'pie.%';
DROP VIEW IF EXISTS growth.v_order_lines;
DROP VIEW IF EXISTS growth.v_paid_orders;
DROP FUNCTION IF EXISTS growth.lignes_json(jsonb);
DROP TABLE IF EXISTS growth.product_affinities, growth.restock_lists, growth.product_scores,
  growth.lost_sales, growth.demand_forecasts, growth.stock_lots;
