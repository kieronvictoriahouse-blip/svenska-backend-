import { NextRequest } from 'next/server';
import { supplyDb } from '../db';
import { empreinte, verifierJeton, type Charge } from './jeton';

/* Accès de l'assistant d'achat (S08) : jeton signé, portée « inkop »,
   30 jours au plus, révocable. Le jeton voyage dans l'en-tête
   « Authorization: Inkop … », jamais dans une adresse. Le secret
   SUPPLY_INKOP_SECRET (≥ 32 caractères) n'existe que côté serveur. */

export function secretInkop(): string | null {
  const s = process.env.SUPPLY_INKOP_SECRET || '';
  return s.length >= 32 ? s : null;
}

export async function acheteurDeRequete(req: NextRequest): Promise<{ ok: true; charge: Charge; boutique: string } | { ok: false; status: number; erreur: string }> {
  const secret = secretInkop();
  if (!secret) return { ok: false, status: 503, erreur: 'Assistant d’achat non configuré' };
  const h = req.headers.get('authorization') || '';
  if (!h.startsWith('Inkop ')) return { ok: false, status: 401, erreur: 'Jeton absent' };
  const jeton = h.slice(6).trim();
  const v = verifierJeton(secret, jeton, new Date());
  if (!v.ok) return { ok: false, status: 401, erreur: 'Jeton refusé (' + v.raison + ')' };
  // La base fait foi pour la révocation et l'acheteur actif.
  const { data, error } = await supplyDb().from('jetons_acheteur')
    .select('empreinte, revoque_le, expire_le, acheteur_id, acheteurs!inner(actif, boutique_id)')
    .eq('empreinte', empreinte(jeton)).maybeSingle();
  if (error) return { ok: false, status: 500, erreur: error.message };
  const a: any = data && (Array.isArray((data as any).acheteurs) ? (data as any).acheteurs[0] : (data as any).acheteurs);
  if (!data || data.revoque_le || Date.parse(data.expire_le) < Date.now() || !a?.actif || data.acheteur_id !== v.charge.acheteur) {
    return { ok: false, status: 401, erreur: 'Jeton révoqué ou inconnu' };
  }
  return { ok: true, charge: v.charge, boutique: a.boutique_id };
}
