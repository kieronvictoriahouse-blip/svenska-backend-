import { NextRequest } from 'next/server';
import { configMcp } from '@/lib/mcp/config';
import { dependancesProduction } from '@/lib/mcp/production';
import { refuserMethode, traiterOptions, traiterPost } from '@/lib/mcp/serveur';

/* Point d'entrée MCP (Streamable HTTP, sans session). Éteint (404) tant
   que MCP_ACTIF ≠ 1. Voir src/lib/mcp/serveur.ts. */

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  return traiterPost(req, dependancesProduction());
}

export async function GET() {
  return refuserMethode(configMcp());
}

export async function DELETE() {
  return refuserMethode(configMcp());
}

export async function OPTIONS(req: NextRequest) {
  return traiterOptions(req, configMcp());
}
