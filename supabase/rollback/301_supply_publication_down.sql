-- Retour arrière de 301_supply_publication. Les produits ne sont pas
-- touchés : on retire seulement les deux déclencheurs, la fonction et le
-- journal. Le journal est un historique de publication, pas une donnée
-- comptable.
DO $$
BEGIN
  IF to_regclass('supply.disponibilite') IS NOT NULL THEN
    RAISE EXCEPTION 'Défaire 302_supply_disponibilite avant 301_supply_publication';
  END IF;
END $$;

DROP TRIGGER IF EXISTS zz_supply_journal_publication_maj ON public.products;
DROP TRIGGER IF EXISTS zz_supply_journal_publication_creation ON public.products;
DROP FUNCTION IF EXISTS supply.journaliser_publication();
DROP TABLE IF EXISTS supply.journal_publication;
