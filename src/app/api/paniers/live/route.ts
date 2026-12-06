import { NextResponse } from 'next/server';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}

// Les pages encore en cache tolèrent cette réponse. La navigation ne
// produit plus d'instantanés serveur. Le panier fonctionnel reste local.
export function POST() {
  return NextResponse.json({ ok: true }, { headers: CORS });
}
