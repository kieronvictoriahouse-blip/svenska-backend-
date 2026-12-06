-- Un SELECT, à exécuter avec db query --read-only. L'identifiant de commande ne figure que dans le détail privé opt-in.
WITH options AS (
  SELECT false AS detail_prive
), liens_achats AS (
  SELECT e.odoo_id, e.odoo_etat, e.date_piece, e.montant,
    p.id AS achat_id, p.number AS achat_ref, p.lines AS achat_lignes,
    r.number AS rec_ref, r.status AS rec_etat, r.lines AS rec_lignes,
    count(*) OVER (PARTITION BY e.odoo_id) AS nb_pieces,
    count(*) OVER (PARTITION BY p.id) AS nb_liens_achat
  FROM public.odoo_envois e
  JOIN public.purchase_tickets t ON t.id::text = e.piece_id AND t.status = 'validated'
  JOIN public.purchase_orders p ON p.id = t.purchase_order_id AND p.number = e.numero
  LEFT JOIN public.receptions r ON r.id = t.reception_id AND r.purchase_order_id = p.id
  WHERE e.type_piece = 'achat' AND e.odoo_id IS NOT NULL
), achats AS (
  SELECT * FROM liens_achats
  WHERE nb_pieces = 1 AND nb_liens_achat = 1 AND odoo_etat = 'posted'
), commandes AS (
  SELECT o.id, o.currency, o.status, o.delivery_mode, o.created_at, o.shipping, o.transport_cost_real,
    o.packaging_cost, o.logspher_shipment_id, o.tracking_number, o.logspher_tracking, o.mondial_relay_tracking,
    o.backorder_at, o.stripe_fee_eur, o.fx_source, o.stripe_balance_tx, o.refunded_amount, o.refunds
  FROM public.orders o
  WHERE o.boutique_id = 'sc' AND NOT o.is_test AND NOT o.exclude_from_stats
    AND o.created_at >= ((SELECT min(date_piece) FROM achats)::timestamp AT TIME ZONE 'Europe/Paris')
    AND (o.status IN ('paid','confirmed','preparing','partial','shipped','delivered','refunded') OR o.refunded_amount > 0)
), documents AS (
  SELECT 'achat' AS type, achat_id AS id, achat_lignes AS contenu FROM achats
  UNION ALL
  SELECT 'reception', achat_id, rec_lignes FROM achats WHERE rec_etat IN ('done','received','validated')
  UNION ALL
  SELECT 'remboursement', id, refunds FROM commandes
), documents_json AS (
  SELECT type, id,
    CASE WHEN jsonb_typeof(contenu) = 'string' AND pg_input_is_valid(contenu #>> '{}','jsonb')
      THEN (contenu #>> '{}')::jsonb ELSE contenu END AS contenu
  FROM documents
), lignes AS (
  SELECT d.type, d.id, x.valeur,
    CASE WHEN x.valeur->>'product_id' ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$'
      THEN (x.valeur->>'product_id')::uuid END AS produit,
    CASE WHEN x.valeur->>'unit_cost_eur' ~ '^[0-9]+([.][0-9]+)?$'
      THEN (x.valeur->>'unit_cost_eur')::numeric END AS achat_unitaire_eur,
    CASE WHEN x.valeur->>'stock_unit_cost' ~ '^[0-9]+([.][0-9]+)?$'
      THEN (x.valeur->>'stock_unit_cost')::numeric END AS stock_unitaire_eur,
    CASE WHEN x.valeur->>'landed_unit_cost' ~ '^[0-9]+([.][0-9]+)?$'
      THEN (x.valeur->>'landed_unit_cost')::numeric END AS rendu_unitaire_eur,
    CASE WHEN d.type = 'achat' AND x.valeur->>'qty' ~ '^[1-9][0-9]*$' THEN (x.valeur->>'qty')::numeric
      WHEN d.type = 'reception' AND coalesce(x.valeur->>'received_qty',x.valeur->>'qty_received') ~ '^[1-9][0-9]*$'
      THEN coalesce(x.valeur->>'received_qty',x.valeur->>'qty_received')::numeric END AS quantite
  FROM documents_json d
  CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(d.contenu) = 'array'
    THEN d.contenu ELSE '[]'::jsonb END) AS x(valeur)
), lignes_achat AS (
  SELECT l.id, l.produit, count(*) AS nb_lignes,
    count(*) FILTER (WHERE l.quantite IS NOT NULL) AS nb_quantites, sum(l.quantite) AS quantite,
    min(l.achat_unitaire_eur) AS cout_achat_unitaire_min,
    max(l.achat_unitaire_eur) AS cout_achat_unitaire_max,
    count(*) FILTER (WHERE l.achat_unitaire_eur > 0) AS nb_couts,
    count(*) FILTER (WHERE l.stock_unitaire_eur > 0 OR l.rendu_unitaire_eur > 0) AS nb_couts_rendus
  FROM lignes l JOIN public.products p ON p.id = l.produit
  WHERE l.type = 'achat'
  GROUP BY l.id,l.produit
), lignes_reception AS (
  SELECT id, produit, count(*) AS nb_lignes, count(*) FILTER (WHERE quantite IS NOT NULL) AS nb_quantites,
    sum(quantite) AS quantite
  FROM lignes WHERE type = 'reception'
  GROUP BY id,produit
), receptions_identifiees AS (
  SELECT l.*, a.achat_ref, a.rec_ref, r.quantite AS qte_reception, r.nb_lignes AS nb_rec,
    m.nb_mouvements, m.nb_quantites_tracees, m.total_entrees, m.depuis
  FROM lignes_achat l
  JOIN achats a ON a.achat_id = l.id
  LEFT JOIN lignes_reception r ON r.id = l.id AND r.produit = l.produit
    AND r.nb_lignes = r.nb_quantites
  LEFT JOIN LATERAL (
    SELECT count(*) AS nb_mouvements,
      count(*) FILTER (WHERE m.delta > 0 AND m.qty_after = m.qty_before + m.delta) AS nb_quantites_tracees,
      sum(coalesce(m.delta,m.quantity)) AS total_entrees, min(m.created_at) AS depuis
    FROM public.stock_movements m
    WHERE m.product_id = l.produit AND m.reference IN (a.achat_ref,a.rec_ref) AND m.order_id IS NULL
      AND (m.delta > 0 OR (m.delta IS NULL AND m.type = 'in' AND m.quantity > 0))
  ) m ON true
), receptions_exactes AS (
  SELECT * FROM receptions_identifiees
  WHERE nb_quantites = nb_lignes AND quantite = qte_reception AND quantite = total_entrees AND nb_mouvements = nb_quantites_tracees
), produits_recus AS (
  SELECT produit, min(depuis) AS depuis FROM receptions_exactes GROUP BY produit
), journal AS (
  SELECT m.id, m.product_id, m.created_at, m.delta, m.qty_before, m.qty_after, m.order_id, m.reason, m.reference,
    lag(m.qty_after) OVER (PARTITION BY m.product_id ORDER BY m.created_at,m.id) AS precedent,
    count(*) OVER (PARTITION BY m.product_id,m.created_at) AS simultanes
  FROM public.stock_movements m JOIN produits_recus r ON r.produit = m.product_id AND m.created_at >= r.depuis
), sorties AS (
  SELECT m.*
  FROM journal m JOIN commandes o ON o.id = m.order_id
  WHERE m.delta < 0 AND m.reason = 'picking'
), sorties_a_entree_unique AS (
  SELECT s.*,
    e.cout_achat_unitaire_min * -s.delta AS base_achat_eur_indicative
  FROM sorties s
  JOIN LATERAL (
    SELECT j.id,j.product_id,j.created_at,j.qty_before,j.simultanes,j.delta,
      l.cout_achat_unitaire_min,l.cout_achat_unitaire_max,l.nb_couts,l.nb_lignes
    FROM journal j
    JOIN receptions_exactes l ON l.produit = j.product_id AND j.reference IN (l.achat_ref,l.rec_ref)
    WHERE j.delta > 0 AND j.order_id IS NULL AND (j.created_at,j.id) < (s.created_at,s.id)
      AND j.product_id = s.product_id AND l.nb_mouvements = 1
    ORDER BY j.created_at DESC,j.id DESC LIMIT 1
  ) e ON true
  WHERE e.qty_before = 0 AND e.simultanes = 1 AND e.nb_couts = e.nb_lignes
    AND e.cout_achat_unitaire_min = e.cout_achat_unitaire_max
    AND NOT EXISTS (
      SELECT FROM journal j
      WHERE j.product_id = s.product_id AND (j.created_at,j.id) > (e.created_at,e.id)
        AND (j.created_at,j.id) <= (s.created_at,s.id)
        AND (j.delta IS NULL OR j.delta >= 0 OR j.simultanes <> 1 OR j.precedent IS DISTINCT FROM j.qty_before
          OR j.qty_after IS DISTINCT FROM (j.qty_before + j.delta) OR j.qty_after < 0)
    )
), bases_achat_par_commande AS (
  SELECT order_id, count(*) AS sorties_justifiees, sum(-delta) AS unites_justifiees,
    sum(base_achat_eur_indicative) AS base_achat_indicative_eur
  FROM sorties_a_entree_unique
  GROUP BY order_id
), commandes_tracees AS (
  SELECT DISTINCT o.* FROM commandes o JOIN sorties s ON s.order_id = o.id
), pieces_clients AS (
  SELECT e.type_piece,e.odoo_id,e.odoo_etat,f.id,f.order_id,f.currency,f.finalized_at,
    CASE WHEN f.currency = 'EUR' THEN f.total_ttc ELSE f.total_ttc_eur END AS ttc_eur,
    e.montant AS journal_eur
  FROM public.odoo_envois e
  JOIN public.invoices f ON f.id::text = e.piece_id AND f.boutique_id = 'sc'
  JOIN commandes_tracees o ON o.id::text = f.order_id AND o.currency = f.currency
  WHERE (e.type_piece = 'facture' AND f.status <> 'avoir')
     OR (e.type_piece = 'avoir' AND f.status = 'avoir')
), remboursements AS (
  SELECT l.id,
    count(*) AS mouvements,
    count(DISTINCT nullif(l.valeur->>'stripe_refund_id','')) AS mouvements_stripe,
    count(*) FILTER (WHERE l.valeur->>'fx_source' = 'stripe' AND nullif(l.valeur->>'stripe_balance_tx','') IS NOT NULL) AS mouvements_balance,
    count(*) FILTER (WHERE l.valeur->>'order_modified' = 'true') AS mouvements_reecrits,
    count(*) FILTER (WHERE l.valeur->>'amount' ~ '^[0-9]+([.][0-9]+)?$') AS montants_documentes,
    sum(CASE WHEN l.valeur->>'amount' ~ '^[0-9]+([.][0-9]+)?$' THEN (l.valeur->>'amount')::numeric END) AS ttc
  FROM lignes l WHERE l.type = 'remboursement' GROUP BY l.id
), contrepassations AS (
  SELECT o.id, count(*) AS nb_ecritures,
    sum(CASE WHEN o.currency = 'EUR' THEN -a.amount ELSE -a.amount_currency END) AS montant_devise,
    bool_and(a.reconciled AND a.bank_transaction_id IS NOT NULL) AS toutes_rapprochees_banque
  FROM commandes_tracees o
  JOIN public.accounting_entries a ON split_part(a.reference_id,'#',1) = o.id::text
    AND a.reference_id ~* '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}(#[1-9][0-9]*)?$'
    AND a.boutique_id = 'sc' AND a.reference_type = 'refund' AND a.type = 'income' AND a.amount < 0
    AND a.currency = o.currency AND NOT coalesce(a.is_personal,false)
  GROUP BY o.id
), avoirs_odoo AS (
  SELECT p.order_id, sum(abs(p.ttc_eur)) AS ttc_eur
  FROM pieces_clients p
  WHERE p.type_piece = 'avoir' AND p.odoo_etat = 'posted' AND p.odoo_id IS NOT NULL
    AND p.finalized_at IS NOT NULL AND p.currency = 'EUR' AND abs(p.ttc_eur) = abs(p.journal_eur)
  GROUP BY p.order_id HAVING count(DISTINCT p.odoo_id) = count(*)
)
SELECT jsonb_build_object(
  'detail_commandes_prive', CASE WHEN (SELECT detail_prive FROM options) THEN (
    SELECT jsonb_agg(jsonb_build_object(
      'order_id', b.order_id,
      'sorties_justifiees', b.sorties_justifiees,
      'unites_justifiees', b.unites_justifiees,
      'base_achat_indicative_eur', b.base_achat_indicative_eur,
      'cout_rendu_realise_eur', NULL
    ) ORDER BY b.order_id)
    FROM bases_achat_par_commande b
  ) ELSE NULL END,
  'achats', (SELECT jsonb_build_object(
    'pieces_tous_etats_lies_sans_ambiguite', (SELECT count(*) FROM liens_achats WHERE nb_pieces = 1 AND nb_liens_achat = 1),
    'enveloppe_tous_etats_eur', (SELECT sum(abs(montant)) FROM liens_achats WHERE nb_pieces = 1 AND nb_liens_achat = 1),
    'pieces_brouillon', (SELECT count(*) FROM liens_achats WHERE nb_pieces = 1 AND nb_liens_achat = 1 AND odoo_etat = 'draft'),
    'pieces_postees', count(*), 'enveloppe_eur', sum(abs(montant)),
    'premiere_piece', min(date_piece), 'derniere_piece', max(date_piece),
    'receptions_directes_valides', count(*) FILTER (WHERE rec_etat IN ('done','received','validated'))
  ) FROM achats),
  'stock', (SELECT jsonb_build_object(
    'lignes_documentees', sum(nb_lignes), 'sku_distincts', count(DISTINCT produit),
    'lignes_avec_cout_achat', sum(nb_couts), 'lignes_avec_cout_rendu', sum(nb_couts_rendus),
    'groupes_achat_produit', count(*),
    'groupes_entree_exacte', count(*) FILTER (WHERE nb_quantites = nb_lignes AND quantite = qte_reception AND quantite = total_entrees AND nb_mouvements = nb_quantites_tracees),
    'quantites_achetees', sum(quantite), 'quantites_receptionnees', sum(qte_reception),
    'quantites_entree_liees', sum(total_entrees)
  ) FROM receptions_identifiees),
  'sorties', (SELECT jsonb_build_object(
    'mouvements_expedition', count(*), 'unites', coalesce(sum(-delta),0),
    'commandes', count(DISTINCT order_id), 'sku', count(DISTINCT product_id),
    'mouvements_avec_composition_developpee', count(*) FILTER (
      WHERE EXISTS (SELECT FROM public.stock_movements m WHERE m.id = sorties.id AND m.note LIKE '%dans une box')
    ),
    'sorties_a_entree_unique', (SELECT count(*) FROM sorties_a_entree_unique),
    'unites_a_entree_unique', (SELECT coalesce(sum(-delta),0) FROM sorties_a_entree_unique),
    'commandes_a_entree_unique', (SELECT count(DISTINCT order_id) FROM sorties_a_entree_unique),
    'base_achat_indicative_eur', (SELECT round(sum(base_achat_eur_indicative),2) FROM sorties_a_entree_unique)
  ) FROM sorties),
  'clients', (SELECT jsonb_build_object(
    'commandes_periode', (SELECT count(*) FROM commandes),
    'commandes_tracees', count(*),
    'transport_positif', count(*) FILTER (WHERE o.transport_cost_real > 0),
    'transport_positif_avec_expedition_ugo', count(*) FILTER (WHERE o.transport_cost_real > 0 AND o.logspher_shipment_id IS NOT NULL),
    'transport_positif_avec_suivi', count(*) FILTER (WHERE o.transport_cost_real > 0 AND
      coalesce(nullif(o.tracking_number,''),nullif(o.logspher_tracking,''),nullif(o.mondial_relay_tracking,'')) IS NOT NULL),
    'transport_positif_avec_expedition_ugo_eur', sum(o.transport_cost_real) FILTER (WHERE o.transport_cost_real > 0 AND o.logspher_shipment_id IS NOT NULL),
    'port_facture_client_eur', sum(o.shipping) FILTER (WHERE o.currency = 'EUR'),
    'retrait', count(*) FILTER (WHERE o.delivery_mode = 'pickup'),
    'hors_retrait_sans_cout', count(*) FILTER (WHERE o.delivery_mode IS DISTINCT FROM 'pickup' AND coalesce(o.transport_cost_real,0) <= 0),
    'emballage_positif', count(*) FILTER (WHERE o.packaging_cost > 0),
    'commandes_avec_reliquat_ou_expedition_partielle', count(*) FILTER (WHERE o.backorder_at IS NOT NULL OR o.status = 'partial'),
    'commandes_frais_stripe_documentes', count(*) FILTER (WHERE o.fx_source = 'stripe' AND nullif(o.stripe_balance_tx,'') IS NOT NULL AND o.stripe_fee_eur >= 0),
    'commandes_avec_remboursement', count(*) FILTER (WHERE o.status = 'refunded' OR o.refunded_amount > 0),
    'remboursements_detail_egal_cumul', count(*) FILTER (WHERE o.refunded_amount > 0 AND r.montants_documentes = r.mouvements AND r.ttc = o.refunded_amount),
    'remboursements_stripe_refs_uniques_egales_cumul', count(*) FILTER (WHERE o.refunded_amount > 0 AND r.mouvements_stripe = r.mouvements AND r.montants_documentes = r.mouvements AND r.ttc = o.refunded_amount),
    'remboursements_justifies_balance_stripe', count(*) FILTER (WHERE o.refunded_amount > 0 AND r.mouvements_balance = r.mouvements AND r.mouvements_stripe = r.mouvements AND r.montants_documentes = r.mouvements AND r.ttc = o.refunded_amount),
    'remboursements_avoirs_odoo_egaux_cumul_eur', count(*) FILTER (WHERE o.currency = 'EUR' AND o.refunded_amount > 0 AND a.ttc_eur = o.refunded_amount),
    'remboursements_contrepassations_egales_cumul', count(*) FILTER (WHERE o.refunded_amount > 0 AND c.montant_devise = o.refunded_amount),
    'remboursements_contrepassations_egales_et_rapprochees_banque', count(*) FILTER (WHERE o.refunded_amount > 0 AND c.montant_devise = o.refunded_amount AND c.toutes_rapprochees_banque),
    'remboursements_avec_reecriture', count(*) FILTER (WHERE r.mouvements_reecrits > 0),
    'commandes_avec_retour_stock', count(*) FILTER (WHERE EXISTS (
      SELECT FROM public.stock_movements m WHERE m.order_id = o.id AND m.reason = 'order_restock' AND m.delta > 0
    ))
  ) FROM commandes_tracees o LEFT JOIN remboursements r ON r.id = o.id
    LEFT JOIN avoirs_odoo a ON a.order_id = o.id::text
    LEFT JOIN contrepassations c ON c.id = o.id),
  'pieces_clients_odoo', (SELECT jsonb_agg(x ORDER BY x->>'type') FROM (
    SELECT jsonb_build_object('type',type_piece,'pieces',count(*),'commandes',count(DISTINCT order_id),
      'postees',count(*) FILTER (WHERE odoo_etat = 'posted' AND odoo_id IS NOT NULL),
      'ids_postes_distincts',count(DISTINCT odoo_id) FILTER (WHERE odoo_etat = 'posted' AND odoo_id IS NOT NULL),
      'postees_scellees_ttc_egal_journal',count(*) FILTER (WHERE odoo_etat = 'posted' AND odoo_id IS NOT NULL
        AND finalized_at IS NOT NULL AND abs(ttc_eur) = abs(journal_eur))) AS x
    FROM pieces_clients GROUP BY type_piece
  ) pieces),
  'couverture_schema', jsonb_build_object(
    'miroir_fournisseurs', (SELECT count(*) FROM public.odoo_factures_fournisseurs),
    'couts_logistiques_lies_a_une_reception', (SELECT count(*) FROM public.landed_costs c
      JOIN public.receptions r ON r.id = c.reception_id JOIN achats a ON a.achat_id = r.purchase_order_id),
    'snapshots_conversion_presents', to_regclass('public.conversion_order_cost_snapshots') IS NOT NULL,
    'tentatives_conversion_presentes', to_regclass('public.conversion_checkout_attempts') IS NOT NULL,
    'journal_champs_lot_ou_cout', (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public'
      AND table_name = 'stock_movements' AND column_name IN ('lot_id','batch_id','unit_cost_eur','unit_cost','pmp','cost_at_sale'))
  )
) AS rapprochement;
