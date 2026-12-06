import { NextRequest, NextResponse } from 'next/server';
import { logSystemEvent } from '@/lib/system-events';

export const dynamic = 'force-dynamic';
export const maxDuration = 180;

// Cron quotidien : filet de sécurité si un webhook Stripe a été manqué.
// 1) réconcilie les commandes payées + marque les paniers abandonnés,
// 2) synchronise la comptabilité (recettes/achats manquants),
// 3) envoie à Odoo les pièces de la veille (factures, avoirs, tickets),
// 4) puis le relevé Stripe de la veille (journal Stripe d'Odoo).
// Idempotent (les doublons sont bloqués en base).
export async function GET(req: NextRequest) {
  const cronSecret = process.env.CRON_SECRET;
  // Vercel Cron envoie automatiquement "Authorization: Bearer $CRON_SECRET"
  if (cronSecret && req.headers.get('authorization') !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!cronSecret) {
    return NextResponse.json({ error: 'CRON_SECRET non configuré — définir la variable dans Vercel' }, { status: 500 });
  }

  /* Même déploiement que l'appel du cron : son origine. L'ancienne base
     (NEXT_PUBLIC_BACKEND_URL, vide ou ancienne) faisait échouer chaque
     appel en silence — les ventes de caisse du 25/11 n'avaient jamais
     reçu leur recette. */
  const base = req.nextUrl.origin || process.env.NEXT_PUBLIC_BACKEND_URL || '';
  const headers = { 'Content-Type': 'application/json', authorization: `Bearer ${cronSecret}` };

  const call = async (path: string) => {
    try {
      const res = await fetch(`${base}${path}`, { method: 'POST', headers });
      const body = await res.json().catch(() => null);
      const ok = res.ok && body != null && !body.error && body.ok !== false;
      if (!ok) {
        await logSystemEvent({
          source: 'cron-sync', message: `${path} en échec`,
          context: { statutHttp: res.status },
        });
      }
      return { ok, body: body ?? { error: 'Réponse de synchronisation illisible' } };
    } catch {
      await logSystemEvent({ source: 'cron-sync', message: `${path} injoignable` });
      return { ok: false, body: { error: 'Service de synchronisation indisponible' } };
    }
  };

  if (process.env.CONVERSION_RECIPE_MODE === '1') {
    const conversion = await call('/api/cron/conversion');
    return NextResponse.json({ ok: conversion.ok, conversion: conversion.body }, { status: conversion.ok ? 200 : 502 });
  }

  const reconcile = await call('/api/admin/reconcile-orders');
  const accounting = await call('/api/accounting/sync');
  // Après la synchro : les factures qu'elle vient de créer partent aussi.
  const odoo = await call('/api/odoo/envoyer');
  // Puis le relevé Stripe de la veille : Odoo y lettre les paiements.
  const releveStripe = await call('/api/odoo/releve-stripe');

  const conversion = process.env.CONVERSION_PAYMENT_WORKER === '1' || process.env.CONVERSION_CART_RECOVERY_MODE
    ? await call('/api/cron/conversion') : { ok: true, body: null };
  const ok = [reconcile, accounting, odoo, releveStripe, conversion].every((etape) => etape.ok);
  return NextResponse.json({
    ok, ranAt: new Date().toISOString(),
    reconcile: reconcile.body, accounting: accounting.body, odoo: odoo.body, releveStripe: releveStripe.body,
    ...(conversion.body ? { conversion: conversion.body } : {}),
  }, { status: ok ? 200 : 502 });
}
