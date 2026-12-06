import type { SendOpts } from '@/lib/email-send';
import { createHash } from 'node:crypto';
import { recetteHebergeeAutorisee } from './environnement-recette';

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

export function collecteurCourrielRecetteConfigure() {
  return !!destinationRecette(process.env.CONVERSION_RECIPE_EMAIL_URL) || recetteHebergeeAutorisee(process.env);
}

export function preuveCourrielRecette(identification: string, opts: SendOpts) {
  const destinataires = opts.to.split(',').map(adresse => adresse.trim());
  if (!/^conversion:[a-zA-Z0-9_:-]{1,109}$/.test(identification) ||
      destinataires.length > 10 || destinataires.some(adresse => !/^[a-z0-9.+_-]+@(?:[a-z0-9-]+\.)*example\.invalid$/i.test(adresse)) ||
      (opts.attachments?.length ?? 0) > 10) throw new Error('Données de courriel de recette invalides');
  const payload = JSON.stringify([
    destinataires, opts.subject, opts.html,
    opts.attachments?.map(a => [a.filename, Buffer.from(a.content).toString('base64')]) ?? [],
  ]);
  return {
    idempotency_key: identification,
    recipient_count: destinataires.length,
    attachment_count: opts.attachments?.length ?? 0,
    payload_sha256: createHash('sha256').update(payload).digest('hex'),
  };
}

export async function deposerCourrielRecette(identification: string, opts: SendOpts) {
  const url = destinationRecette(process.env.CONVERSION_RECIPE_EMAIL_URL);
  if (url) return collecterCourrielRecette(url, identification, opts);
  if (!recetteHebergeeAutorisee(process.env)) throw new Error('Collecteur de courriels de recette absent');
  const { supabaseAdmin } = await import('@/lib/supabase');
  const { error } = await supabaseAdmin.from('conversion_recipe_mail')
    .upsert(preuveCourrielRecette(identification, opts), { onConflict: 'idempotency_key', ignoreDuplicates: true });
  if (error) throw new Error('Collecteur de courriels de recette indisponible');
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
