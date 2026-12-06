-- ═══════════════════════════════════════════════════════════════════
-- 303 · Supply · rentabilité, trésorerie, rapprochements, dépenses
-- (S06, S07, S10, S11). Contrat : supply_product_economics_v1.
--
-- Plan : les numéros 304, 305 et 306 étaient prévus séparément. Ils sont
-- réunis ici parce qu'ils forment un seul lot (S-D et S-E) et se défont
-- ensemble. 304 à 306 restent réservés et inutilisés.
--
-- Lecture seule vers Odoo, la banque et Stripe : ces tables gardent ce
-- que Supply a LU ou CALCULÉ, jamais un ordre de paiement.
-- ═══════════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF to_regclass('supply.disponibilite') IS NULL THEN
    RAISE EXCEPTION '303_supply_finance : appliquer 302_supply_disponibilite d''abord';
  END IF;
END $$;

-- S10 : chaque mouvement Stripe lu, et sa catégorie (dérivé, recalculable).
CREATE TABLE IF NOT EXISTS supply.mouvements_stripe (
  boutique_id   text NOT NULL REFERENCES public.boutiques(code),
  mouvement_id  text NOT NULL CHECK (mouvement_id ~ '^[A-Za-z0-9_]{4,80}$'),
  jour          date NOT NULL,
  type_stripe   text NOT NULL,
  categorie     text NOT NULL CHECK (categorie IN ('vente_web', 'vente_caisse', 'test', 'a_verifier', 'remboursement',
                  'versement', 'frais', 'ajustement', 'devise_etrangere')),
  devise        text NOT NULL CHECK (devise ~ '^[A-Z]{3}$'),
  montant_minor bigint NOT NULL,
  frais_minor   bigint NOT NULL DEFAULT 0,
  commande      text,
  facture       text,
  lu_le         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, mouvement_id)
);
CREATE INDEX IF NOT EXISTS mouvements_stripe_jour ON supply.mouvements_stripe (boutique_id, jour, categorie);

-- S06 : économie par ligne de vente (dérivé de calculerContribution, recalculable).
CREATE TABLE IF NOT EXISTS supply.economie_lignes (
  boutique_id         text NOT NULL REFERENCES public.boutiques(code),
  order_id            uuid NOT NULL,
  ligne               integer NOT NULL,
  product_id          uuid,
  jour                date NOT NULL,
  canal               text NOT NULL CHECK (canal IN ('web', 'market', 'unknown')),
  recette_minor       bigint NOT NULL,
  contribution_minor  bigint,
  etat                text NOT NULL CHECK (etat IN ('realized', 'estimated', 'missing')),
  postes_manquants    text[] NOT NULL DEFAULT '{}',
  categorie_id        uuid,
  fournisseur_id      uuid,
  calcule_le          timestamptz NOT NULL DEFAULT now(),
  CHECK ((etat = 'missing') = (contribution_minor IS NULL)),
  PRIMARY KEY (boutique_id, order_id, ligne)
);

-- S07 : instantanés de trésorerie (historique conservé, aucune suppression).
CREATE TABLE IF NOT EXISTS supply.tresorerie_instantanes (
  id                     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id            text NOT NULL REFERENCES public.boutiques(code),
  au                     date NOT NULL,
  disponible_minor       bigint,
  partiel_minor          bigint NOT NULL,
  statut                 text NOT NULL CHECK (statut IN ('reel', 'estime', 'manquant')),
  fiabilite              text NOT NULL CHECK (fiabilite IN ('A', 'B', 'C', 'D', 'M')),
  composantes            jsonb NOT NULL CHECK (jsonb_typeof(composantes) = 'array'),
  manquants              text[] NOT NULL DEFAULT '{}',
  projection             jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(projection) = 'array'),
  calcule_le             timestamptz NOT NULL DEFAULT now(),
  CHECK ((statut = 'manquant') = (disponible_minor IS NULL)),
  UNIQUE (boutique_id, au)
);

-- S07 : flux prévus (certain, probable, pipeline), recalculés chaque jour.
CREATE TABLE IF NOT EXISTS supply.flux_prevus (
  boutique_id   text NOT NULL REFERENCES public.boutiques(code),
  cle           text NOT NULL CHECK (length(cle) BETWEEN 3 AND 120),
  le            date NOT NULL,
  montant_minor bigint NOT NULL,
  certitude     text NOT NULL CHECK (certitude IN ('certain', 'probable', 'pipeline')),
  libelle       text NOT NULL,
  source        text NOT NULL,
  calcule_le    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, cle)
);

-- S11 : dépenses, y compris celles payées à titre personnel (aucune suppression).
CREATE TABLE IF NOT EXISTS supply.depenses (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id   text NOT NULL REFERENCES public.boutiques(code),
  ref           text NOT NULL CHECK (length(ref) BETWEEN 2 AND 120),
  fournisseur   text NOT NULL CHECK (length(fournisseur) BETWEEN 2 AND 120),
  categorie     text NOT NULL CHECK (categorie ~ '^[a-z_]{3,40}$'),
  le            date NOT NULL,
  montant_minor bigint NOT NULL CHECK (montant_minor >= 0),
  devise        text NOT NULL DEFAULT 'EUR' CHECK (devise ~ '^[A-Z]{3}$'),
  paye_par      text NOT NULL CHECK (paye_par IN ('entreprise', 'personnel')),
  source        text NOT NULL,
  justificatif_ref text,
  cree_le       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (boutique_id, ref)
);

ALTER TABLE supply.mouvements_stripe      ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.economie_lignes        ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.tresorerie_instantanes ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.flux_prevus            ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.depenses               ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON supply.mouvements_stripe, supply.economie_lignes, supply.tresorerie_instantanes,
  supply.flux_prevus, supply.depenses FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON supply.mouvements_stripe, supply.economie_lignes, supply.flux_prevus TO service_role;
GRANT SELECT, INSERT, UPDATE ON supply.tresorerie_instantanes, supply.depenses TO service_role;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA supply TO service_role;

CREATE OR REPLACE VIEW supply.v_product_economics_v1 WITH (security_invoker = true) AS
SELECT boutique_id, order_id, ligne, product_id, jour, canal, recette_minor, contribution_minor,
       etat, postes_manquants, categorie_id, fournisseur_id, calcule_le, 1 AS version_contrat
FROM supply.economie_lignes;
REVOKE ALL ON supply.v_product_economics_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON supply.v_product_economics_v1 TO service_role;
