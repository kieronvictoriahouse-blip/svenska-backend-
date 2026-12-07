-- Quantités des produits : l'unité « grams » est lue (« 100 grams » = 100 g).
--
-- Remarque de Growth au contrôle de production du 7/12 : deux fiches
-- inactives (« 100 grams ») restaient illisibles. Seule la fonction
-- quantite_lue change (unité ajoutée, commentaire du motif précisé) ; le
-- reste de 20261207200000 est inchangé. Les produits dont le résultat
-- change sont recalculés, sans toucher leur date de modification.
-- Retour arrière : supabase/rollback/20261207210000_conversion_quantites_grams_down.sql.

BEGIN;

/* ─── Lecture d'un texte de poids ─────────────────────────────────
   brute    : première quantité, TOUS ses multiplicateurs compris, avant
              comme après (« 16x22g », « 3 × 6 × 40 g » = 720 g, « 4 st ×
              50 g », « 40 g × 6 × 3 ») ; approximative admise ; NULL si
              illisible ou ambiguë.
   nette    : brute, sauf poids approximatif (NULL).
   egouttee : poids net égoutté en g s'il est indiqué (« 125 g (79 g
              égoutté) », « égoutté : 79 g, 125 g »). Le poids net (brute)
              se lit hors de cette mention ; sans autre poids : illisible.
   motif    : NULL quand la base du prix à l'unité est sûre ; sinon
              sans_poids, illisible, ambigu ou approximatif. nette est alors
              NULL, sauf pour un lot avec poids égoutté (N4, ci-dessous).
              « Ambigu » : un nombre de pièces (≥ 2) précède le poids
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
  unites constant text := '(kg|grammes|gramme|gramm|grams|gram|gr|g|ml|cl|dl|litres|litre|liter|l)';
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

REVOKE ALL ON FUNCTION public.quantite_lue(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.quantite_lue(text) TO service_role;

/* ─── Recalcul ──────────────────────────────────────────────────────
   Seuls les produits dont le résultat change sont réécrits (un lot se
   calcule depuis les textes de ses composants : l'ordre n'importe pas).
   Leur déclencheur recalcule ; la date de modification ne bouge pas. */
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.products'::regclass AND tgname = 'products_updated_at') THEN
    ALTER TABLE public.products DISABLE TRIGGER products_updated_at;
  END IF;
END $$;
UPDATE public.products p
   SET quantite_nette = p.quantite_nette
 WHERE (SELECT ROW(r.quantite_nette, r.quantite_unite, r.quantite_origine, r.quantite_prix_unitaire,
                   r.prix_unitaire_motif, r.poids_brut_g, r.poids_brut_origine)
          FROM public.produit_quantites(p.id, p.weight, p.tags, p.bundle_items) r)
       IS DISTINCT FROM ROW(p.quantite_nette, p.quantite_unite, p.quantite_origine, p.quantite_prix_unitaire,
                            p.prix_unitaire_motif, p.poids_brut_g, p.poids_brut_origine);
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.products'::regclass AND tgname = 'products_updated_at') THEN
    ALTER TABLE public.products ENABLE TRIGGER products_updated_at;
  END IF;
END $$;

COMMIT;
