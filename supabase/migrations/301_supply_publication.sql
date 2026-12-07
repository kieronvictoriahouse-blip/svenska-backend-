-- ═══════════════════════════════════════════════════════════════════
-- 301 · Supply · journal de publication des produits (S01)
--
-- Personne ne sait aujourd'hui quand un produit a été mis en vente ou
-- masqué : il n'existe aucun historique de is_active, ni du tag
-- « masque-rupture ». Sans cet historique, la demande d'un produit masqué
-- est invisible (cas Kalles Kaviar).
--
-- Ce journal enregistre chaque changement de ces deux champs. Il écrit
-- seulement dans supply.journal_publication, jamais dans products.
--
-- Exigences de la revue Growth (6/12) :
--   · déclencheur AFTER, FOR EACH ROW, sans aucune écriture dans products ;
--   · le journal ne peut jamais faire échouer une mise à jour de produit :
--     toute erreur est absorbée ;
--   · boutique_id sur chaque ligne ;
--   · cohabitation avec masquer_ruptures. Celui-ci est posé à la main en
--     production, absent des migrations : BEFORE UPDATE OF stock, il
--     modifie NEW.is_active et NEW.tags.
--
-- Point technique : un déclencheur « AFTER UPDATE OF is_active » ne se
-- déclencherait PAS quand masquer_ruptures change is_active pendant un
-- UPDATE … SET stock. PostgreSQL ne regarde que les colonnes citées dans
-- la commande. On utilise donc AFTER UPDATE sans liste de colonnes, avec
-- une clause WHEN qui compare l'état final (OLD contre NEW).
--
-- Nom préfixé « zz_ » : les déclencheurs AFTER s'exécutent par ordre
-- alphabétique, et celui-ci doit voir l'état final.
-- ═══════════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF to_regclass('supply.faits') IS NULL THEN
    RAISE EXCEPTION '301_supply_publication : appliquer 300_supply_socle d''abord';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS supply.journal_publication (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id   text NOT NULL,
  product_id    uuid NOT NULL,
  evenement     text NOT NULL CHECK (evenement IN ('etat_initial', 'creation', 'changement')),
  actif         boolean,
  masque_rupture boolean NOT NULL,
  stock         numeric,
  le            timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS journal_publication_produit
  ON supply.journal_publication (boutique_id, product_id, le);

ALTER TABLE supply.journal_publication ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON supply.journal_publication FROM PUBLIC, anon, authenticated;
GRANT SELECT ON supply.journal_publication TO service_role;

CREATE OR REPLACE FUNCTION supply.journaliser_publication()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  BEGIN
    INSERT INTO supply.journal_publication (boutique_id, product_id, evenement, actif, masque_rupture, stock)
    VALUES (
      COALESCE(NEW.boutique_id, 'sc'),
      NEW.id,
      CASE WHEN TG_OP = 'INSERT' THEN 'creation' ELSE 'changement' END,
      NEW.is_active,
      -- COALESCE externe : un élément NULL dans tags rend « = ANY » NULL (revue Growth du 7/12).
      COALESCE('masque-rupture' = ANY (COALESCE(NEW.tags, '{}'::text[])), false),
      NEW.stock
    );
  EXCEPTION WHEN OTHERS THEN
    -- Le journal est secondaire : il ne bloque jamais la boutique.
    RAISE WARNING 'supply.journaliser_publication : %', SQLERRM;
  END;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION supply.journaliser_publication() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS zz_supply_journal_publication_maj ON public.products;
CREATE TRIGGER zz_supply_journal_publication_maj
  AFTER UPDATE ON public.products
  FOR EACH ROW
  WHEN (OLD.is_active IS DISTINCT FROM NEW.is_active
        OR COALESCE('masque-rupture' = ANY (COALESCE(OLD.tags, '{}'::text[])), false)
           IS DISTINCT FROM COALESCE('masque-rupture' = ANY (COALESCE(NEW.tags, '{}'::text[])), false))
  EXECUTE FUNCTION supply.journaliser_publication();

DROP TRIGGER IF EXISTS zz_supply_journal_publication_creation ON public.products;
CREATE TRIGGER zz_supply_journal_publication_creation
  AFTER INSERT ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION supply.journaliser_publication();

-- État connu au moment de l'installation : avant cette ligne, la
-- publication reste « inconnue » et S01 l'affiche comme telle.
INSERT INTO supply.journal_publication (boutique_id, product_id, evenement, actif, masque_rupture, stock)
SELECT COALESCE(p.boutique_id, 'sc'), p.id, 'etat_initial', p.is_active,
       COALESCE('masque-rupture' = ANY (COALESCE(p.tags, '{}'::text[])), false), p.stock
FROM public.products p
WHERE NOT EXISTS (
  SELECT 1 FROM supply.journal_publication j
  WHERE j.product_id = p.id AND j.evenement = 'etat_initial'
);
