const SUPABASE_SC_LIVE = 'fdagtzhodyxulhqbkkoz';

export function recetteHebergeeAutorisee(env: NodeJS.ProcessEnv): boolean {
  const ref = env.CONVERSION_RECIPE_SUPABASE_REF;
  const projet = env.CONVERSION_RECIPE_VERCEL_PROJECT_ID;
  if (env.CONVERSION_RECIPE_MODE !== '1' || env.VERCEL_ENV !== 'preview' ||
      !ref || !/^[a-z]{20}$/.test(ref) || ref === SUPABASE_SC_LIVE ||
      !projet || !/^prj_[a-zA-Z0-9]+$/.test(projet) || projet !== env.VERCEL_PROJECT_ID ||
      env.STRIPE_SECRET_KEY || env.STRIPE_WEBHOOK_SECRET || env.RESEND_API_KEY || env.LOGSPHER_API_KEY ||
      env.SENTRY_DSN || env.NEXT_PUBLIC_SENTRY_DSN ||
      env.LOGSPHER_AUTO_LABEL === '1' || env.CONVERSION_COMMERCIAL_RECOVERY_ENABLED === '1' ||
      env.CONVERSION_RECIPE_STRIPE_API_URL || env.CONVERSION_RECIPE_EMAIL_URL) return false;

  const front = env.NEXT_PUBLIC_FRONT_URL;
  if (!front || front !== env.CONVERSION_CART_ALLOWED_ORIGIN) return false;
  try {
    const url = new URL(front);
    if (url.protocol !== 'https:' || url.origin !== front || url.origin === 'https://' + env.VERCEL_URL ||
        /(^|\.)swedishcravings\.fr$/.test(url.hostname)) return false;
  } catch {
    return false;
  }

  return env.NEXT_PUBLIC_SUPABASE_URL === `https://${ref}.supabase.co` &&
    /^(sk|rk)_test_/.test(env.STRIPE_SECRET_KEY_TEST || '') &&
    /^whsec_/.test(env.STRIPE_WEBHOOK_SECRET_TEST || '');
}

export function routeRecetteHebergeeAutorisee(path: string): boolean {
  if (path === '/api/cron/conversion' || path === '/api/cron/sync' || path === '/api/webhook/stripe') return true;
  return !['/api/cron', '/api/webhook', '/api/odoo'].some(prefix => path === prefix || path.startsWith(prefix + '/'));
}
