import { isIP } from 'node:net';

/* ═══════════════════════════════════════════════════════════════
   IMPORT : SEULES LES PAGES PUBLIQUES SONT LUES

   /api/scrape va chercher la page qu'un administrateur colle. Sans
   garde, le serveur lisait aussi une adresse interne (localhost,
   169.254.169.254, 10.x…) ou une redirection vers elle (contre-audit
   Conversion du 8/12, N3). Désormais :
     · http ou https, sans identifiant, port 80, 443 ou absent ;
     · aucun nom local (localhost, .local, .internal, .localhost) ;
     · aucune adresse IP privée, réservée ou de lien local, écrite telle
       quelle ou obtenue par résolution DNS (toutes les adresses) ;
     · redirections suivies à la main, 3 au plus, chaque étape contrôlée.
   ═══════════════════════════════════════════════════════════════ */

export const REDIRECTIONS_MAX = 3;

const NOMS_LOCAUX = /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|localdomain|home\.arpa)\.?$/i;

/** Adresse IPv4 ou IPv6 non publique (privée, boucle, lien local, réservée, partagée, multidiffusion). */
export function ipNonPublique(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b, c] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)   // partage d'opérateur
      || (a === 169 && b === 254)             // lien local, métadonnées des clouds
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
      || (a === 192 && b === 0 && (c === 0 || c === 2))   // 192.0.0.0/24, 192.0.2.0/24 (192.0.78.x est public)
      || (a === 198 && (b === 18 || b === 19))            // bancs d'essai
      || (a === 198 && b === 51 && c === 100)
      || (a === 203 && b === 0 && c === 113);
  }
  if (v === 6) {
    const x = ip.toLowerCase().replace(/^\[|\]$/g, '');
    if (x === '::' || x === '::1') return true;
    // IPv4 écrite en fin d'IPv6 (::ffff:10.0.0.1, ::127.0.0.1…) : contrôlée comme une IPv4.
    const mappe = /^::(?:ffff:(?:0:)?)?(\d+\.\d+\.\d+\.\d+)$/.exec(x);
    if (mappe) return ipNonPublique(mappe[1]);
    if (/\d+\.\d+\.\d+\.\d+$/.test(x)) return true;
    if (/^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(x)) return true; // IPv4 mappée écrite en hexadécimal : refusée
    return /^(?:f[cd]|fe[89ab]|ff|2001:0?db8|64:ff9b|100:)/.test(x);
  }
  return true; // pas une adresse : refus
}

/** Contrôle d'une adresse sans réseau : motif du refus, ou null. */
export function motifAdresse(url: URL): string | null {
  if (!/^https?:$/.test(url.protocol)) return 'http ou https seulement';
  if (url.username || url.password) return 'adresse avec identifiant';
  if (url.port && url.port !== '80' && url.port !== '443') return 'port non standard';
  const hote = url.hostname.replace(/^\[|\]$/g, '');
  if (!hote || NOMS_LOCAUX.test(hote) || !hote.includes('.') && !isIP(hote)) return 'nom d’hôte local';
  if (isIP(hote) && ipNonPublique(hote)) return 'adresse interne';
  return null;
}

export type Resoudre = (hote: string) => Promise<string[]>;

/** Motif du refus, ou null : contrôle de forme, puis chaque adresse résolue doit être publique. */
export async function motifAdresseResolue(url: URL, resoudre: Resoudre): Promise<string | null> {
  const forme = motifAdresse(url);
  if (forme) return forme;
  const hote = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(hote)) return null;
  let adresses: string[];
  try { adresses = await resoudre(hote); } catch { return 'nom d’hôte introuvable'; }
  if (!adresses.length) return 'nom d’hôte introuvable';
  return adresses.some(ipNonPublique) ? 'adresse interne' : null;
}

/**
 * Lit une page publique : chaque étape (adresse de départ, puis chaque
 * redirection) est contrôlée avant d'être demandée. Lève une erreur au
 * message lisible, sans détail réseau.
 */
export async function lirePagePublique(
  depart: URL,
  d: { resoudre: Resoudre; fetch: typeof fetch; entetes: Record<string, string>; delaiMs: number },
): Promise<{ html: string; adresse: URL }> {
  let adresse = depart;
  for (let etape = 0; etape <= REDIRECTIONS_MAX; etape++) {
    const motif = await motifAdresseResolue(adresse, d.resoudre);
    if (motif) throw new Error(`adresse refusée (${motif})`);
    const res = await d.fetch(adresse.toString(), { headers: d.entetes, redirect: 'manual', signal: AbortSignal.timeout(d.delaiMs) });
    if (res.status >= 300 && res.status < 400) {
      const vers = res.headers.get('location');
      if (!vers) throw new Error(`HTTP ${res.status} sans destination`);
      adresse = new URL(vers, adresse);
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { html: await res.text(), adresse };
  }
  throw new Error(`plus de ${REDIRECTIONS_MAX} redirections`);
}
