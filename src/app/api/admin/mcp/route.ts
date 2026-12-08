import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';
import { administrateursMcp, etatEcran, operation, type DepsAdmin } from '@/lib/mcp/administration';
import { configMcp } from '@/lib/mcp/config';
import { magasinSupabase } from '@/lib/mcp/magasin-supabase';
import { OUTILS } from '@/lib/mcp/outils';
import { acteurInterne } from '@/lib/mcp/pont-contexte';

/* Paramètres → Assistants IA / MCP. Compte admin du back-office requis ;
   jamais joignable par un assistant (le pont MCP est refusé ici). */

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const ENTETES = { 'Cache-Control': 'private, no-store' };

function deps(): DepsAdmin {
  return { magasin: magasinSupabase, config: configMcp(), mcp: supabaseAdmin.schema('mcp'), auth: supabaseAdmin.auth, db: supabaseAdmin, outils: OUTILS, administrateurs: administrateursMcp() };
}

async function utilisateur(req: NextRequest) {
  if (acteurInterne(req)) return null;
  return requireAuth(req);
}

export async function GET(req: NextRequest) {
  const user = await utilisateur(req);
  if (!user) return NextResponse.json({ error: 'Non autorisé' }, { status: 401, headers: ENTETES });
  try {
    return NextResponse.json(await etatEcran(user, deps()), { headers: ENTETES });
  } catch (e: any) {
    // Schéma mcp absent (migration 500 non appliquée) : l'écran le dit.
    return NextResponse.json({ error: String(e?.message || e), migration: '500_mcp_socle' }, { status: 503, headers: ENTETES });
  }
}

export async function POST(req: NextRequest) {
  const user = await utilisateur(req);
  if (!user) return NextResponse.json({ error: 'Non autorisé' }, { status: 401, headers: ENTETES });
  let corps: any;
  try { corps = await req.json(); } catch { return NextResponse.json({ erreur: 'JSON invalide' }, { status: 400, headers: ENTETES }); }
  try {
    const r = await operation(user, corps, deps());
    return NextResponse.json(r.json, { status: r.status, headers: ENTETES });
  } catch (e: any) {
    return NextResponse.json({ erreur: String(e?.message || e) }, { status: 500, headers: ENTETES });
  }
}
