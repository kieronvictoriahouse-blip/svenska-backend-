-- Données synthétiques réservées au cluster local.
UPDATE public.white_label_config
SET site_name = 'Recette fictive Swedish Cravings',
    siret = '00000000000000',
    address = 'Adresse de démonstration, 00000 Recette, FR',
    email = 'facture-recette@example.invalid'
WHERE boutique_code = 'sc';

INSERT INTO public.products (id, name_fr, name_sv, name_en, price, boutique_id, is_active, frais, stock, track_stock)
VALUES ('e1010000-0000-4000-8000-000000000001', 'Crackers de recette', 'Testkex', 'Fixture crackers', 12.20, 'sc', true, false, 8, true);

INSERT INTO public.conversion_checkout_attempts
  (id, boutique_id, is_test, cart_id, cart_revision, request_hash, status, expires_at)
VALUES
  ('e3010000-0000-4000-8000-000000000042', 'sc', true, 'e4010000-0000-4000-8000-000000000042',
   'recette-http', repeat('a',64), 'paid', now() + interval '30 minutes');

INSERT INTO public.orders
  (id, order_number, status, is_test, boutique_id, currency, delivery_mode, lines, subtotal, shipping, total, conversion_attempt_id)
VALUES
  ('e2010000-0000-4000-8000-000000000042', 'RECETTE-HTTP', 'paid', true, 'sc', 'EUR', 'pickup',
   '[{"product_id":"e1010000-0000-4000-8000-000000000001","qty":1,"price":12.20,"variant":null}]',
   12.20, 0, 12.20, 'e3010000-0000-4000-8000-000000000042');
