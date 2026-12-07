-- ═══════════════════════════════════════════════════════════════════
-- 121 · Growth · économie par produit : contributions réelles ET estimées
--
-- Constat Supply du 7/12/2026 (§ 3) : l'état « realized » de C06 est
-- inatteignable par construction (un PMP, un taux de cotisations, une
-- répartition comptable restent des estimations). La v1
-- (growth.mie_veille_economie_v1, 118) ne garde que « realized » : elle
-- renvoie 0 ligne même avec des données complètes.
--
-- v2 = même calcul, avec la marge CALCULABLE (contribution non nulle,
-- « realized » ou « estimated »), et le nombre de lignes réellement
-- constatées à part, pour que chaque lecteur l'affiche « estimée » tant
-- qu'elle ne l'est pas. La v1 reste inchangée (contrat de la veille MIE :
-- Conversion passe à la v2 dans son propre lot).
--
-- Aucune table, aucune donnée : une fonction et le libellé d'un réglage.
-- ═══════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION growth.mie_veille_economie_v2(p_boutique text, p_jours integer DEFAULT 90)
RETURNS TABLE (product_id uuid, unites numeric, lignes_c06 integer, lignes_realisees integer,
               recette_minor bigint, contribution_minor bigint)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_depuis date := (now() AT TIME ZONE 'Europe/Paris')::date - greatest(1, least(coalesce(p_jours, 90), 730));
BEGIN
  IF to_regclass('supply.v_product_economics_v1') IS NULL THEN
    RETURN QUERY
      SELECT l.product_id::uuid, sum(l.qty)::numeric, 0, 0, 0::bigint, 0::bigint
        FROM growth.v_order_lines l
       WHERE l.boutique_id = p_boutique AND l.canal = 'web' AND l.jour >= v_depuis
         AND l.product_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
       GROUP BY 1;
  ELSE
    RETURN QUERY EXECUTE $q$
      WITH v AS (
        SELECT l.product_id::uuid AS product_id, sum(l.qty)::numeric AS unites
          FROM growth.v_order_lines l
         WHERE l.boutique_id = $1 AND l.canal = 'web' AND l.jour >= $2
           AND l.product_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
         GROUP BY 1
      ), c AS (
        SELECT e.product_id::text::uuid AS product_id, count(*)::integer AS lignes,
               (count(*) FILTER (WHERE e.etat = 'realized'))::integer AS realisees,
               sum(e.recette_minor)::bigint AS recette, sum(e.contribution_minor)::bigint AS contribution
          FROM supply.v_product_economics_v1 e
         WHERE e.boutique_id = $1 AND e.canal = 'web' AND e.jour >= $2
           AND e.etat IN ('realized', 'estimated')
           AND e.contribution_minor IS NOT NULL AND e.product_id IS NOT NULL
         GROUP BY 1
      )
      SELECT coalesce(v.product_id, c.product_id), coalesce(v.unites, 0), coalesce(c.lignes, 0),
             coalesce(c.realisees, 0), coalesce(c.recette, 0), coalesce(c.contribution, 0)
        FROM v FULL JOIN c ON c.product_id = v.product_id $q$
      USING p_boutique, v_depuis;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION growth.mie_veille_economie_v2(text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION growth.mie_veille_economie_v2(text, integer) TO service_role;

UPDATE growth.settings
   SET comment = 'Lignes de vente web à contribution calculable (Supply, réelle ou estimée, 90 jours) exigées pour chiffrer une valeur ; au-dessous : valeur manquante'
 WHERE boutique_id = 'sc' AND key = 'seo.contribution_lignes_min';
