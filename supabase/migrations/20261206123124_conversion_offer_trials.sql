-- Affectations et engagements de recette. Aucun identifiant opérationnel et aucun pilote aux valeurs implicites.
CREATE SCHEMA conversion_experiments;
REVOKE ALL ON SCHEMA conversion_experiments FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA conversion_experiments TO service_role;

CREATE TABLE conversion_experiments.offer_trials (
  boutique_id text NOT NULL CHECK (boutique_id ~ '^[a-z]{2,8}$'),
  version text NOT NULL CHECK (version ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$'),
  devise text NOT NULL CHECK (devise ~ '^[A-Z]{3}$'),
  actif boolean NOT NULL DEFAULT false,
  debut timestamptz NOT NULL,
  fin timestamptz NOT NULL CHECK (fin > debut AND fin <= debut + interval '31 days'),
  part_temoin_pb integer NOT NULL CHECK (part_temoin_pb BETWEEN 1 AND 9999),
  plancher_minor integer NOT NULL CHECK (plancher_minor > 0),
  plafond_panier_minor integer NOT NULL DEFAULT 0 CHECK (plafond_panier_minor >= 0),
  budget_periode_minor integer NOT NULL DEFAULT 0 CHECK (budget_periode_minor >= 0),
  quota_reservations integer NOT NULL DEFAULT 0 CHECK (quota_reservations >= 0),
  PRIMARY KEY (boutique_id, version)
);

CREATE UNIQUE INDEX offer_trials_one_active
  ON conversion_experiments.offer_trials (boutique_id) WHERE actif;

CREATE TABLE conversion_experiments.offer_assignments (
  boutique_id text NOT NULL,
  version text NOT NULL,
  jeton_hash text NOT NULL CHECK (jeton_hash ~ '^[0-9a-f]{64}$'),
  panier_hash text CHECK (panier_hash ~ '^[0-9a-f]{64}$'),
  bras text NOT NULL CHECK (bras IN ('temoin', 'traitement')),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (boutique_id, version, jeton_hash),
  FOREIGN KEY (boutique_id, version) REFERENCES conversion_experiments.offer_trials (boutique_id, version)
);
CREATE UNIQUE INDEX offer_assignment_par_panier
  ON conversion_experiments.offer_assignments (boutique_id, version, panier_hash)
  WHERE panier_hash IS NOT NULL;

CREATE TABLE conversion_experiments.offer_reservations (
  id uuid PRIMARY KEY,
  boutique_id text NOT NULL,
  version text NOT NULL,
  jeton_hash text NOT NULL,
  offre_id text NOT NULL CHECK (offre_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$'),
  montant_minor integer NOT NULL CHECK (montant_minor > 0),
  contribution_basse_minor integer NOT NULL CHECK (contribution_basse_minor > 0),
  etat text NOT NULL DEFAULT 'reserved' CHECK (etat IN ('reserved', 'consumed', 'released')),
  reserved_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  checkout_scope_hash text CHECK (checkout_scope_hash ~ '^[0-9a-f]{64}$'),
  checkout_attempt_hash text CHECK (checkout_attempt_hash ~ '^[0-9a-f]{64}$'),
  FOREIGN KEY (boutique_id, version, jeton_hash)
    REFERENCES conversion_experiments.offer_assignments (boutique_id, version, jeton_hash)
);

CREATE INDEX offer_reservations_assignment
  ON conversion_experiments.offer_reservations (boutique_id, version, jeton_hash);

-- Une concession monétaire non libérée par panier et par pilote.
CREATE UNIQUE INDEX offer_reservations_one_engagement
  ON conversion_experiments.offer_reservations (boutique_id, version, jeton_hash)
  WHERE etat IN ('reserved', 'consumed');

ALTER TABLE conversion_experiments.offer_trials ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversion_experiments.offer_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE conversion_experiments.offer_reservations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON ALL TABLES IN SCHEMA conversion_experiments FROM PUBLIC, anon, authenticated;
-- SELECT FOR SHARE et FOR UPDATE exigent tous deux le droit UPDATE.
GRANT SELECT, UPDATE ON conversion_experiments.offer_trials TO service_role;
GRANT SELECT, INSERT ON conversion_experiments.offer_assignments TO service_role;
GRANT SELECT, INSERT, UPDATE ON conversion_experiments.offer_reservations TO service_role;

CREATE FUNCTION public.conversion_affecter_offre(
  p_boutique text, p_version text, p_hash text, p_bras text, p_part_temoin_pb integer, p_panier_hash text DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  pilote conversion_experiments.offer_trials%ROWTYPE;
  bras_effectif text;
  instant timestamptz;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$'
     OR (p_panier_hash IS NOT NULL AND p_panier_hash !~ '^[0-9a-f]{64}$')
     OR p_bras IS NULL OR p_bras NOT IN ('temoin', 'traitement') THEN
    RETURN NULL;
  END IF;

  SELECT * INTO pilote FROM conversion_experiments.offer_trials
  WHERE boutique_id = p_boutique AND version = p_version FOR SHARE;
  instant := clock_timestamp();
  IF NOT FOUND OR NOT pilote.actif OR instant < pilote.debut OR instant >= pilote.fin
     OR pilote.part_temoin_pb IS DISTINCT FROM p_part_temoin_pb THEN
    RETURN NULL;
  END IF;

  INSERT INTO conversion_experiments.offer_assignments (boutique_id, version, jeton_hash, bras, panier_hash)
  VALUES (p_boutique, p_version, p_hash, p_bras, p_panier_hash) ON CONFLICT DO NOTHING;

  SELECT bras INTO bras_effectif FROM conversion_experiments.offer_assignments
  WHERE boutique_id = p_boutique AND version = p_version AND jeton_hash = p_hash AND panier_hash IS NOT DISTINCT FROM p_panier_hash;
  RETURN bras_effectif;
END;
$$;

CREATE FUNCTION public.conversion_bras_par_panier(p_boutique text, p_version text, p_hashes text[])
RETURNS TABLE (panier_hash text, bras text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT a.panier_hash, a.bras FROM conversion_experiments.offer_assignments a
  WHERE a.boutique_id = p_boutique AND a.version = p_version
    AND cardinality(p_hashes) <= 500 AND a.panier_hash = ANY(p_hashes);
$$;

CREATE FUNCTION public.conversion_reserver_offre(
  p_boutique text, p_version text, p_hash text, p_reservation uuid, p_offre text,
  p_devise text, p_montant_minor integer, p_contribution_minor integer, p_liaison_hash text DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  pilote conversion_experiments.offer_trials%ROWTYPE;
  precedente conversion_experiments.offer_reservations%ROWTYPE;
  instant timestamptz;
  quantite bigint;
  total_minor bigint;
BEGIN
  IF p_reservation IS NULL OR p_montant_minor IS NULL OR p_montant_minor <= 0
     OR p_contribution_minor IS NULL OR p_contribution_minor <= 0 OR p_devise IS NULL
     OR (p_liaison_hash IS NOT NULL AND p_liaison_hash !~ '^[0-9a-f]{64}$')
     OR p_offre IS NULL OR p_offre !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$' THEN
    RETURN 'invalide';
  END IF;

  -- Un verrou de ligne par version arbitre le dernier quota et le dernier centime.
  SELECT * INTO pilote FROM conversion_experiments.offer_trials
  WHERE boutique_id = p_boutique AND version = p_version FOR UPDATE;
  IF NOT FOUND OR pilote.devise <> p_devise THEN RETURN 'hors_pilote'; END IF;
  instant := clock_timestamp();

  SELECT * INTO precedente FROM conversion_experiments.offer_reservations WHERE id = p_reservation;
  IF FOUND THEN
    IF precedente.boutique_id = p_boutique AND precedente.version = p_version
       AND precedente.jeton_hash = p_hash AND precedente.offre_id = p_offre
       AND precedente.montant_minor = p_montant_minor
       AND precedente.contribution_basse_minor = p_contribution_minor
       AND precedente.checkout_scope_hash IS NOT DISTINCT FROM p_liaison_hash THEN
      IF precedente.etat = 'reserved' AND (NOT pilote.actif OR instant < pilote.debut OR instant >= pilote.fin) THEN
        RETURN 'hors_pilote';
      END IF;
      RETURN precedente.etat;
    END IF;
    RETURN 'conflit';
  END IF;

  IF NOT pilote.actif OR instant < pilote.debut OR instant >= pilote.fin THEN RETURN 'hors_pilote'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM conversion_experiments.offer_assignments
    WHERE boutique_id = p_boutique AND version = p_version AND jeton_hash = p_hash AND bras = 'traitement'
  ) THEN RETURN 'hors_traitement'; END IF;
  IF p_contribution_minor < pilote.plancher_minor THEN RETURN 'plancher'; END IF;
  IF p_montant_minor > pilote.plafond_panier_minor THEN RETURN 'plafond_panier'; END IF;

  IF EXISTS (
    SELECT 1 FROM conversion_experiments.offer_reservations
    WHERE boutique_id = p_boutique AND version = p_version AND jeton_hash = p_hash
      AND etat IN ('reserved', 'consumed')
  ) THEN RETURN 'panier_engage'; END IF;

  SELECT count(*), coalesce(sum(montant_minor), 0) INTO quantite, total_minor
  FROM conversion_experiments.offer_reservations
  WHERE boutique_id = p_boutique AND version = p_version AND etat IN ('reserved', 'consumed');

  IF quantite >= pilote.quota_reservations THEN RETURN 'quota'; END IF;
  IF p_montant_minor > pilote.budget_periode_minor - total_minor THEN RETURN 'budget'; END IF;

  INSERT INTO conversion_experiments.offer_reservations
    (id, boutique_id, version, jeton_hash, offre_id, montant_minor, contribution_basse_minor, checkout_scope_hash)
  VALUES (p_reservation, p_boutique, p_version, p_hash, p_offre, p_montant_minor, p_contribution_minor, p_liaison_hash)
  ON CONFLICT (id) DO NOTHING;
  IF NOT FOUND THEN RETURN 'conflit'; END IF;
  RETURN 'reserved';
END;
$$;

CREATE FUNCTION public.conversion_clore_reservation_offre(
  p_boutique text, p_version text, p_reservation uuid, p_etat text
) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  etat_initial text;
BEGIN
  IF p_etat IS NULL OR p_etat NOT IN ('consumed', 'released') THEN RETURN 'invalide'; END IF;
  PERFORM 1 FROM conversion_experiments.offer_trials
  WHERE boutique_id = p_boutique AND version = p_version FOR UPDATE;
  IF NOT FOUND THEN RETURN 'introuvable'; END IF;

  SELECT etat INTO etat_initial FROM conversion_experiments.offer_reservations
  WHERE boutique_id = p_boutique AND version = p_version AND id = p_reservation;
  IF NOT FOUND THEN RETURN 'introuvable'; END IF;
  IF etat_initial = p_etat THEN RETURN etat_initial; END IF;
  IF etat_initial <> 'reserved' THEN RETURN 'conflit'; END IF;
  IF EXISTS (
    SELECT 1 FROM conversion_experiments.offer_reservations WHERE id = p_reservation
    AND ((p_etat = 'consumed' AND checkout_scope_hash IS NOT NULL) OR checkout_attempt_hash IS NOT NULL)
  ) THEN RETURN 'paiement_non_verifie'; END IF;

  UPDATE conversion_experiments.offer_reservations SET etat = p_etat, closed_at = clock_timestamp()
  WHERE boutique_id = p_boutique AND version = p_version AND id = p_reservation;
  RETURN p_etat;
END;
$$;

CREATE FUNCTION public.conversion_verifier_reservation_checkout(
  p_boutique text, p_version text, p_devise text, p_reservation uuid,
  p_liaison_hash text, p_attempt_hash text, p_cart uuid, p_attempt uuid,
  p_phase text, p_commande uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  pilote conversion_experiments.offer_trials%ROWTYPE;
  engagement conversion_experiments.offer_reservations%ROWTYPE;
  statut_tentative text;
  commande uuid;
  instant timestamptz;
BEGIN
  IF p_liaison_hash IS NULL OR p_liaison_hash !~ '^[0-9a-f]{64}$'
     OR p_attempt_hash IS NULL OR p_attempt_hash !~ '^[0-9a-f]{64}$'
     OR p_devise IS NULL OR p_cart IS NULL OR p_attempt IS NULL
     OR p_phase IS NULL OR p_phase NOT IN ('lire', 'lier', 'consommer', 'liberer')
     OR (p_phase = 'consommer' AND p_commande IS NULL) THEN
    RETURN jsonb_build_object('code', 'invalide');
  END IF;

  SELECT * INTO pilote FROM conversion_experiments.offer_trials
  WHERE boutique_id = p_boutique AND version = p_version FOR UPDATE;
  IF NOT FOUND OR pilote.devise <> p_devise THEN RETURN jsonb_build_object('code', 'hors_pilote'); END IF;

  SELECT * INTO engagement FROM conversion_experiments.offer_reservations
  WHERE boutique_id = p_boutique AND version = p_version AND id = p_reservation;
  IF NOT FOUND OR engagement.checkout_scope_hash IS DISTINCT FROM p_liaison_hash THEN
    RETURN jsonb_build_object('code', 'introuvable');
  END IF;
  IF engagement.checkout_attempt_hash IS NOT NULL AND engagement.checkout_attempt_hash <> p_attempt_hash THEN
    RETURN jsonb_build_object('code', 'conflit');
  END IF;
  IF engagement.etat = 'released' AND p_phase <> 'liberer' THEN RETURN jsonb_build_object('code', 'introuvable'); END IF;

  instant := clock_timestamp();
  IF engagement.checkout_attempt_hash IS NULL AND (NOT pilote.actif OR instant < pilote.debut OR instant >= pilote.fin) THEN
    RETURN jsonb_build_object('code', 'hors_pilote');
  END IF;

  IF p_phase <> 'lire' OR engagement.checkout_attempt_hash IS NOT NULL THEN
    SELECT status INTO statut_tentative FROM public.conversion_checkout_attempts
    WHERE id = p_attempt AND boutique_id = p_boutique AND cart_id = p_cart AND is_test IS TRUE;
    IF NOT FOUND THEN RETURN jsonb_build_object('code', 'tentative_invalide'); END IF;

    SELECT id INTO commande FROM public.orders
    WHERE conversion_attempt_id = p_attempt AND is_test IS TRUE;

    IF p_phase = 'consommer' THEN
      IF engagement.checkout_attempt_hash IS DISTINCT FROM p_attempt_hash
         OR statut_tentative <> 'paid' OR commande IS DISTINCT FROM p_commande THEN
        RETURN jsonb_build_object('code', 'paiement_non_verifie');
      END IF;
      IF engagement.etat <> 'consumed' THEN
        UPDATE conversion_experiments.offer_reservations SET etat = 'consumed', closed_at = instant
        WHERE id = p_reservation;
      END IF;
      engagement.etat := 'consumed';
    ELSIF p_phase = 'liberer' THEN
      IF engagement.checkout_attempt_hash IS DISTINCT FROM p_attempt_hash
         OR statut_tentative NOT IN ('expired', 'failed') OR engagement.etat = 'consumed' THEN
        RETURN jsonb_build_object('code', 'paiement_non_verifie');
      END IF;
      IF engagement.etat <> 'released' THEN
        UPDATE conversion_experiments.offer_reservations SET etat = 'released', closed_at = instant
        WHERE id = p_reservation;
      END IF;
      engagement.etat := 'released';
    ELSIF p_phase = 'lier' AND engagement.checkout_attempt_hash IS NULL THEN
      IF statut_tentative NOT IN ('creating', 'open') THEN
        RETURN jsonb_build_object('code', 'tentative_invalide');
      END IF;
      UPDATE conversion_experiments.offer_reservations SET checkout_attempt_hash = p_attempt_hash
      WHERE id = p_reservation;
    END IF;
  END IF;

  RETURN jsonb_build_object('etat', engagement.etat, 'remiseMinor', engagement.montant_minor, 'commandeId', commande);
END;
$$;


REVOKE ALL ON FUNCTION
  public.conversion_verifier_reservation_checkout(text, text, text, uuid, text, text, uuid, uuid, text, uuid),
  public.conversion_affecter_offre(text, text, text, text, integer, text),
  public.conversion_bras_par_panier(text, text, text[]),
  public.conversion_reserver_offre(text, text, text, uuid, text, text, integer, integer, text),
  public.conversion_clore_reservation_offre(text, text, uuid, text)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.conversion_verifier_reservation_checkout(text, text, text, uuid, text, text, uuid, uuid, text, uuid),
  public.conversion_affecter_offre(text, text, text, text, integer, text),
  public.conversion_bras_par_panier(text, text, text[]),
  public.conversion_reserver_offre(text, text, text, uuid, text, text, integer, integer, text),
  public.conversion_clore_reservation_offre(text, text, uuid, text)
TO service_role;
