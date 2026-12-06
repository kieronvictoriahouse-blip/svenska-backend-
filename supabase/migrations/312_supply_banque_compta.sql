-- ═══════════════════════════════════════════════════════════════════
-- 312 · Supply · banque et comptabilité importées (S07, S10)
--
-- 310 et 311 restent réservés et inutilisés (réunis dans 309).
--
-- L'abonnement Odoo gratuit n'a pas d'API, et aucune donnée bancaire
-- brute ne part vers une IA : le titulaire dépose dans le back-office un
-- export CSV (relevé Revolut, lignes de relevé Odoo, lignes d'écritures
-- Odoo). Ces tables gardent ce qui a été LU, pseudonymisé : ni IBAN, ni
-- bénéficiaire, ni nom de personne (« [personne] »), ni partenaire.
-- Aucune écriture n'est jamais renvoyée vers Odoo ou la banque.
-- ═══════════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF to_regclass('supply.hypotheses_fiscales') IS NULL THEN
    RAISE EXCEPTION '312_supply_banque_compta : appliquer 309_supply_direction d''abord';
  END IF;
END $$;

-- Chaque fichier déposé : son empreinte (le même fichier n'est lu qu'une fois), sa période, son résultat.
CREATE TABLE IF NOT EXISTS supply.imports_fichiers (
  id                    bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id           text NOT NULL REFERENCES public.boutiques(code),
  nature                text NOT NULL CHECK (nature IN ('banque', 'compta')),
  format                text NOT NULL CHECK (format IN ('revolut_csv', 'odoo_csv', 'odoo_ecritures_csv')),
  empreinte             text NOT NULL CHECK (empreinte ~ '^[0-9a-f]{64}$'),
  lignes                integer NOT NULL CHECK (lignes >= 0),
  rejets                integer NOT NULL DEFAULT 0 CHECK (rejets >= 0),
  du                    date,
  au                    date,
  solde_ouverture_minor bigint,
  solde_fin_minor       bigint,
  importe_le            timestamptz NOT NULL DEFAULT now(),
  importe_par           text,
  UNIQUE (boutique_id, nature, empreinte)
);

-- S07 / S10 : lignes bancaires lues. Historique : jamais supprimées, mises à jour par ref.
CREATE TABLE IF NOT EXISTS supply.banque_lignes (
  boutique_id      text NOT NULL REFERENCES public.boutiques(code),
  ref              text NOT NULL CHECK (ref ~ '^(rev|odoo):[A-Za-z0-9_.-]{1,80}$'),
  jour             date NOT NULL,
  montant_minor    bigint NOT NULL,
  devise           text NOT NULL DEFAULT 'EUR' CHECK (devise ~ '^[A-Z]{3}$'),
  libelle          text NOT NULL CHECK (length(libelle) <= 200),
  famille          text NOT NULL CHECK (famille ~ '^[a-z_]{3,40}$'),
  regle            text NOT NULL CHECK (length(regle) BETWEEN 2 AND 120),
  rapprochee       boolean,
  solde_apres_minor bigint,
  -- Pièce rattachée par le titulaire (ticket, note de frais), pour les virements à une personne.
  justificatif_ref text CHECK (justificatif_ref IS NULL OR length(justificatif_ref) BETWEEN 2 AND 120),
  import_id        bigint NOT NULL REFERENCES supply.imports_fichiers(id),
  lu_le            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, ref)
);
CREATE INDEX IF NOT EXISTS banque_lignes_jour ON supply.banque_lignes (boutique_id, jour, famille);

-- S10 : lignes d'écritures Odoo lues. Instantané : un nouvel export remplace l'ancien sur sa période.
CREATE TABLE IF NOT EXISTS supply.compta_lignes (
  boutique_id   text NOT NULL REFERENCES public.boutiques(code),
  ref           text NOT NULL CHECK (ref ~ '^ml:[A-Za-z0-9_.-]{1,60}$'),
  piece         text NOT NULL CHECK (length(piece) BETWEEN 1 AND 80),
  jour          date NOT NULL,
  journal       text NOT NULL DEFAULT '',
  compte        text NOT NULL CHECK (compte ~ '^[0-9]{3,8}$'),
  debit_minor   bigint NOT NULL CHECK (debit_minor >= 0),
  credit_minor  bigint NOT NULL CHECK (credit_minor >= 0),
  libelle       text NOT NULL CHECK (length(libelle) <= 200),
  lettrage      text NOT NULL DEFAULT '',
  import_id     bigint NOT NULL REFERENCES supply.imports_fichiers(id),
  PRIMARY KEY (boutique_id, ref)
);
CREATE INDEX IF NOT EXISTS compta_lignes_compte ON supply.compta_lignes (boutique_id, compte, jour);

ALTER TABLE supply.imports_fichiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.banque_lignes    ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.compta_lignes    ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON supply.imports_fichiers, supply.banque_lignes, supply.compta_lignes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON supply.imports_fichiers TO service_role;
GRANT SELECT, INSERT, UPDATE ON supply.banque_lignes TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON supply.compta_lignes TO service_role;
GRANT USAGE ON SEQUENCE supply.imports_fichiers_id_seq TO service_role;
