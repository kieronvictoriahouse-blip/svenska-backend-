-- 119_growth_mie_concurrents_seo.sql — Market Intelligence, mission du
-- titulaire du 7 décembre 2026 (§ 3).
--
-- 1. Liste des concurrents à valider : catégories de produits et livraison
--    en France sur chaque fiche ; nouveaux concurrents français, européens
--    et enseignes suédoises PROPOSÉS (jamais validés ni autorisés ici).
--    Robots.txt lus le 7/12/2026 ; conditions d'utilisation à relire
--    (« a_relire ») sauf mention contraire. Détail : LISTE_CONCURRENTS_A_VALIDER.md.
-- 2. Assortiments concurrents et frais de livraison comparés : deux vues
--    sur les relevés existants (aucune donnée dupliquée).
-- 3. Contrat SEO v1 pour Growth (growth.v_opportunites_seo_v1), lu sur les
--    opportunités MIE déjà détectées : aucune nouvelle collecte.
--
-- Aucune donnée personnelle. Aucune écriture sur public.products.
BEGIN;

-- ─── 1. Fiche concurrent : catégories et livraison en France
ALTER TABLE growth.competitors
  ADD COLUMN IF NOT EXISTS categories text[] NOT NULL DEFAULT '{}'
    CHECK (categories <@ ARRAY['bonbons', 'reglisse', 'chocolat', 'biscuits', 'pain_croquant', 'epicerie_salee',
                               'frais', 'cafe_the', 'boissons', 'coffrets', 'grande_distribution']::text[]),
  ADD COLUMN IF NOT EXISTS livre_en_france text
    CHECK (livre_en_france IS NULL OR livre_en_france IN ('oui', 'a_confirmer', 'non'));

-- Concurrents déjà connus : catégories et livraison, posées une seule fois
-- (une fiche déjà complétée par le titulaire n'est jamais réécrite).
UPDATE growth.competitors SET categories = v.categories
  FROM (VALUES
    ('nordic_temptations', ARRAY['bonbons', 'reglisse', 'chocolat', 'biscuits', 'pain_croquant', 'epicerie_salee', 'frais', 'cafe_the']),
    ('sweets_by_svea',     ARRAY['bonbons', 'reglisse', 'chocolat', 'biscuits', 'pain_croquant', 'epicerie_salee', 'cafe_the']),
    ('onfos',              ARRAY['bonbons', 'chocolat', 'biscuits', 'pain_croquant', 'epicerie_salee', 'cafe_the', 'boissons']),
    ('ikea_fr',            ARRAY['bonbons', 'chocolat', 'biscuits', 'pain_croquant', 'epicerie_salee', 'frais', 'boissons']),
    ('amazon_fr',          ARRAY['bonbons', 'reglisse', 'chocolat', 'epicerie_salee']),
    ('willys',             ARRAY['grande_distribution'])
  ) AS v(code, categories)
 WHERE growth.competitors.boutique_id = 'sc' AND growth.competitors.code = v.code
   AND growth.competitors.categories = '{}';

UPDATE growth.competitors SET livre_en_france = v.livre
  FROM (VALUES ('nordic_temptations', 'oui'), ('sweets_by_svea', 'oui'), ('onfos', 'oui'),
               ('ikea_fr', 'a_confirmer'), ('amazon_fr', 'oui'), ('willys', 'non')) AS v(code, livre)
 WHERE growth.competitors.boutique_id = 'sc' AND growth.competitors.code = v.code
   AND growth.competitors.livre_en_france IS NULL;

-- Nouveaux concurrents proposés : non validés, collecte manuelle.
INSERT INTO growth.competitors (boutique_id, code, nom, url, domaine, pays, role, positionnement, categories, livre_en_france,
                                origine, cgu_verdict, cgu_note, robots_verifie_le, robots_resume, delai_entre_pages_s) VALUES
  -- France
  ('sc', 'karamell', 'Käramell', 'https://www.karamell.fr', 'karamell.fr', 'FR', 'concurrent',
   'Boutique de bonbons et douceurs scandinaves à Paris 9e (rue des Martyrs), avec un site ; vente à distance à confirmer.',
   ARRAY['bonbons', 'reglisse', 'chocolat'], 'a_confirmer', 'liste', 'a_relire',
   'Conditions d''utilisation à relire avant toute collecte automatique.',
   '2026-12-07 12:30+01', 'Pages produit ouvertes à tous les robots ; Crawl-Delay 5 s ; seuls deux robots de référencement bloqués.', 10),
  ('sc', 'candymix', 'CandyMix', 'https://candymix.fr', 'candymix.fr', 'FR', 'concurrent',
   'Bonbons en vrac à composer au poids, dont Bubs et bonbons suédois ; livraison en France.',
   ARRAY['bonbons'], 'oui', 'liste', 'a_relire',
   'Conditions d''utilisation à relire avant toute collecte automatique.',
   '2026-12-07 12:30+01', 'Boutique Shopify : fiches produit ouvertes, recherche et panier fermés.', 10),
  ('sc', 'candyrock', 'CandyRock', 'https://candyrock.fr', 'candyrock.fr', 'FR', 'concurrent',
   'Bonbons suédois en vrac dès 100 g (Bubs) ; expédition en France.',
   ARRAY['bonbons'], 'oui', 'liste', 'a_relire',
   'Conditions d''utilisation à relire avant toute collecte automatique.',
   '2026-12-07 12:30+01', 'Boutique Shopify : fiches produit ouvertes, recherche et panier fermés.', 10),
  ('sc', 'nordic_candy', 'Nordic Candy', 'https://nordic-candy.com', 'nordic-candy.com', 'FR', 'concurrent',
   'Spécialiste des bonbons Bubs (mix, mini) ; livraison partout en France annoncée.',
   ARRAY['bonbons'], 'oui', 'liste', 'a_relire',
   'Conditions d''utilisation et siège à relire avant toute collecte automatique.',
   '2026-12-07 12:30+01', 'Boutique Shopify : collections et fiches produit ouvertes, recherche, tris et filtres fermés.', 10),
  ('sc', 'bonbons_suedois_fr', 'Bonbons Suédois', 'https://bonbonssuedois.fr', 'bonbonssuedois.fr', 'FR', 'concurrent',
   'Vente en ligne de bonbons suédois depuis l''Essonne, sans point de vente.',
   ARRAY['bonbons', 'reglisse'], 'oui', 'liste', 'a_relire',
   'Conditions d''utilisation à relire avant toute collecte automatique.',
   '2026-12-07 12:30+01', 'Boutique Shopify : fiches produit ouvertes, recherche et panier fermés.', 10),
  ('sc', 'espace_bonbon', 'Espace Bonbon', 'https://www.espace-bonbon.fr', 'espace-bonbon.fr', 'FR', 'reference_prix',
   'Confiserie généraliste en ligne avec un rayon « bonbons suédois » : repère de prix sur le vrac.',
   ARRAY['bonbons'], 'oui', 'liste', 'a_relire',
   'Conditions d''utilisation à relire avant toute collecte automatique.',
   '2026-12-07 12:30+01', 'Boutique PrestaShop : fiches produit ouvertes.', 10),
  ('sc', 'svenska_affaren', 'Svenska Affären (Paris)', NULL, NULL, 'FR', 'concurrent',
   'Épicerie fine suédoise à Paris (knäckebröd, Kalles, airelles, réglisse) ; adresse récente à vérifier ; aucune vente en ligne trouvée.',
   ARRAY['bonbons', 'reglisse', 'pain_croquant', 'epicerie_salee', 'frais'], 'non', 'liste', 'manuel_seul',
   'Boutique physique sans site marchand trouvé : relevés en magasin seulement.',
   NULL, NULL, 10),
  -- Europe
  ('sc', 'swedish_food_shop', 'Butik Hemlängtan (Swedish Food Shop)', 'https://swedishfoodshop.com', 'swedishfoodshop.com', 'SE', 'concurrent',
   'Épicerie suédoise en ligne (Borlänge, depuis 2010) : expédie dans 100 pays, envoi réfrigéré possible ; plus de 27 000 commandes revendiquées.',
   ARRAY['bonbons', 'reglisse', 'chocolat', 'biscuits', 'pain_croquant', 'epicerie_salee', 'frais', 'cafe_the'], 'a_confirmer', 'liste', 'a_relire',
   'Conditions d''utilisation à relire avant toute collecte automatique.',
   '2026-12-07 12:30+01', 'Fiches produit ouvertes ; recherche, paramètres d''adresse et catalogue technique fermés.', 10),
  ('sc', 'scandmarkt', 'Scandmarkt', 'https://www.scandmarkt.de', 'scandmarkt.de', 'DE', 'concurrent',
   'Épicerie scandinave allemande en ligne ; livraison en France à confirmer ; avis clients mitigés sur les délais.',
   ARRAY['bonbons', 'reglisse', 'chocolat', 'biscuits', 'pain_croquant', 'epicerie_salee', 'boissons'], 'a_confirmer', 'liste', 'a_relire',
   'Conditions d''utilisation à relire avant toute collecte automatique.',
   '2026-12-07 12:30+01', 'Crawl-delay demandé : 10 à 60 s selon les robots ; le plus long est retenu.', 60),
  ('sc', 'capalus', 'Capalus', 'https://www.capalus.nl', 'capalus.nl', 'NL', 'concurrent',
   'Boissons, bonbons et épicerie de Scandinavie et d''Europe (Pays-Bas) ; livraison en France à confirmer.',
   ARRAY['bonbons', 'chocolat', 'boissons'], 'a_confirmer', 'liste', 'a_relire',
   'Conditions d''utilisation à relire avant toute collecte automatique.',
   '2026-12-07 12:30+01', 'Fiches produit ouvertes ; recherche, panier et filtres fermés.', 10),
  ('sc', 'scandikitchen', 'ScandiKitchen', 'https://www.scandikitchen.co.uk', 'scandikitchen.co.uk', 'GB', 'reference_prix',
   'Épicerie et café nordiques à Londres (plus de 800 produits) ; hors UE : droits et TVA à l''import. Repère d''assortiment.',
   ARRAY['bonbons', 'reglisse', 'chocolat', 'biscuits', 'pain_croquant', 'epicerie_salee', 'frais', 'cafe_the', 'boissons'], 'a_confirmer', 'liste', 'a_relire',
   'Conditions d''utilisation et robots.txt à relire avant toute collecte automatique.',
   NULL, NULL, 10),
  -- Enseignes suédoises (nouveautés et prix en Suède ; les prix d'achat réels restent ceux des tickets, côté Supply)
  ('sc', 'ica', 'ICA', 'https://www.ica.se', 'ica.se', 'SE', 'enseigne_suedoise',
   'Première enseigne alimentaire suédoise : nouveautés et prix en Suède.',
   ARRAY['grande_distribution'], 'non', 'liste', 'manuel_seul',
   'Le site refuse les programmes qui ne sont pas un navigateur (erreur 403 sur robots.txt le 7/12/2026) : relevés à la main seulement.',
   '2026-12-07 12:30+01', 'robots.txt refusé (403) à un programme générique.', 10),
  ('sc', 'coop_se', 'Coop', 'https://www.coop.se', 'coop.se', 'SE', 'enseigne_suedoise',
   'Enseigne suédoise : nouveautés et prix en Suède.',
   ARRAY['grande_distribution'], 'non', 'liste', 'a_relire',
   'Conditions d''utilisation à relire avant toute collecte automatique.',
   '2026-12-07 12:30+01', 'Fiches produit ouvertes ; recherche, filtres et paiement fermés.', 10),
  ('sc', 'hemkop', 'Hemköp', 'https://www.hemkop.se', 'hemkop.se', 'SE', 'enseigne_suedoise',
   'Enseigne suédoise du groupe Axfood (même plateforme que Willys) : nouveautés et prix en Suède.',
   ARRAY['grande_distribution'], 'non', 'liste', 'a_relire',
   'Conditions d''utilisation à relire avant toute collecte automatique.',
   '2026-12-07 12:30+01', 'Crawl-delay 10 s demandé.', 10),
  ('sc', 'mathem', 'Mathem', 'https://www.mathem.se', 'mathem.se', 'SE', 'enseigne_suedoise',
   'Supermarché en ligne suédois : nouveautés et prix en Suède.',
   ARRAY['grande_distribution'], 'non', 'liste', 'a_relire',
   'Conditions d''utilisation à relire. Leur politique exige un robot nommé avec « bot » et un contact : l''identité actuelle de la veille (MIE-Veille) devrait être adaptée avant toute collecte automatique.',
   '2026-12-07 12:30+01', 'Robots admis s''ils s''identifient (« bot » + contact) ; panier, filtres et paiement fermés.', 10)
ON CONFLICT DO NOTHING;

-- ─── 2a. Assortiments concurrents (90 derniers jours, dernier relevé par produit)
CREATE OR REPLACE VIEW growth.v_concurrence_assortiment_v1 WITH (security_invoker = true) AS
SELECT c.boutique_id,
       c.code                                                                   AS competitor_code,
       c.nom                                                                    AS competitor_nom,
       c.pays, c.role, c.valide, c.actif, c.categories,
       count(d.sujet_cle)::integer                                              AS references_90j,
       (count(d.sujet_cle) FILTER (WHERE d.product_id IS NOT NULL))::integer     AS en_commun,
       (count(d.sujet_cle) FILTER (WHERE d.product_id IS NULL))::integer         AS absents_ici,
       (count(d.sujet_cle) FILTER (WHERE d.nouveaute))::integer                  AS nouveautes,
       (count(d.sujet_cle) FILTER (WHERE d.disponible = false))::integer         AS en_rupture,
       (count(d.sujet_cle) FILTER (WHERE d.prix_barre_eur IS NOT NULL AND d.prix_eur IS NOT NULL
                                     AND d.prix_eur < d.prix_barre_eur))::integer AS en_promotion,
       max(d.observe_le)                                                        AS derniere_observation,
       1                                                                        AS version_contrat
  FROM growth.competitors c
  LEFT JOIN growth.v_concurrence_derniere d
         ON d.boutique_id = c.boutique_id AND d.competitor_code = c.code AND d.type = 'produit'
        AND d.observe_le >= (now() AT TIME ZONE 'Europe/Paris')::date - 90
 GROUP BY c.boutique_id, c.code, c.nom, c.pays, c.role, c.valide, c.actif, c.categories;
REVOKE ALL ON growth.v_concurrence_assortiment_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_concurrence_assortiment_v1 TO service_role;

-- ─── 2b. Frais de livraison : dernier relevé connu par concurrent
--     (relevé « livraison » ou frais notés sur un relevé produit, le plus récent l'emporte).
CREATE OR REPLACE VIEW growth.v_concurrence_livraison_v1 WITH (security_invoker = true) AS
SELECT c.boutique_id,
       c.code       AS competitor_code,
       c.nom        AS competitor_nom,
       c.pays, c.role, c.valide, c.actif, c.livre_en_france,
       l.frais_livraison_eur, l.seuil_livraison_eur,
       l.observe_le, l.url, l.origine,
       1            AS version_contrat
  FROM growth.competitors c
  LEFT JOIN LATERAL (
    SELECT o.frais_livraison_eur, o.seuil_livraison_eur, o.observe_le, o.url, o.origine
      FROM growth.competitor_observations o
     WHERE o.boutique_id = c.boutique_id AND o.competitor_code = c.code
       AND (o.frais_livraison_eur IS NOT NULL OR o.seuil_livraison_eur IS NOT NULL)
     ORDER BY o.observe_le DESC, (o.type = 'livraison') DESC, o.id DESC
     LIMIT 1
  ) l ON true;
REVOKE ALL ON growth.v_concurrence_livraison_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_concurrence_livraison_v1 TO service_role;

-- ─── 3. Contrat SEO v1 vers Growth : une ligne par (type, sujet, produit).
--     Lu sur les opportunités MIE ouvertes ; casts gardés (valeur illisible → NULL).
CREATE OR REPLACE VIEW growth.v_opportunites_seo_v1 WITH (security_invoker = true) AS
WITH o AS (
  SELECT o.id, o.boutique_id, o.signals, o.confidence, o.detected_at,
         CASE o.type
           WHEN 'mie.seo_position'           THEN 'page_a_ameliorer'
           WHEN 'mie.recherche_sans_produit' THEN 'recherche_sans_produit'
           WHEN 'mie.demande_exprimee'       THEN 'produit_demande_absent'
           WHEN 'mie.contenu'                THEN 'contenu_culturel'
           WHEN 'mie.saison'                 THEN 'saison_a_venir'
           WHEN 'mie.progression'            THEN 'sujet_en_hausse'
         END                                                                     AS type,
         nullif(left(o.signals->>'sujet', 200), '')                              AS sujet,
         CASE WHEN o.signals->'catalogue'->>'product_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN (o.signals->'catalogue'->>'product_id')::uuid END              AS produit_id,
         CASE WHEN o.signals->'demande'->>'centile' ~ '^[0-9]+(\.[0-9]+)?$'
              THEN (o.signals->'demande'->>'centile')::numeric END                AS centile,
         CASE WHEN o.signals->>'verifie_le' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}'
              THEN (o.signals->>'verifie_le')::timestamptz END                    AS verifie_le,
         CASE WHEN o.signals->'saison'->>'date_debut' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
              THEN (o.signals->'saison'->>'date_debut')::date END                 AS saison_debut,
         CASE WHEN o.signals->'saison'->>'date_pic' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
              THEN (o.signals->'saison'->>'date_pic')::date END                   AS saison_fin
    FROM growth.opportunities o
   WHERE o.engine = 'MIE'
     AND o.type IN ('mie.seo_position', 'mie.recherche_sans_produit', 'mie.demande_exprimee',
                    'mie.contenu', 'mie.saison', 'mie.progression')
     AND o.status IN ('new', 'queued')
     AND o.signals ? 'cle'
)
SELECT DISTINCT ON (o.boutique_id, o.type, o.sujet, o.produit_id)
       md5('mie-seo:' || o.id::text)::uuid                                     AS opportunite_id,
       1                                                                        AS version_contrat,
       o.boutique_id,
       o.type,
       o.sujet,
       o.produit_id,
       CASE WHEN p.slug ~ '^[a-z0-9]+(-[a-z0-9]+)*-[0-9a-f]{8}$' AND coalesce(p.is_active, false)
            THEN '/produit/' || p.slug END                                      AS page_cible,
       least(100, greatest(0, round(100 * coalesce(o.centile, o.confidence))))::integer AS score,
       jsonb_build_object(
         'sources',    coalesce(o.signals->'sources', '[]'::jsonb),
         'detecteurs', coalesce(o.signals->'detecteurs', '[]'::jsonb),
         'chiffres',   coalesce(o.signals->'demande'->'par_source', o.signals->'demande', '{}'::jsonb),
         'periode',    coalesce(o.signals->'periode', '{}'::jsonb),
         'saison',     CASE WHEN o.signals ? 'saison' THEN jsonb_build_object(
                         'date_preparation', o.signals->'saison'->'date_preparation',
                         'date_pic',         o.signals->'saison'->'date_pic',
                         'angles',           o.signals->'saison'->'angles') END
       )                                                                        AS preuve,
       o.saison_debut,
       o.saison_fin,
       coalesce(o.verifie_le, o.detected_at)                                    AS detecte_le,
       'mie-seo-1'::text                                                        AS regle_version
  FROM o
  LEFT JOIN public.products p ON p.id = o.produit_id
 WHERE o.type IS NOT NULL AND o.sujet IS NOT NULL
 ORDER BY o.boutique_id, o.type, o.sujet, o.produit_id, coalesce(o.verifie_le, o.detected_at) DESC, o.id;
REVOKE ALL ON growth.v_opportunites_seo_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON growth.v_opportunites_seo_v1 TO service_role;

COMMIT;
