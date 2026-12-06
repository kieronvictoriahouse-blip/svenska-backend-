-- Retour arrière de 100_growth_socle.sql : supprime le schéma growth et
-- tout ce qu'il contient. Aucune table du schéma public n'est touchée.
-- À n'exécuter qu'après avoir retiré le cron /api/cron/growth.
DROP SCHEMA IF EXISTS growth CASCADE;
