-- 20261207200000_conversion_quantites_produits.sql — quantité nette et poids
-- brut des produits, une seule méthode pour la fiche, le flux Merchant,
-- Supply et Conversion (décision du titulaire du 07/12/2026).
--
-- « Conserve le poids brut pour les calculs logistiques et les frais de
-- transport. Calcule automatiquement le poids net alimentaire à partir de la
-- composition réelle du pack. N'affiche le prix au kilo que lorsqu'il est
-- pertinent et conforme aux règles applicables. [...] Recalcule
-- automatiquement les poids lorsque la composition d'un pack change. Ne
-- modifie pas manuellement les poids. »
--
-- `weight` (texte saisi) n'est JAMAIS réécrit. La base en déduit, à chaque
-- écriture d'un produit, sept colonnes que personne ne saisit (le
-- déclencheur écrase toute valeur fournie à la main) :
--   quantite_nette / quantite_unite : quantité nette en g ou en ml ;
--     produit simple : lue dans `weight` (« 16x22g » = 352 g, « 3 × 6 × 40 g »
--     = 720 g, « 6 x 33 cl » = 1 980 ml, « 240 g (6 × 40 g) » = 240 g) ;
--     rien si le poids est approximatif (« ≈ 1,1 kg », « environ »,
--     « ca 300 g »), ambigu (« 16 sachets de 22 g ») ou illisible ;
--     lot (bundle_items) : somme des quantités nettes de ses composants ×
--     quantités, jamais son `weight` (poids brut, emballage compris).
--   quantite_origine : 'fiche' (lue dans weight) ou 'composition'.
--   quantite_prix_unitaire : quantité sur laquelle se calcule le prix au
--     kilo (g) ou au litre (ml), NULL quand il ne doit pas s'afficher. Pour
--     une conserve, le poids net égoutté (arrêté du 16/11/1999, art. 4).
--     Un lot de produits différents n'en a pas : un prix au kilo mêlant
--     bonbons, chips et épices ne compare rien. Un lot d'un seul produit
--     (n × le même article) en a un.
--   prix_unitaire_motif : pourquoi il n'y en a pas (NULL quand il y en a un).
--   poids_brut_g / poids_brut_origine : poids pour la logistique (étiquettes,
--     tournées, frais de port) : `weight` lu tel quel, approximatif admis
--     (les ml comptés comme des g) ; un lot sans `weight` prend la somme des
--     poids bruts de ses composants ('composition').
--
-- Recalcul : à chaque INSERT/UPDATE d'un produit (le sien), et pour les lots
-- après tout changement de weight, bundle_items ou tags d'un produit, ou
-- après une suppression (déclencheur d'instruction). Une composition
-- circulaire (box dans une box qui la contient) est détectée, jamais suivie
-- à l'infini. Une erreur de calcul ne bloque jamais l'écriture du produit
-- (stock, paiement) : les valeurs précédentes restent, un avertissement part.
--
-- Effets de bord vérifiés : masquer_ruptures (BEFORE UPDATE OF stock) et le
-- journal de publication Supply (is_active, masque-rupture) ne se
-- déclenchent pas ; le remplissage initial ne touche pas `updated_at`.
--
-- Droits : comme le veut 055, les nouvelles colonnes restent invisibles à
-- anon et authenticated ; la vitrine les reçoit par /api/products (clé de
-- service). Les fonctions ne sont exécutables que par service_role.
BEGIN;

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS quantite_nette numeric,
  ADD COLUMN IF NOT EXISTS quantite_unite text,
  ADD COLUMN IF NOT EXISTS quantite_origine text,
  ADD COLUMN IF NOT EXISTS quantite_prix_unitaire numeric,
  ADD COLUMN IF NOT EXISTS prix_unitaire_motif text,
  ADD COLUMN IF NOT EXISTS poids_brut_g numeric,
  ADD COLUMN IF NOT EXISTS poids_brut_origine text;

-- Valeurs énumérées seulement : un contrôle numérique raté bloquerait une
-- écriture de stock. Les montants sont garantis par le calcul (tests).
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_quantite_unite_check;
ALTER TABLE public.products ADD CONSTRAINT products_quantite_unite_check
  CHECK (quantite_unite IS NULL OR quantite_unite IN ('g', 'ml'));
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_quantite_origine_check;
ALTER TABLE public.products ADD CONSTRAINT products_quantite_origine_check
  CHECK (quantite_origine IS NULL OR quantite_origine IN ('fiche', 'composition'));
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_prix_unitaire_motif_check;
ALTER TABLE public.products ADD CONSTRAINT products_prix_unitaire_motif_check
  CHECK (prix_unitaire_motif IS NULL OR prix_unitaire_motif IN (
    'sans_poids', 'illisible', 'ambigu', 'approximatif', 'lot_heterogene', 'lot_sans_composition',
    'composant_absent', 'composant_sans_quantite', 'composition_circulaire'));
ALTER TABLE public.products DROP CONSTRAINT IF EXISTS products_poids_brut_origine_check;
ALTER TABLE public.products ADD CONSTRAINT products_poids_brut_origine_check
  CHECK (poids_brut_origine IS NULL OR poids_brut_origine IN ('fiche', 'composition'));

COMMENT ON COLUMN public.products.quantite_nette IS
  'Calculée par la base (20261207200000), jamais saisie : quantité nette en quantite_unite. Lot : somme de ses composants.';
COMMENT ON COLUMN public.products.quantite_unite IS 'Calculée : g ou ml.';
COMMENT ON COLUMN public.products.quantite_origine IS 'Calculée : fiche (weight) ou composition (bundle_items).';
COMMENT ON COLUMN public.products.quantite_prix_unitaire IS
  'Calculée : quantité du prix au kilo (g) ou au litre (ml), égouttée pour une conserve. NULL = pas de prix à l''unité (voir prix_unitaire_motif).';
COMMENT ON COLUMN public.products.prix_unitaire_motif IS 'Calculée : pourquoi quantite_prix_unitaire est NULL.';
COMMENT ON COLUMN public.products.poids_brut_g IS
  'Calculé : poids logistique en g (weight lu tel quel ; lot sans weight : somme de ses composants). Étiquettes, tournées, port.';
COMMENT ON COLUMN public.products.poids_brut_origine IS 'Calculé : fiche (weight) ou composition (bundle_items).';

/* ─── Lecture d'un texte de poids ─────────────────────────────────
   brute    : première quantité, TOUS ses multiplicateurs compris, avant
              comme après (« 16x22g », « 3 × 6 × 40 g » = 720 g, « 4 st ×
              50 g », « 40 g × 6 × 3 ») ; approximative admise ; NULL si
              illisible ou ambiguë.
   nette    : brute, sauf poids approximatif (NULL).
   egouttee : poids net égoutté en g s'il est indiqué (« 125 g (79 g
              égoutté) », « égoutté : 79 g, 125 g »). Le poids net (brute)
              se lit hors de cette mention ; sans autre poids : illisible.
   motif    : sans_poids, illisible, ambigu ou approximatif quand nette est
              NULL. « Ambigu » : un nombre de pièces (≥ 2) précède le poids
              sans multiplicateur (« 16 sachets de 22 g », « 6-pack 40 g ») ;
              poids d'une unité ou du lot ? Inconnu : à vérifier, plutôt
              qu'un prix au kilo 16 fois trop haut (contre-audit Supply R2).
              Une addition (« 2 x 150 g + 1 x 100 g ») l'est aussi (N3),
              sauf « + pant » (consigne suédoise, ignorée). Un lot avec un
              poids égoutté (« 3 x 125 g (79 g égoutté) ») garde nette et
              brute mais reçoit « ambigu » : égoutté par boîte ou pour le
              lot ? Pas de prix à l'unité (N4).
   Règles partagées avec lireQuantite (veille, textes des concurrents) :
   tests/growth/quantites-produits-sql.test.mjs les compare, avec les cas
   du lecteur logistique de Supply (poidsNetGrammes). */
CREATE OR REPLACE FUNCTION public.quantite_lue(texte text,
  OUT nette numeric, OUT unite text, OUT egouttee numeric, OUT brute numeric, OUT motif text)
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE
SET search_path = ''
AS $$
DECLARE
  nombre constant text := '(\d+(?:\.\d+)?)';
  unites constant text := '(kg|grammes|gramme|gramm|gram|gr|g|ml|cl|dl|litres|litre|liter|l)';
  pieces constant text := '(?:pack|stk|st|pcs|pièces?|pieces?|sachets?|påsar|bitar|portions?)';
  -- Mention du poids égoutté (« 79 g égoutté », « égoutté : 79 g ») : 1-2 ou 3-4.
  egoutte constant text := nombre || '\s*(kg|g)\s*(?:net\s+)?(?:[ée]goutt|drained|avrunn)'
                           || '|(?:[ée]goutt[ée]?s?|drained|avrunnen(?:\s+vikt)?)\s*:?\s*' || nombre || '\s*(kg|g)(?![a-zà-ÿ])';
  t text;
  s text;
  avant text;
  apres text;
  m text[];
  e text[];
  u text;
  k numeric := 1;
  f text;
BEGIN
  IF texte IS NULL OR btrim(texte) = '' THEN
    motif := 'sans_poids';
    RETURN;
  END IF;
  t := translate(lower(texte), '×*' || chr(160) || chr(8239), 'xx  ');
  t := regexp_replace(t, '(\d),(\d)', '\1.\2', 'g');
  -- « + pant » (consigne suédoise) n'est pas une quantité ajoutée (contre-audit Supply N5).
  t := regexp_replace(t, '\+\s*pant\M', ' ', 'g');

  -- Le poids net se cherche hors de la mention du poids égoutté : dans
  -- « égoutté : 79 g, 125 g », il vaut 125 g (contre-audit Supply N2).
  s := regexp_replace(t, egoutte, ' ', 'g');
  -- 1 : tout, 2 : multiplicateurs avant, 3 : nombre, 4 : unité, 5 : multiplicateurs après.
  m := regexp_match(s, '(((?:(?<![\d.])\d{1,3}\s*' || pieces || '?\.?\s*x\s*)*)' || nombre || '\s*' || unites
                       || '(?![a-zà-ÿ])((?:\s*x\s*\d{1,3}(?![\d.]))*))');
  IF m IS NULL THEN
    motif := 'illisible';
    RETURN;
  END IF;
  avant := substr(s, 1, strpos(s, m[1]) - 1);
  apres := substr(s, strpos(s, m[1]) + length(m[1]));
  -- Ambigu : un nombre de pièces avant le poids sans multiplicateur lisible,
  -- ou une addition (« 2 x 150 g + 1 x 100 g », « 500 g + 20 % offert ») :
  -- à vérifier plutôt qu'un total faux (contre-audit Supply R2, N3).
  IF avant ~ ('(?:^|[^\d.])(?:[2-9]|\d{2,3})\s*-?\s*(?:' || pieces || '|x)(?![a-zà-ÿ])')
     OR avant ~ '\+\s*$' OR apres ~ '^\s*\+' THEN
    motif := 'ambigu';
    RETURN;
  END IF;
  FOR f IN SELECT x[1] FROM regexp_matches(coalesce(m[2], '') || ' ' || coalesce(m[5], ''), '(\d+)', 'g') AS x LOOP
    k := k * f::numeric;
  END LOOP;
  u := m[4];
  unite := CASE WHEN u IN ('ml', 'cl', 'dl', 'l', 'litre', 'litres', 'liter') THEN 'ml' ELSE 'g' END;
  brute := round(m[3]::numeric * k * CASE u WHEN 'kg' THEN 1000 WHEN 'cl' THEN 10 WHEN 'dl' THEN 100
                                            WHEN 'l' THEN 1000 WHEN 'litre' THEN 1000 WHEN 'litres' THEN 1000
                                            WHEN 'liter' THEN 1000 ELSE 1 END, 1);
  IF k < 1 OR brute <= 0 OR brute > 100000 THEN
    brute := NULL;
    unite := NULL;
    motif := 'illisible';
    RETURN;
  END IF;
  IF t ~ '(≈|~|\menviron\M|\mapprox|\mca\.?\s*\d|\mcirka\M|\mungef[aä]r)' THEN
    motif := 'approximatif';
    RETURN;
  END IF;
  nette := brute;
  IF unite = 'g' THEN
    e := regexp_match(t, egoutte);
    IF e IS NOT NULL THEN
      egouttee := round(coalesce(e[1], e[3])::numeric * CASE coalesce(e[2], e[4]) WHEN 'kg' THEN 1000 ELSE 1 END, 1);
      IF egouttee <= 0 OR egouttee > nette THEN
        egouttee := NULL;
      END IF;
      -- Lot (multiplicateur) avec un poids égoutté : par boîte ou pour le lot ?
      -- Inconnu : pas de prix à l'unité, plutôt qu'un prix au kilo 3 fois trop
      -- haut ; poids net et brut gardés (contre-audit Supply N4).
      IF egouttee IS NOT NULL AND k > 1 THEN
        egouttee := NULL;
        motif := 'ambigu';
      END IF;
    END IF;
  END IF;
END $$;

/* ─── Quantités d'un produit (simple ou lot) ──────────────────────
   Un lot se lit dans bundle_items (règles de src/lib/lots.ts : product_id,
   qty entière > 0, composants regroupés). Un composant qui est lui-même un
   lot est calculé de la même façon ; p_chemin arrête une composition
   circulaire. */
CREATE OR REPLACE FUNCTION public.produit_quantites(p_id uuid, p_weight text, p_tags text[], p_bundle jsonb,
  p_chemin uuid[] DEFAULT '{}',
  OUT quantite_nette numeric, OUT quantite_unite text, OUT quantite_origine text,
  OUT quantite_prix_unitaire numeric, OUT prix_unitaire_motif text,
  OUT poids_brut_g numeric, OUT poids_brut_origine text)
LANGUAGE plpgsql STABLE
SET search_path = ''
AS $$
DECLARE
  q record;
  c record;
  comp record;
  r record;
  nb integer := 0;
  somme numeric := 0;
  unites_vues text[] := '{}';
  net_ok boolean := true;
  motif_net text;
  brut_somme numeric := 0;
  brut_ok boolean := true;
  cycle boolean := false;
  absent boolean := false;
  seul_prix numeric;
  seul_motif text;
BEGIN
  q := public.quantite_lue(p_weight);
  IF q.brute IS NOT NULL THEN
    poids_brut_g := q.brute;
    poids_brut_origine := 'fiche';
  END IF;

  FOR c IN
    SELECT x.pid::uuid AS pid, sum(x.qty)::numeric AS qty
      FROM (SELECT lower(btrim(e->>'product_id')) AS pid,
                   CASE WHEN btrim(e->>'qty') ~ '^-?\d+(\.\d+)?$' THEN trunc((e->>'qty')::numeric) ELSE 0 END AS qty
              FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_bundle) = 'array' THEN p_bundle ELSE '[]'::jsonb END) e
             WHERE jsonb_typeof(e) = 'object') x
     WHERE x.qty > 0 AND x.pid ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
     GROUP BY x.pid
     ORDER BY x.pid
  LOOP
    nb := nb + 1;
    IF c.pid = p_id OR c.pid = ANY (p_chemin) THEN
      cycle := true;
      CONTINUE;
    END IF;
    SELECT p.id, p.weight, p.tags, p.bundle_items INTO comp FROM public.products p WHERE p.id = c.pid;
    IF NOT FOUND THEN
      net_ok := false;
      brut_ok := false;
      absent := true;
      motif_net := coalesce(motif_net, 'composant_absent');
      seul_prix := NULL;
      seul_motif := 'composant_absent';
      CONTINUE;
    END IF;
    r := public.produit_quantites(comp.id, comp.weight, comp.tags, comp.bundle_items, p_chemin || p_id);
    IF r.prix_unitaire_motif = 'composition_circulaire' THEN
      cycle := true;
    END IF;
    IF r.quantite_nette IS NULL THEN
      net_ok := false;
      motif_net := coalesce(motif_net, 'composant_sans_quantite');
    ELSE
      somme := somme + r.quantite_nette * c.qty;
      IF NOT (r.quantite_unite = ANY (unites_vues)) THEN
        unites_vues := unites_vues || r.quantite_unite;
      END IF;
    END IF;
    IF r.poids_brut_g IS NULL THEN
      brut_ok := false;
    ELSE
      brut_somme := brut_somme + r.poids_brut_g * c.qty;
    END IF;
    seul_prix := r.quantite_prix_unitaire * c.qty;
    seul_motif := r.prix_unitaire_motif;
  END LOOP;

  IF nb = 0 THEN
    -- Produit simple, ou lot déclaré (tag box) sans composition lisible.
    IF 'box' = ANY (coalesce(p_tags, '{}')) THEN
      prix_unitaire_motif := 'lot_sans_composition';
      RETURN;
    END IF;
    IF q.nette IS NOT NULL THEN
      quantite_nette := q.nette;
      quantite_unite := q.unite;
      quantite_origine := 'fiche';
      IF q.motif IS NULL THEN
        quantite_prix_unitaire := coalesce(q.egouttee, q.nette);
      ELSE
        prix_unitaire_motif := q.motif; -- poids net connu, base du prix à l'unité incertaine
      END IF;
    ELSE
      prix_unitaire_motif := q.motif;
    END IF;
    RETURN;
  END IF;

  -- Lot : jamais son weight (brut) pour la quantité nette.
  IF cycle THEN
    prix_unitaire_motif := 'composition_circulaire';
    RETURN;
  END IF;
  -- Grammes et millilitres mêlés : pas de total (le poids brut, lui, les additionne).
  IF net_ok AND cardinality(unites_vues) = 1 THEN
    quantite_nette := round(somme, 1);
    quantite_unite := unites_vues[1];
    quantite_origine := 'composition';
  END IF;
  IF poids_brut_g IS NULL AND brut_ok THEN
    poids_brut_g := round(brut_somme, 1);
    poids_brut_origine := 'composition';
  END IF;
  -- Un composant supprimé passe avant « lot hétérogène » : c'est la composition à corriger.
  IF absent THEN
    prix_unitaire_motif := 'composant_absent';
  ELSIF nb >= 2 THEN
    prix_unitaire_motif := 'lot_heterogene';
  ELSIF quantite_nette IS NOT NULL AND seul_prix IS NOT NULL THEN
    quantite_prix_unitaire := round(seul_prix, 1);
  ELSE
    prix_unitaire_motif := coalesce(motif_net, seul_motif, 'composant_sans_quantite');
  END IF;
END $$;

/* ─── Déclencheurs ──────────────────────────────────────────────── */

-- Chaque écriture d'un produit recalcule ses propres colonnes.
CREATE OR REPLACE FUNCTION public.quantites_produit_calculer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  r record;
BEGIN
  BEGIN
    r := public.produit_quantites(NEW.id, NEW.weight, NEW.tags, NEW.bundle_items);
    NEW.quantite_nette := r.quantite_nette;
    NEW.quantite_unite := r.quantite_unite;
    NEW.quantite_origine := r.quantite_origine;
    NEW.quantite_prix_unitaire := r.quantite_prix_unitaire;
    NEW.prix_unitaire_motif := r.prix_unitaire_motif;
    NEW.poids_brut_g := r.poids_brut_g;
    NEW.poids_brut_origine := r.poids_brut_origine;
  EXCEPTION WHEN OTHERS THEN
    -- Le calcul est secondaire : il ne bloque jamais la boutique. Les
    -- valeurs précédentes restent (rien à l'insertion).
    RAISE WARNING 'public.quantites_produit_calculer : %', SQLERRM;
    IF TG_OP = 'UPDATE' THEN
      NEW.quantite_nette := OLD.quantite_nette;
      NEW.quantite_unite := OLD.quantite_unite;
      NEW.quantite_origine := OLD.quantite_origine;
      NEW.quantite_prix_unitaire := OLD.quantite_prix_unitaire;
      NEW.prix_unitaire_motif := OLD.prix_unitaire_motif;
      NEW.poids_brut_g := OLD.poids_brut_g;
      NEW.poids_brut_origine := OLD.poids_brut_origine;
    ELSE
      NEW.quantite_nette := NULL;
      NEW.quantite_unite := NULL;
      NEW.quantite_origine := NULL;
      NEW.quantite_prix_unitaire := NULL;
      NEW.prix_unitaire_motif := NULL;
      NEW.poids_brut_g := NULL;
      NEW.poids_brut_origine := NULL;
    END IF;
  END;
  RETURN NEW;
END $$;

-- Après un changement de poids, de composition ou de tags (ou une
-- suppression), les lots dont le résultat change sont réécrits ; leur
-- propre déclencheur recalcule. Cette réécriture ne touche ni weight, ni
-- bundle_items, ni tags : elle ne relance pas ce déclencheur-ci.
CREATE OR REPLACE FUNCTION public.quantites_lots_rafraichir()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  BEGIN
    UPDATE public.products l
       SET quantite_nette = l.quantite_nette
     WHERE jsonb_typeof(l.bundle_items) = 'array'
       AND jsonb_array_length(l.bundle_items) > 0
       AND (SELECT ROW(r.quantite_nette, r.quantite_unite, r.quantite_origine, r.quantite_prix_unitaire,
                       r.prix_unitaire_motif, r.poids_brut_g, r.poids_brut_origine)
              FROM public.produit_quantites(l.id, l.weight, l.tags, l.bundle_items) r)
           IS DISTINCT FROM ROW(l.quantite_nette, l.quantite_unite, l.quantite_origine, l.quantite_prix_unitaire,
                                l.prix_unitaire_motif, l.poids_brut_g, l.poids_brut_origine);
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'public.quantites_lots_rafraichir : %', SQLERRM;
  END;
  RETURN NULL;
END $$;

REVOKE ALL ON FUNCTION public.quantite_lue(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.produit_quantites(uuid, text, text[], jsonb, uuid[]) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.quantites_produit_calculer() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.quantites_lots_rafraichir() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quantite_lue(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.produit_quantites(uuid, text, text[], jsonb, uuid[]) TO service_role;

DROP TRIGGER IF EXISTS quantites_produit ON public.products;
CREATE TRIGGER quantites_produit
  BEFORE INSERT OR UPDATE ON public.products
  FOR EACH ROW
  EXECUTE FUNCTION public.quantites_produit_calculer();

DROP TRIGGER IF EXISTS quantites_lots ON public.products;
CREATE TRIGGER quantites_lots
  AFTER INSERT OR DELETE OR UPDATE OF weight, bundle_items, tags ON public.products
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.quantites_lots_rafraichir();

/* ─── Remplissage initial ───────────────────────────────────────────
   Chaque produit est réécrit une fois (son déclencheur calcule). La date
   de modification ne bouge pas : rien n'a changé pour le client. */
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.products'::regclass AND tgname = 'products_updated_at') THEN
    ALTER TABLE public.products DISABLE TRIGGER products_updated_at;
  END IF;
END $$;
UPDATE public.products SET quantite_nette = quantite_nette;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.products'::regclass AND tgname = 'products_updated_at') THEN
    ALTER TABLE public.products ENABLE TRIGGER products_updated_at;
  END IF;
END $$;

COMMIT;
