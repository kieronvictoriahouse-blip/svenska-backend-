import { supabaseAdmin } from '@/lib/supabase';
import { configMcp } from './config';
import { magasinSupabase } from './magasin-supabase';
import { OUTILS } from './outils';
import { creerPont } from './pont';
import type { DependancesServeur } from './serveur';

/* Assemblage de production : base Supabase (schéma mcp), registre complet,
   pont vers les routes existantes. Les tests construisent le leur. */
export function dependancesProduction(): DependancesServeur {
  return { magasin: magasinSupabase, config: configMcp(), outils: OUTILS, db: supabaseAdmin, pontPour: creerPont };
}
