-- ═══════════════════════════════════════════════════════════════════
-- 122 · Growth · veille concurrentielle : marge C06 « estimée »
--
-- La veille (lot Conversion) lit désormais growth.mie_veille_economie_v2
-- (121) : contribution Supply calculable, réelle OU estimée. Une marge
-- tirée de lignes estimées ne doit pas s'afficher « réelle » : nouvelle
-- origine « estimee_c06 », à côté de « reelle_c06 » (toutes les lignes
-- constatées), « estimee_cout_achat » (prix − coût d'achat) et
-- « inconnue ».
--
-- Aucune donnée modifiée : la contrainte est seulement élargie.
-- ═══════════════════════════════════════════════════════════════════

ALTER TABLE growth.concurrence_positions DROP CONSTRAINT IF EXISTS concurrence_positions_marge_source_check;
ALTER TABLE growth.concurrence_positions ADD CONSTRAINT concurrence_positions_marge_source_check
  CHECK (marge_source IN ('reelle_c06', 'estimee_c06', 'estimee_cout_achat', 'inconnue'));
