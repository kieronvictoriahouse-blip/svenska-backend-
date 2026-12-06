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

ROLLBACK;
