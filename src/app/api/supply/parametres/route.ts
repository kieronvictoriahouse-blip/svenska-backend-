import { NextRequest } from 'next/server';
import { jourDe } from '@/lib/growth/moteurs/pie/commun';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { supplyDb } from '@/lib/supply/db';
import { validerParametre } from '@/lib/supply/parametres';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const c = await corpsJson(req);
  if (estReponse(c)) return c;
  const cle = String(c?.cle || '');
  const v = validerParametre(cle, c?.valeur, jourDe(new Date()));
  if (!v.ok) return reponse({ error: v.erreur }, 400);
  // Trace : « admin:<id> » depuis le back-office, « mcp:<libellé> » quand le serveur MCP relaie une confirmation.
  const modifiePar = g.auteur.startsWith('mcp:') ? g.auteur : `admin:${g.adminId}`;
  const { error } = await supplyDb().from('parametres').upsert({
    boutique_id: g.boutique, cle, valeur: v.valeur, modifie_par: modifiePar, modifie_le: new Date().toISOString(),
  }, { onConflict: 'boutique_id,cle' });
  if (error) return reponse({ error: error.message }, 500);
  return reponse({ ok: true, cle, valeur: v.valeur });
}
