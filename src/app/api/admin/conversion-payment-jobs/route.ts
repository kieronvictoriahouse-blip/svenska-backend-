import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';
const headers = { 'Cache-Control': 'private, no-store' };
const json = (body: Record<string, unknown>, status = 200) => NextResponse.json(body, { status, headers });
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const EXTERNES = new Set(['confirmation', 'notification', 'etiquette', 'envoi_facture']);

export async function GET(req: NextRequest) {
  if (!await requireAuth(req)) return json({ code: 'UNAUTHORIZED' }, 401);
  const { data, error } = await supabaseAdmin.from('conversion_payment_jobs')
    .select('order_id,status,tries,last_reason,updated_at,orders(order_number)')
    .eq('is_test', process.env.CONVERSION_RECIPE_MODE === '1').eq('status', 'review')
    .order('updated_at', { ascending: false }).limit(50);
  return error ? json({ code: 'PAYMENT_REVIEW_UNAVAILABLE' }, 503) : json({ jobs: data ?? [] });
}

export async function POST(req: NextRequest) {
  if (!await requireAuth(req)) return json({ code: 'UNAUTHORIZED' }, 401);
  const body = await req.json().catch(() => null);
  if (!body || typeof body.orderId !== 'string' || !UUID.test(body.orderId) ||
      typeof body.delivered !== 'boolean' || (body.effect != null && !EXTERNES.has(body.effect))) {
    return json({ code: 'INVALID_PAYMENT_REVIEW' }, 400);
  }
  const { data, error } = await supabaseAdmin.rpc('conversion_resolve_payment_review', {
    p_order: body.orderId, p_test: process.env.CONVERSION_RECIPE_MODE === '1',
    p_effect: body.effect ?? null, p_delivered: body.delivered,
  });
  if (error) return json({ code: 'PAYMENT_REVIEW_UNAVAILABLE' }, 503);
  return data ? json({ ok: true }) : json({ code: 'PAYMENT_REVIEW_MISMATCH' }, 409);
}
