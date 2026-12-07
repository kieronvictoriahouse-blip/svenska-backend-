-- ═══════════════════════════════════════════════════════════════════
-- 314 · Supply · agrégats remontés d'Odoo (mission du titulaire du 7/12, § 5)
--
-- L'abonnement Odoo gratuit n'a pas d'API : la tâche quotidienne du
-- connecteur (odoo-retour-comptabilite) fait déjà le trajet Odoo → back-office.
-- Sur accord du titulaire, elle remonte en plus, par /api/supply/odoo-agregats,
-- des SOMMES seulement :
--   · banque.solde                 solde du journal Banque, et sa date ;
--   · charges:AAAA-MM:compte       total net (débit − crédit) d'un compte 6xx sur un mois ;
--   · achat_reste:numéro           reste dû d'une pièce d'achat (amount_residual).
-- Aucune ligne bancaire, aucun libellé de banque, aucun IBAN, aucun tiers.
-- Le libellé éventuel est celui du compte (« Cotisations sociales »…).
--
-- Écriture par la clé de service seulement ; aucun droit pour anon ni
-- authenticated ; pas de suppression (une nouvelle valeur remplace l'ancienne).
-- ═══════════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF to_regclass('supply.banque_lignes') IS NULL THEN
    RAISE EXCEPTION '314_supply_odoo_agregats : appliquer 312_supply_banque_compta d''abord';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS supply.odoo_agregats (
  boutique_id   text NOT NULL REFERENCES public.boutiques(code),
  cle           text NOT NULL CHECK (cle ~ '^(banque\.solde|charges:[0-9]{4}-(0[1-9]|1[0-2]):6[0-9]{2,7}|achat_reste:[A-Za-z0-9/_.-]{3,40})$'),
  montant_minor bigint NOT NULL CHECK (abs(montant_minor) < 100000000000),
  au            date NOT NULL,
  libelle       text CHECK (libelle IS NULL OR length(libelle) <= 80),
  recu_le       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, cle)
);
-- Un reste dû n'est jamais négatif.
ALTER TABLE supply.odoo_agregats DROP CONSTRAINT IF EXISTS odoo_agregats_reste_positif;
ALTER TABLE supply.odoo_agregats ADD CONSTRAINT odoo_agregats_reste_positif CHECK (cle NOT LIKE 'achat_reste:%' OR montant_minor >= 0);

ALTER TABLE supply.odoo_agregats ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON supply.odoo_agregats FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON supply.odoo_agregats TO service_role;
