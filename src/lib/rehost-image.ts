import { adressePubliqueEcrite, lirePublique, resoudreDns } from './import/adresse';
import { lireHttpEpinglee } from './import/http-epingle';
import { supabaseAdmin } from './supabase';

const BUCKET       = process.env.NEXT_PUBLIC_SUPABASE_STORAGE_BUCKET || 'svenska-media';
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const MAX_BYTES    = 8 * 1024 * 1024; // 8 MB

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/png': 'png',
  'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif',
};

/**
 * True si l'URL est déjà chez nous (rien à rapatrier) : même origine que notre
 * projet Supabase, sans identifiant. Avant, toute adresse contenant
 * « /storage/v1/object/public/ » passait, même http://10.0.0.5/…, et était
 * enregistrée telle quelle en image_url (contre-audit Conversion du 8/12,
 * point 5). Une image sur un AUTRE projet Supabase est copiée chez nous : son
 * propriétaire pourrait la changer (contre-audit de 6755317). Le 8/12, les 90
 * produits actifs ont tous leur image sur notre projet : rien ne change pour eux.
 */
export function isSelfHosted(url: string): boolean {
  if (!url || !SUPABASE_URL) return false;
  try {
    const u = new URL(url);
    // L'origine exacte (un simple startsWith laissait passer
    // https://<projet>.supabase.co.exemple.com/…).
    return u.origin === new URL(SUPABASE_URL).origin && !u.username && !u.password;
  } catch {
    return false;
  }
}

/**
 * Ce que la fiche garde quand le rapatriement échoue. L'adresse est lue comme
 * un navigateur la lit (« http:/hôte », « \\hôte », « /\hôte » sont absolus) :
 * - chemin relatif au site : gardé ;
 * - http ou https : gardée seulement si elle est publique à l'écriture (pas
 *   d'adresse interne, d'identifiant ni de port non standard) ;
 * - data:image/… : gardée ; tout autre schéma (javascript:, ftp:…) : refusé.
 * Contre-audits Conversion du 8/12 : une adresse refusée restait enregistrée.
 */
const BASE_RELATIVE = 'https://base.invalid/';
export function adresseSiEchec(url: string): string | null {
  const s = String(url ?? '').trim();
  if (!s) return url;
  let u: URL;
  try { u = new URL(s, BASE_RELATIVE); } catch { return null; }
  if (u.origin === new URL(BASE_RELATIVE).origin) return url;
  if (u.protocol === 'http:' || u.protocol === 'https:') return adressePubliqueEcrite(u.href) ? url : null;
  return u.protocol === 'data:' && /^data:image\//i.test(s) ? url : null;
}

/** Rapatrie l'image ; en cas d'échec, l'adresse d'origine si elle est sûre, sinon null.
 *  Une adresse refusée d'emblée n'est même pas lue. */
export async function rapatrierOuGarder(url: string): Promise<string | null> {
  const repli = adresseSiEchec(url);
  if (repli === null) return null;
  return (await rehostImage(url)) || repli;
}

/** Galerie : chaque image rapatriée ou gardée si sûre ; les adresses refusées sont retirées. */
export async function rapatrierGalerie(urls: unknown[]): Promise<unknown[]> {
  const sorties = await Promise.all(urls.map(async u => (typeof u === 'string' && u ? rapatrierOuGarder(u) : u)));
  return sorties.filter(u => u !== null);
}

/** Avertissement affiché au back-office quand une ou plusieurs images n'ont pas été gardées. */
export function messageImagesRetirees(n: number): string | null {
  if (!Number.isInteger(n) || n <= 0) return null;
  return n === 1
    ? 'Une image a été retirée : son adresse n’est pas publique (adresse interne, identifiant ou port non standard).'
    : `${n} images ont été retirées : leurs adresses ne sont pas publiques (adresse interne, identifiant ou port non standard).`;
}

/** Image principale et galerie d'une fiche, avec le nombre d'images retirées. */
export async function rapatrierImagesFiche(f: { image_url?: unknown; extra_images?: unknown }): Promise<number> {
  let retirees = 0;
  if (typeof f.image_url === 'string' && f.image_url) {
    f.image_url = await rapatrierOuGarder(f.image_url);
    if (f.image_url === null) retirees++;
  }
  if (Array.isArray(f.extra_images) && f.extra_images.length > 0) {
    const avant = f.extra_images.filter(u => u !== null).length;
    f.extra_images = await rapatrierGalerie(f.extra_images);
    retirees += avant - (f.extra_images as unknown[]).length;
  }
  return retirees;
}

/**
 * Télécharge une image externe et la ré-héberge dans notre bucket Supabase.
 * Retourne l'URL publique permanente, ou null en cas d'échec (image morte,
 * type invalide, trop lourde, réseau…). Une URL déjà self-hosted est renvoyée
 * telle quelle. C'est ce qui évite les liens morts type olw.se qui renumérote
 * ses médias WordPress à chaque refresh.
 */
export async function rehostImage(srcUrl: string, folder = 'products'): Promise<string | null> {
  if (!srcUrl || typeof srcUrl !== 'string' || !srcUrl.startsWith('http')) return null;
  if (isSelfHosted(srcUrl)) return srcUrl;

  let contentType = '';
  let buffer: ArrayBuffer;
  try {
    /* Adresse publique seulement, redirections contrôlées une à une, 8 Mo lus
       au plus (contre-audit Conversion du 8/12 : une page piégée pouvait faire
       lire une adresse interne au serveur par ce chemin). */
    const l = await lirePublique(new URL(srcUrl), {
      resoudre: resoudreDns,
      fetch,
      lireEpinglee: lireHttpEpinglee,
      entetes: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
        'Accept': 'image/avif,image/webp,image/png,image/jpeg,*/*',
      },
      delaiMs: 15000,
      octetsMax: MAX_BYTES,
    });
    if (l.tronque) return null;
    contentType = l.type;
    if (!contentType.startsWith('image/')) return null;
    buffer = l.octets.buffer.slice(l.octets.byteOffset, l.octets.byteOffset + l.octets.byteLength) as ArrayBuffer;
  } catch {
    return null;
  }

  if (buffer.byteLength === 0 || buffer.byteLength > MAX_BYTES) return null;

  /* Allégée avant stockage (1600 px, JPEG/WebP 82) : les visuels
     fournisseurs pèsent souvent plusieurs Mo (cf. optimiser-image.ts). */
  const { optimiserImage } = await import('@/lib/optimiser-image');
  const opti = await optimiserImage(buffer, contentType);
  const optiBuffer = opti.buffer;
  contentType = opti.mime;

  const ext = EXT_BY_MIME[contentType] || opti.ext || 'jpg';
  let base = 'img';
  try {
    const path = new URL(srcUrl).pathname;
    base = (path.split('/').pop() || 'img')
      .replace(/\.[^.]+$/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '-')
      .slice(0, 40) || 'img';
  } catch { /* garde 'img' */ }

  const filename = `${folder}/${base}-${Date.now()}-${Math.round(Math.random() * 1e6)}.${ext}`;

  const { error: upErr } = await supabaseAdmin.storage
    .from(BUCKET)
    .upload(filename, optiBuffer, { contentType, upsert: false, cacheControl: '31536000' });
  if (upErr) return null;

  const { data: { publicUrl } } = supabaseAdmin.storage.from(BUCKET).getPublicUrl(filename);

  // Enregistrement best-effort dans la media library (n'échoue jamais le rapatriement)
  try {
    await supabaseAdmin.from('media').insert({
      filename: filename.split('/').pop(),
      url: publicUrl,
      size: optiBuffer.length,
      mime_type: contentType,
      alt_text: '',
    });
  } catch { /* ignore */ }

  return publicUrl;
}
