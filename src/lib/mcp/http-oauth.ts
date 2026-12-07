import { configMcp, type ConfigMcp } from './config';
import { magasinSupabase } from './magasin-supabase';
import { debuterAutorisation, echangerJeton, inscrireClient, metadonneesRessource, metadonneesServeur, revoquer } from './oauth';
import type { Magasin } from './types';

/* Points HTTP du serveur d'autorisation, sans dépendance à Next pour être
   testés directement. Toutes les réponses : no-store (RFC 6749 § 5.1). */

const BASE = { 'Cache-Control': 'no-store', Pragma: 'no-cache', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' };

export const json = (corps: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(corps), { status, headers: { ...BASE, 'Content-Type': 'application/json', ...extra } });

const eteint = () => new Response(null, { status: 404, headers: BASE });

export type DepsOAuth = { magasin: Magasin; config: ConfigMcp };
export const depsOAuth = (): DepsOAuth => ({ magasin: magasinSupabase, config: configMcp() });

/** Corps d'un point OAuth : formulaire (norme) ou JSON (toléré), 16 Ko au plus, valeurs texte seulement. */
export async function lireCorps(req: Request): Promise<Record<string, string> | null> {
  const texte = await req.text().catch(() => null);
  if (texte === null || texte.length > 16_384) return null;
  const type = (req.headers.get('content-type') || '').toLowerCase();
  const out: Record<string, string> = Object.create(null);
  if (type.startsWith('application/x-www-form-urlencoded')) {
    new URLSearchParams(texte).forEach((v, k) => { if (!(k in out)) out[k] = v; });
    return out;
  }
  if (type.startsWith('application/json')) {
    let o: any;
    try { o = JSON.parse(texte); } catch { return null; }
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    for (const [k, v] of Object.entries(o)) if (typeof v === 'string') out[k] = v;
    return out;
  }
  return null;
}

export function pointRessource(d: DepsOAuth): Response {
  if (!d.config.actif) return eteint();
  return json(metadonneesRessource(d.config), 200, { 'Access-Control-Allow-Origin': '*' });
}

export function pointServeur(d: DepsOAuth): Response {
  if (!d.config.actif) return eteint();
  return json(metadonneesServeur(d.config), 200, { 'Access-Control-Allow-Origin': '*' });
}

export async function pointInscription(req: Request, d: DepsOAuth): Promise<Response> {
  if (!d.config.actif) return eteint();
  if (!(req.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) return json({ error: 'invalid_client_metadata', error_description: 'JSON attendu' }, 400);
  const texte = await req.text().catch(() => '');
  if (texte.length > 16_384) return json({ error: 'invalid_client_metadata', error_description: 'Corps trop grand' }, 400);
  let corps: any = null;
  try { corps = JSON.parse(texte); } catch { /* refusé plus bas */ }
  const r = await inscrireClient(d.magasin, corps);
  return json(r.json, r.status);
}

export async function pointAutorisation(req: Request, d: DepsOAuth): Promise<Response> {
  if (!d.config.actif) return eteint();
  const q = new URL(req.url).searchParams;
  const r = await debuterAutorisation(d.magasin, q, d.config);
  if (r.type === 'redirection') return new Response(null, { status: 302, headers: { ...BASE, Location: r.url } });
  if (r.type === 'page_erreur') return pageErreur(r.message);
  return new Response(null, { status: 302, headers: { ...BASE, Location: `${d.config.origine}/api/mcp/oauth/autoriser?demande=${encodeURIComponent(r.demandeId)}` } });
}

export async function pointJeton(req: Request, d: DepsOAuth): Promise<Response> {
  if (!d.config.actif) return eteint();
  const corps = await lireCorps(req);
  if (!corps) return json({ error: 'invalid_request', error_description: 'Corps de formulaire attendu' }, 400);
  const r = await echangerJeton(d.magasin, corps, req.headers.get('authorization'), d.config);
  return json(r.json, r.status, r.status === 401 ? { 'WWW-Authenticate': 'Basic realm="mcp"' } : {});
}

export async function pointRevocation(req: Request, d: DepsOAuth): Promise<Response> {
  if (!d.config.actif) return eteint();
  const corps = await lireCorps(req);
  if (!corps) return json({ error: 'invalid_request' }, 400);
  const r = await revoquer(d.magasin, corps, req.headers.get('authorization'));
  return json(r.json, r.status);
}

const echapper = (s: string) => s.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));

export function pageErreur(message: string, status = 400): Response {
  const html = `<!doctype html><html lang="fr"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connexion impossible</title>
<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;color:#1f2937"><h1 style="font-size:1.25rem">Connexion de l’assistant impossible</h1><p>${echapper(message)}</p></body></html>`;
  return new Response(html, {
    status,
    headers: { ...BASE, 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'", 'X-Frame-Options': 'DENY' },
  });
}
