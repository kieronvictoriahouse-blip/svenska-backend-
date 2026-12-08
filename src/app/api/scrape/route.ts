import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { adressePubliqueEcrite, lirePagePublique, motifAdresse, resoudreDns } from '@/lib/import/adresse';
import { lireHttpEpinglee } from '@/lib/import/http-epingle';
import { boutiqueDeRequete } from '@/lib/boutique';
import { demander } from '@/lib/ia';
import {
  AVERTISSEMENT_GROS_BLOC, blocsJsonLd, demandeImport, ficheDepuisSortie, lignesJsonLd, messageRefus, prixJsonLd, produitsJsonLd, texteDePage,
} from '@/lib/import/fiche';
import { supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';
/* Page (12 s) + appel Sonnet : la passerelle accorde plus d'une minute à une
   longue fiche ; couper la fonction avant laisserait la réservation sans règlement. */
export const maxDuration = 300;

/* Page Import : analyse d'une page produit par la passerelle IA commune
   (lib/import/fiche.ts), dans l'enveloppe Growth et le plafond de 10 $.
   Plus aucun appel direct à l'API Anthropic. Node.js : résolution DNS. */
export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  if (!await requireAuth(req)) return NextResponse.json({ error: 'Non autorisé' }, { status: 401 });
  const { url } = await req.json().catch(() => ({}));
  if (!url || typeof url !== 'string') return NextResponse.json({ error: 'URL manquante' }, { status: 400 });
  let depart: URL;
  try { depart = new URL(url.trim()); } catch { return NextResponse.json({ error: 'URL invalide' }, { status: 400 }); }
  const motif = motifAdresse(depart);
  if (motif) return NextResponse.json({ error: `URL refusée : ${motif}` }, { status: 400 });

  /* Page publique seulement : chaque adresse (départ, redirections) est
     résolue et contrôlée avant d'être lue ; 5 Mo lus au plus (lib/import/adresse.ts). */
  let html: string;
  let adresse: URL;
  try {
    ({ html, adresse } = await lirePagePublique(depart, {
      resoudre: resoudreDns,
      fetch,
      lireEpinglee: lireHttpEpinglee,
      entetes: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
        'Accept-Language': 'sv-SE,sv;q=0.9,fr;q=0.8,en;q=0.7',
      },
      delaiMs: 12000,
    }));
  } catch (err: any) {
    return NextResponse.json({ error: `Page inaccessible : ${err.message}` }, { status: 400 });
  }

  // ── Données structurées (JSON-LD) : images, champs produit, prix affiché ──
  const jsonLdParsed = blocsJsonLd(html);

  // Extract image URLs from JSON-LD schema (most reliable for product images)
  const jsonLdImages: string[] = [];
  const extractLdImages = (obj: any) => {
    if (!obj || typeof obj !== 'object') return;
    if (obj['@type'] === 'ImageObject' && obj.url) jsonLdImages.push(obj.url);
    if (obj.image) {
      const imgs = Array.isArray(obj.image) ? obj.image : [obj.image];
      for (const img of imgs) {
        if (typeof img === 'string') jsonLdImages.push(img);
        else if (img?.url) jsonLdImages.push(img.url);
      }
    }
    for (const v of Object.values(obj)) {
      if (v && typeof v === 'object') extractLdImages(v);
    }
  };
  for (const block of jsonLdParsed as any[]) {
    if (Array.isArray(block)) block.forEach(extractLdImages);
    else extractLdImages(block);
  }

  // og:image and other meta images
  const ogImage = html.match(/<meta[^>]*property="og:image"[^>]*content="([^"]+)"/i)?.[1] || '';
  const twitterImage = html.match(/<meta[^>]*name="twitter:image"[^>]*content="([^"]+)"/i)?.[1] || '';

  // Extract image URLs — absolute AND relative (Santa Maria and many sites use relative paths)
  const baseOrigin = adresse.origin;
  const toAbsolute = (u: string) => {
    if (u.startsWith('http')) return u;
    if (u.startsWith('//')) return 'https:' + u;
    return `${baseOrigin}${u.startsWith('/') ? '' : '/'}${u}`;
  };

  // Absolute URLs (including protocol-relative)
  const absoluteMatches = html.match(/(?:https?:)?\/\/[^"'\s<>]+\.(?:jpg|jpeg|png|webp)(?:\?[^"'\s<>]*)?/gi) || [];
  // Relative/absolute URLs from src/data-src/data-lazy-src/data-original attributes
  const relativeMatches: string[] = [];
  const relRe = /(?:src|data-src|data-lazy-src|data-original|data-full-url)=["']([^"']+\.(?:jpg|jpeg|png|webp)(?:\?[^"']*)?)/gi;
  let relM: RegExpExecArray | null;
  while ((relM = relRe.exec(html)) !== null) relativeMatches.push(toAbsolute(relM[1]));

  // srcset / data-srcset — pick the largest (first after splitting, before the width descriptor)
  const srcsetMatches: string[] = [];
  const srcsetRe = /(?:srcset|data-srcset)=["']([^"']+)/gi;
  let ssM: RegExpExecArray | null;
  while ((ssM = srcsetRe.exec(html)) !== null) {
    const entries = ssM[1].split(',').map(e => e.trim());
    for (const entry of entries) {
      const rawUrl = entry.split(/\s+/)[0];
      if (rawUrl && /\.(?:jpg|jpeg|png|webp)/i.test(rawUrl)) {
        srcsetMatches.push(toAbsolute(rawUrl));
      }
    }
  }

  const isWebp = (u: string) => /\.webp(\?|$)/i.test(u);
  const isNoise = (u: string) => u.includes('icon') || u.includes('logo') || u.includes('sprite') || u.includes('paulig') || u.includes('kundo');
  const jpgVariant = (u: string) => u.replace(/\.webp(\?|$)/i, (_: string, s: string) => '.jpg' + (s || ''));
  // Prefer larger images — filter out obvious thumbnails (e.g. -9x12, -50x50)
  const isThumbnail = (u: string) => /-\d{1,3}x\d{1,3}\.(?:jpg|jpeg|png|webp)/i.test(u);

  const candidates = [
    ...jsonLdImages.map(toAbsolute).filter(u => !isNoise(u)),
    ...(ogImage ? [toAbsolute(ogImage)] : []),
    ...(twitterImage ? [toAbsolute(twitterImage)] : []),
    ...relativeMatches.filter(u => !isNoise(u) && !isThumbnail(u)),
    ...srcsetMatches.filter(u => !isNoise(u) && !isThumbnail(u)),
    ...absoluteMatches.map(toAbsolute).filter(u => !isNoise(u) && !isThumbnail(u)),
  ];

  // For each WebP URL insert a .jpg attempt before it
  const expanded: string[] = [];
  for (const u of candidates) {
    if (isWebp(u)) {
      expanded.push(jpgVariant(u));
      expanded.push(u);
    } else {
      expanded.push(u);
    }
  }
  /* Une page piégée peut citer une image « interne » (http://10.0.0.5/x.jpg) :
     seules les adresses publiques sont proposées (contre-audit Conversion du
     8/12) ; rehostImage refait le contrôle, résolution DNS comprise. */
  const imageUrls = Array.from(new Set(expanded)).filter(adressePubliqueEcrite).slice(0, 12);

  // ── Analyse par la passerelle IA commune ─────────────────────────
  const produitsLd = produitsJsonLd(jsonLdParsed);
  const donnees = lignesJsonLd(produitsLd);
  const page = texteDePage(html);
  const r = await demander(demandeImport({ boutique: boutiqueDeRequete(req), hote: adresse.hostname, donnees: donnees.texte, texte: page.texte }));
  if (r.statut !== 'genere') {
    const { message, statut } = messageRefus(r.motif);
    return NextResponse.json({ error: message, motif: r.motif }, { status: statut });
  }

  const product: any = ficheDepuisSortie(r.sortie as Record<string, unknown>, prixJsonLd(produitsLd));
  product.image_urls = imageUrls;
  product.source_url = adresse.toString();

  const { data: cats } = await supabaseAdmin.from('categories').select('id, name_fr, slug');

  return NextResponse.json({
    product,
    categories: cats || [],
    ia: {
      modele: r.modele, cout_usd: r.cout_usd, depuis_cache: r.depuis_cache, usage_id: r.usage_id,
      lignes_retirees: donnees.retirees + page.retirees,
      // Un bloc de plus de 40 % marqué « avis », sans le titre de la fiche, est
      // parti en entier : si la fiche sort vide, l'admin sait pourquoi.
      avertissement: page.grosBlocAvisRetire ? AVERTISSEMENT_GROS_BLOC : null,
    },
  });
}
