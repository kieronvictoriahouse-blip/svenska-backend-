import { NextRequest } from 'next/server';
import { configMcp } from '@/lib/mcp/config';
import { decisionConsentement, pageConsentement } from '@/lib/mcp/consentement';
import { magasinSupabase } from '@/lib/mcp/magasin-supabase';

/* Écran de consentement (voir lib/mcp/consentement.ts). */
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  return pageConsentement(req, configMcp());
}

export async function POST(req: NextRequest) {
  return decisionConsentement(req, magasinSupabase, configMcp());
}
