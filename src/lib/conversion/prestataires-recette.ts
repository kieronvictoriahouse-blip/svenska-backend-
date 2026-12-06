import type { SendOpts } from '@/lib/email-send';

export function destinationRecette(value: string | undefined) {
  if (process.env.CONVERSION_RECIPE_MODE !== '1' || !value) return null;
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || !url.port ||
      url.username || url.password) throw new Error('Collecteur de recette hors bouclage');
  return url;
}

export function optionsStripeRecette() {
  const url = destinationRecette(process.env.CONVERSION_RECIPE_STRIPE_API_URL);
  if (!url) return {};
  if (url.pathname !== '/' || url.search || url.hash) throw new Error('Origine Stripe de recette invalide');
  return { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port), protocol: 'http' as const };
}

export async function collecterCourrielRecette(url: URL, identification: string, opts: SendOpts) {
  const res = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'Idempotency-Key': identification },
    body: JSON.stringify({
      to: opts.to, subject: opts.subject, html: opts.html,
      attachments: opts.attachments?.map(a => ({
        filename: a.filename,
        content: Buffer.from(a.content).toString('base64'),
      })) ?? [],
    }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) throw new Error('Collecteur de courriels indisponible');
}
