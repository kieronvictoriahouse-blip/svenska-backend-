import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

/* ═══════════════════════════════════════════════════════════════
   IMPORT : SEULES LES ADRESSES PUBLIQUES SONT LUES

   /api/scrape va chercher la page qu'un administrateur colle, et
   rehostImage télécharge les images d'une fiche. Sans garde, le serveur
   lisait aussi une adresse interne (localhost, 169.254.169.254, 10.x…)
   ou une redirection vers elle (contre-audit Conversion du 8/12, N3).
   Désormais :
     · http ou https, sans identifiant, port 80, 443 ou absent ;
     · aucun nom local (localhost, .local, .internal, .localhost) ;
     · aucune adresse IP privée, réservée ou de lien local, écrite telle
       quelle ou obtenue par résolution DNS (toutes les adresses) ;
     · IPv6 : seule l'unicast globale (2000::/3) passe, hors documentation,
       Teredo et 6to4 (qui embarquent une IPv4) ; forme canonique d'abord ;
     · redirections suivies à la main, 3 au plus, chaque étape contrôlée ;
     · lecture bornée en octets (la réponse n'est jamais lue en entier
       au-delà de la borne) ;
     · connexion épinglée sur l'adresse contrôlée (lireEpinglee, voir
       http-epingle.ts) : pas de seconde résolution DNS entre le contrôle
       et la lecture, donc pas de « rebinding ».
   ═══════════════════════════════════════════════════════════════ */

export const REDIRECTIONS_MAX = 3;

const NOMS_LOCAUX = /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|localdomain|home\.arpa)\.?$/i;

/** Adresse IPv4 ou IPv6 non publique (privée, boucle, lien local, réservée, partagée, multidiffusion). */
export function ipNonPublique(ip: string): boolean {
  const brute = String(ip || '').replace(/^\[|\]$/g, '');
  const v = isIP(brute);
  if (v === 4) {
    const [a, b, c] = brute.split('.').map(Number);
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
    /* Forme canonique (compressée, IPv4 finale réécrite en hexadécimal) :
       0:0:0:0:0:0:0:1 → ::1, ::ffff:127.0.0.1 → ::ffff:7f00:1. */
    let x: string;
    try { x = new URL(`http://[${brute}]/`).hostname.replace(/^\[|\]$/g, '').toLowerCase(); } catch { return true; }
    // Seule l'unicast globale (premier groupe 2000 à 3fff) est publique. « :: » en tête
    // (boucle, IPv4 compatible, mappée ou traduite), fc/fd, fe80–feff, ff, 64:ff9b, 100:: : refusés.
    if (!/^[23][0-9a-f]{3}:/.test(x)) return true;
    // Documentation (2001:db8, 3fff::/20), Teredo (2001:0::/32) et 6to4 (2002::/16) embarquent ou simulent une IPv4.
    return /^(?:2001:(?:db8:|0:|:)|2002:|3fff:)/.test(x);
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

/** Contrôle sans réseau d'une adresse écrite (texte) : vraie si elle est lisible et publique. */
export function adressePubliqueEcrite(u: string): boolean {
  try { return motifAdresse(new URL(u)) === null; } catch { return false; }
}

export type Resoudre = (hote: string) => Promise<string[]>;

/** Résolution DNS du serveur : toutes les adresses, telles que le système les rend. */
export const resoudreDns: Resoudre = async (hote) => (await lookup(hote, { all: true, verbatim: true })).map(a => a.address);

/**
 * Contrôle d'une étape : motif du refus, ou null avec l'adresse IP à laquelle
 * se connecter (une seule résolution ; IPv4 d'abord, les fonctions serveur
 * n'ayant pas toujours de sortie IPv6).
 */
export async function verifierAdresse(url: URL, resoudre: Resoudre): Promise<{ motif: string | null; ip: string | null }> {
  const forme = motifAdresse(url);
  if (forme) return { motif: forme, ip: null };
  const hote = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(hote)) return { motif: null, ip: hote };
  let adresses: string[];
  try { adresses = await resoudre(hote); } catch { return { motif: 'nom d’hôte introuvable', ip: null }; }
  if (!adresses.length) return { motif: 'nom d’hôte introuvable', ip: null };
  if (adresses.some(ipNonPublique)) return { motif: 'adresse interne', ip: null };
  return { motif: null, ip: adresses.find(a => isIP(a) === 4) ?? adresses[0] };
}

/** Motif du refus, ou null : contrôle de forme, puis chaque adresse résolue doit être publique. */
export async function motifAdresseResolue(url: URL, resoudre: Resoudre): Promise<string | null> {
  return (await verifierAdresse(url, resoudre)).motif;
}

/** Lecture d'une étape sur l'adresse IP contrôlée (production : lireHttpEpinglee). */
export type LireEpinglee = (url: URL, ip: string, init: { headers: Record<string, string>; signal: AbortSignal }) =>
  Promise<{ status: number; ok: boolean; headers: { get(nom: string): string | null }; body: any }>;

/** Corps d'une réponse, `max` octets au plus : le flux est interrompu au-delà. */
async function lireCorps(res: any, max: number): Promise<{ octets: Uint8Array; tronque: boolean }> {
  const lecteur = res?.body && typeof res.body.getReader === 'function' ? res.body.getReader() : null;
  if (lecteur) {
    const morceaux: Uint8Array[] = [];
    let total = 0;
    let tronque = false;
    for (;;) {
      const { done, value } = await lecteur.read();
      if (done) break;
      if (total + value.byteLength > max) {
        morceaux.push(value.subarray(0, max - total));
        total = max;
        tronque = true;
        await lecteur.cancel().catch(() => {});
        break;
      }
      morceaux.push(value);
      total += value.byteLength;
    }
    const octets = new Uint8Array(total);
    let p = 0;
    for (const m of morceaux) { octets.set(m, p); p += m.byteLength; }
    return { octets, tronque };
  }
  // Réponse sans flux (doublures de test) : lue puis bornée.
  const brut = typeof res?.arrayBuffer === 'function' ? new Uint8Array(await res.arrayBuffer()) : new TextEncoder().encode(String(await res.text()));
  return { octets: brut.subarray(0, max), tronque: brut.byteLength > max };
}

export type Lecture = { octets: Uint8Array; tronque: boolean; adresse: URL; type: string };

/** Le lecteur épinglé est obligatoire : un appelant qui l'oublie ne compile pas
 *  (contre-audit Conversion de 72b78ad, il serait retombé sur fetch sans bruit). */
export type OptionsLecture = { resoudre: Resoudre; lireEpinglee: LireEpinglee; entetes: Record<string, string>; delaiMs: number };

/** Corps non lu (redirection, erreur) : la connexion est fermée tout de suite. */
async function abandonnerCorps(res: any): Promise<void> {
  try { if (res?.body && typeof res.body.cancel === 'function') await res.body.cancel(); } catch { /* déjà fermé */ }
}

/**
 * Lit une adresse publique : chaque étape (adresse de départ, puis chaque
 * redirection) est contrôlée avant d'être demandée ; le corps est borné à
 * `octetsMax`. Lève une erreur au message lisible, sans détail réseau.
 */
export async function lirePublique(
  depart: URL,
  d: OptionsLecture & { octetsMax: number },
): Promise<Lecture> {
  let adresse = depart;
  for (let etape = 0; etape <= REDIRECTIONS_MAX; etape++) {
    const { motif, ip } = await verifierAdresse(adresse, d.resoudre);
    if (motif || !ip) throw new Error(`adresse refusée (${motif || 'adresse introuvable'})`);
    const signal = AbortSignal.timeout(d.delaiMs);
    // Connexion sur l'IP contrôlée ci-dessus. Le repli fetch (qui résout à nouveau) n'existe que pour les doublures de test.
    const repli = (d as { fetch?: typeof fetch }).fetch;
    if (!d.lireEpinglee && !repli) throw new Error('lecteur épinglé manquant');
    const res: any = d.lireEpinglee
      ? await d.lireEpinglee(adresse, ip, { headers: d.entetes, signal })
      : await repli!(adresse.toString(), { headers: d.entetes, redirect: 'manual', signal });
    if (res.status >= 300 && res.status < 400) {
      const vers = res.headers.get('location');
      await abandonnerCorps(res);
      if (!vers) throw new Error(`HTTP ${res.status} sans destination`);
      adresse = new URL(vers, adresse);
      continue;
    }
    if (!res.ok) { await abandonnerCorps(res); throw new Error(`HTTP ${res.status}`); }
    const { octets, tronque } = await lireCorps(res, d.octetsMax);
    const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    return { octets, tronque, adresse, type };
  }
  throw new Error(`plus de ${REDIRECTIONS_MAX} redirections`);
}

/** Page HTML d'une adresse publique, 5 Mo au plus (la suite est ignorée). */
export const PAGE_OCTETS_MAX = 5 * 1024 * 1024;

export async function lirePagePublique(
  depart: URL,
  d: OptionsLecture & { octetsMax?: number },
): Promise<{ html: string; adresse: URL; tronque: boolean }> {
  const l = await lirePublique(depart, { ...d, octetsMax: d.octetsMax ?? PAGE_OCTETS_MAX });
  return { html: new TextDecoder('utf-8').decode(l.octets), adresse: l.adresse, tronque: l.tronque };
}
