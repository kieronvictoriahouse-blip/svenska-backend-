import { NextResponse } from 'next/server';

const API_KEY = process.env.GOOGLE_PLACES_API_KEY;
const PLACE_ID = process.env.GOOGLE_PLACE_ID;

type Avis = {
  author: string;
  rating: number;
  text: string;
  date: string;
  photo: string | null;
};
type ReponseAvis = { rating: number | null; total: number | null; reviews: Avis[] };

const VIDE: ReponseAvis = { rating: null, total: null, reviews: [] };
const TTL = 60 * 60 * 1000;
const DELAI_REESSAI = 60 * 1000;
let cache: { data: ReponseAvis; at: number } | null = null;
let prochaineTentative = 0;
let enCours: Promise<ReponseAvis> | null = null;

export const dynamic = 'force-dynamic';

function reponse(data: ReponseAvis, maxAge: number) {
  return NextResponse.json(data, { headers: { 'Cache-Control': `public, max-age=${maxAge}` } });
}

async function recupererAvis(apiKey: string, placeId: string): Promise<ReponseAvis> {
  const params = new URLSearchParams({
    place_id: placeId,
    fields: 'reviews,rating,user_ratings_total',
    reviews_sort: 'newest',
    language: 'fr',
    key: apiKey,
  });

  try {
    const res = await fetch(`https://maps.googleapis.com/maps/api/place/details/json?${params}`, {
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (json.status !== 'OK') throw new Error('Résultat Google indisponible');

    const data: ReponseAvis = {
      rating: json.result?.rating ?? null,
      total: json.result?.user_ratings_total ?? null,
      reviews: (json.result?.reviews ?? []).map((r: {
        author_name: string;
        rating: number;
        text: string;
        relative_time_description: string;
        profile_photo_url?: string;
      }) => ({
        author: r.author_name,
        rating: r.rating,
        text: r.text,
        date: r.relative_time_description,
        photo: r.profile_photo_url || null,
      })),
    };
    cache = { data, at: Date.now() };
    return data;
  } catch {
    prochaineTentative = Date.now() + DELAI_REESSAI;
    return cache?.data ?? VIDE;
  }
}

export async function GET() {
  if (!API_KEY || !PLACE_ID) return reponse(VIDE, 3600);

  const maintenant = Date.now();
  if (cache && maintenant - cache.at < TTL) return reponse(cache.data, 3600);
  if (maintenant < prochaineTentative) return reponse(cache?.data ?? VIDE, 60);

  enCours ??= recupererAvis(API_KEY, PLACE_ID).finally(() => { enCours = null; });
  const data = await enCours;
  return reponse(data, Date.now() < prochaineTentative ? 60 : 3600);
}
