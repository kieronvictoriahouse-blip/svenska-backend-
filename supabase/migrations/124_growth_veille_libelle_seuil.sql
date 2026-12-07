-- ═══════════════════════════════════════════════════════════════════
-- 124 · Growth · veille concurrentielle : libellé du seuil C06
--
-- Depuis 122, mie.veille_c06_lignes_min compte les lignes de vente web à
-- contribution calculable (réelle ou estimée, growth.mie_veille_economie_v2),
-- plus seulement les lignes réalisées. Le libellé du réglage le dit,
-- comme 121 l'a fait pour seo.contribution_lignes_min.
--
-- Aucune donnée modifiée : un commentaire de réglage.
-- ═══════════════════════════════════════════════════════════════════

UPDATE growth.settings
   SET comment = 'Veille : lignes de vente web à contribution calculable (C06, Supply, réelle ou estimée, 90 jours) minimales pour employer la marge C06 ; au-dessous : prix − coût d''achat'
 WHERE boutique_id = 'sc' AND key = 'mie.veille_c06_lignes_min';
