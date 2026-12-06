-- Lecture seule. Contrôle du miroir comptable, sans coordonnées, références ni montants individuels.
BEGIN TRANSACTION READ ONLY;

SELECT
  type_piece AS type,
  count(*) AS pieces,
  count(*) FILTER (WHERE odoo_id IS NOT NULL AND odoo_etat = 'posted') AS confirmees_odoo,
  count(*) FILTER (WHERE odoo_etat = 'draft') AS brouillons_odoo,
  count(*) FILTER (WHERE odoo_anomalie IS NOT NULL) AS anomalies,
  count(*) FILTER (WHERE
    (type_piece = 'achat' AND NOT EXISTS (
      SELECT FROM public.purchase_tickets t WHERE t.id::text = odoo_envois.piece_id
    )) OR
    (type_piece IN ('facture', 'avoir') AND NOT EXISTS (
      SELECT FROM public.invoices f WHERE f.id::text = odoo_envois.piece_id
    ))
  ) AS pieces_sans_lien_local
FROM public.odoo_envois
GROUP BY type_piece
ORDER BY type_piece;

SELECT
  type_piece AS type,
  devise,
  count(*) FILTER (WHERE etat = 'posted') AS confirmees,
  count(*) FILTER (WHERE etat = 'posted' AND montant_eur IS NOT NULL) AS avec_eur,
  count(*) FILTER (
    WHERE etat = 'posted' AND marchandises.odoo_id IS NOT NULL AND marchandises.nombre = 1
  ) AS avec_ticket_achat_unique,
  count(*) FILTER (
    WHERE etat = 'posted' AND marchandises.nombre > 1
  ) AS avec_lien_achat_ambigu
FROM public.odoo_factures_fournisseurs f
LEFT JOIN (
  SELECT e.odoo_id, count(*) AS nombre
  FROM public.odoo_envois e
  JOIN public.purchase_tickets t ON t.id::text = e.piece_id
  WHERE e.type_piece = 'achat' AND e.odoo_etat = 'posted' AND t.status = 'validated'
  GROUP BY e.odoo_id
) marchandises ON marchandises.odoo_id = f.odoo_id AND f.type_piece = 'facture'
GROUP BY type_piece, devise
ORDER BY type_piece, devise;

WITH achats AS (
  SELECT e.odoo_id, e.numero, e.odoo_etat, e.montant, p.lines
  FROM public.odoo_envois e
  JOIN public.purchase_tickets t ON t.id::text = e.piece_id
  JOIN public.purchase_orders p ON p.id = t.purchase_order_id AND p.number = e.numero
  WHERE e.type_piece = 'achat' AND t.status = 'validated'
), lignes AS (
  SELECT l
  FROM achats a
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE jsonb_typeof(to_jsonb(a.lines))
      WHEN 'array' THEN to_jsonb(a.lines)
      WHEN 'string' THEN (to_jsonb(a.lines) #>> '{}')::jsonb
      ELSE '[]'::jsonb
    END
  ) l
  WHERE a.odoo_etat = 'posted'
)
SELECT
  (SELECT count(*) FROM achats) AS tickets_rapproches,
  (SELECT count(DISTINCT numero) FROM achats) AS references_distinctes,
  (SELECT count(DISTINCT odoo_id) FROM achats) AS ids_odoo_distincts,
  (SELECT sum(abs(montant)) FROM achats) AS enveloppe_eur,
  (SELECT count(*) FROM achats WHERE odoo_etat = 'posted') AS tickets_comptabilises,
  count(*) AS lignes_de_ticket,
  count(*) FILTER (
    WHERE EXISTS (SELECT FROM public.products p WHERE p.id::text = l->>'product_id')
  ) AS lignes_sku_catalogue,
  count(*) FILTER (
    WHERE CASE WHEN l->>'unit_cost_eur' ~ '^[0-9]+([.][0-9]+)?$'
      THEN (l->>'unit_cost_eur')::numeric > 0 ELSE false END
  ) AS lignes_cout_unitaire_eur,
  count(*) FILTER (
    WHERE CASE WHEN l->>'stock_unit_cost' ~ '^[0-9]+([.][0-9]+)?$'
      THEN (l->>'stock_unit_cost')::numeric > 0 ELSE false END
  ) AS lignes_cout_stock
FROM lignes;

ROLLBACK;
