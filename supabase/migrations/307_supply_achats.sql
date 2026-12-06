-- ═══════════════════════════════════════════════════════════════════
-- 307 · Supply · achats, fournisseurs, transport, assistant d'achat
-- (S03, S04, S05, S08).
--
-- Plan : 308 (PWA) est réuni ici, car S08 lit et écrit les mêmes listes
-- que S03. 308 reste réservé et inutilisé.
--
-- Une proposition d'achat n'est JAMAIS une commande fournisseur : ses
-- états s'arrêtent à « commandee_manuellement », que seul le titulaire
-- pose.
-- ═══════════════════════════════════════════════════════════════════

DO $$
BEGIN
  IF to_regclass('supply.economie_lignes') IS NULL THEN
    RAISE EXCEPTION '307_supply_achats : appliquer 303_supply_finance d''abord';
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS supply.propositions_achat (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id   text NOT NULL REFERENCES public.boutiques(code),
  calcule_le    timestamptz NOT NULL DEFAULT now(),
  statut        text NOT NULL DEFAULT 'proposee'
                CHECK (statut IN ('proposee', 'attendre', 'budget_inconnu', 'validee_titulaire',
                                  'envoyee_assistant', 'commandee_manuellement', 'abandonnee')),
  budget_minor  bigint,
  depense_minor bigint NOT NULL CHECK (depense_minor >= 0),
  parametres    jsonb NOT NULL CHECK (jsonb_typeof(parametres) = 'object'),
  motif         text,
  decide_par    text,
  decide_le     timestamptz,
  CHECK (budget_minor IS NULL OR depense_minor <= budget_minor)
);

CREATE TABLE IF NOT EXISTS supply.proposition_lignes (
  proposition_id bigint NOT NULL REFERENCES supply.propositions_achat(id),
  product_id     uuid NOT NULL,
  enveloppe      text NOT NULL CHECK (enveloppe IN ('reassort', 'croissance', 'tests')),
  quantite       integer NOT NULL CHECK (quantite > 0),
  cout_minor     bigint,
  marge_attendue_minor bigint,
  prix_max_sek   numeric,
  PRIMARY KEY (proposition_id, product_id)
);

CREATE TABLE IF NOT EXISTS supply.prix_fournisseurs (
  boutique_id     text NOT NULL REFERENCES public.boutiques(code),
  product_id      uuid NOT NULL,
  magasin         text NOT NULL,
  releve_le       date NOT NULL,
  prix_sek        numeric NOT NULL CHECK (prix_sek > 0),
  change_estime   numeric NOT NULL,
  change_realise  numeric,
  source          text NOT NULL CHECK (source IN ('ticket', 'assistant', 'public')),
  source_ref      text NOT NULL,
  PRIMARY KEY (boutique_id, product_id, magasin, releve_le, source_ref)
);

CREATE TABLE IF NOT EXISTS supply.duree_vie_produits (
  boutique_id text NOT NULL REFERENCES public.boutiques(code),
  product_id  uuid NOT NULL,
  jours       integer NOT NULL CHECK (jours > 0),
  source      text NOT NULL,
  verifie_le  date NOT NULL,
  PRIMARY KEY (boutique_id, product_id)
);

CREATE TABLE IF NOT EXISTS supply.tournees (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  boutique_id      text NOT NULL REFERENCES public.boutiques(code),
  le               date NOT NULL,
  valeur_minor     bigint,
  poids_kg         numeric,
  poids_statut     text NOT NULL CHECK (poids_statut IN ('pese', 'estime', 'hypothese', 'manquant')),
  colis            integer,
  km               numeric,
  remuneration_sek numeric,
  transport_minor  bigint,
  proposition_id   bigint REFERENCES supply.propositions_achat(id),
  note             text
);

CREATE TABLE IF NOT EXISTS supply.tarifs_transport (
  boutique_id   text NOT NULL REFERENCES public.boutiques(code),
  transporteur  text NOT NULL,
  tranche       text NOT NULL,
  prix_minor    bigint NOT NULL CHECK (prix_minor >= 0),
  kg_max        numeric,
  source        text NOT NULL,
  valable_du    date NOT NULL,
  valable_au    date,
  PRIMARY KEY (boutique_id, transporteur, tranche, valable_du)
);

-- S08 : personne qui achète en Suède. Minimum de données personnelles.
CREATE TABLE IF NOT EXISTS supply.acheteurs (
  id          text PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{3,64}$'),
  boutique_id text NOT NULL REFERENCES public.boutiques(code),
  prenom      text NOT NULL CHECK (length(prenom) BETWEEN 1 AND 40),
  langue      text NOT NULL DEFAULT 'sv' CHECK (langue IN ('sv', 'fr', 'en')),
  actif       boolean NOT NULL DEFAULT true,
  cree_le     timestamptz NOT NULL DEFAULT now()
);

-- Seule l'EMPREINTE du jeton est conservée : la révocation ne demande pas le secret.
CREATE TABLE IF NOT EXISTS supply.jetons_acheteur (
  empreinte   text PRIMARY KEY CHECK (empreinte ~ '^[0-9a-f]{64}$'),
  acheteur_id text NOT NULL REFERENCES supply.acheteurs(id),
  appareil    text NOT NULL CHECK (appareil ~ '^[A-Za-z0-9-]{3,64}$'),
  emis_le     timestamptz NOT NULL DEFAULT now(),
  expire_le   timestamptz NOT NULL,
  revoque_le  timestamptz,
  CHECK (expire_le <= emis_le + interval '30 days')
);

CREATE TABLE IF NOT EXISTS supply.saisies_terrain (
  cle_client  text PRIMARY KEY CHECK (cle_client ~ '^[A-Za-z0-9_-]{8,64}$'),
  boutique_id text NOT NULL REFERENCES public.boutiques(code),
  acheteur_id text NOT NULL REFERENCES supply.acheteurs(id),
  type        text NOT NULL CHECK (type IN ('prix', 'indisponible', 'nouveaute', 'achat', 'colis', 'kilometrage', 'temps')),
  ean         text CHECK (ean IS NULL OR ean ~ '^[0-9]{8,14}$'),
  product_id  uuid,
  valeur      numeric CHECK (valeur IS NULL OR valeur >= 0),
  unite       text CHECK (unite IS NULL OR unite IN ('sek', 'kg', 'km', 'minutes', 'unites')),
  photo_chemin text,
  saisie_le   timestamptz NOT NULL,
  recue_le    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE supply.propositions_achat ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.proposition_lignes ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.prix_fournisseurs  ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.duree_vie_produits ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.tournees           ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.tarifs_transport   ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.acheteurs          ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.jetons_acheteur    ENABLE ROW LEVEL SECURITY;
ALTER TABLE supply.saisies_terrain    ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON supply.propositions_achat, supply.proposition_lignes, supply.prix_fournisseurs, supply.duree_vie_produits,
  supply.tournees, supply.tarifs_transport, supply.acheteurs, supply.jetons_acheteur, supply.saisies_terrain
  FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON supply.propositions_achat, supply.proposition_lignes, supply.prix_fournisseurs,
  supply.duree_vie_produits, supply.tournees, supply.tarifs_transport, supply.acheteurs, supply.jetons_acheteur,
  supply.saisies_terrain TO service_role;
GRANT USAGE ON ALL SEQUENCES IN SCHEMA supply TO service_role;

-- Grille connue (audit approvisionnement) : FedEx/UBT, 31,70 € le colis de 29 kg.
INSERT INTO supply.tarifs_transport (boutique_id, transporteur, tranche, prix_minor, kg_max, source, valable_du)
SELECT b.code, 'fedex_ubt', 'colis_29kg', 3170, 29, 'SUPPLY_CHAIN_PROFITABILITY_AUDIT.md', DATE '2026-11-01'
FROM public.boutiques b WHERE b.code = 'sc'
ON CONFLICT DO NOTHING;

CREATE OR REPLACE VIEW supply.v_replenishment_v1 WITH (security_invoker = true) AS
SELECT p.boutique_id, p.id AS proposition_id, p.calcule_le, p.statut, p.budget_minor, p.depense_minor,
       l.product_id, l.enveloppe, l.quantite, l.cout_minor, l.marge_attendue_minor, l.prix_max_sek,
       1 AS version_contrat
FROM supply.propositions_achat p
JOIN supply.proposition_lignes l ON l.proposition_id = p.id;
REVOKE ALL ON supply.v_replenishment_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON supply.v_replenishment_v1 TO service_role;
