import { NextRequest } from 'next/server';
import { growthDb } from '@/lib/growth/db';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { supplyDb } from '@/lib/supply/db';

export const dynamic = 'force-dynamic';

/* Contrat avec la Market Intelligence : Supply LIT
   growth.v_opportunites_appro_v1 (colonnes figées, version 1) et rend ses
   décisions dans supply.v_decisions_opportunites_v1. Aucune écriture
   croisée. Tant que la vue MIE n'existe pas, la liste est vide. */

const DECISIONS = new Set(['a_etudier', 'retenue', 'ecartee', 'commandee', 'recue']);
const MOTIFS = new Set(['marge', 'tresorerie', 'fournisseur_indisponible', 'dluo', 'transport', 'demande_insuffisante', 'autre']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const [ops, dec] = await Promise.all([
    growthDb().from('v_opportunites_appro_v1').select('*').eq('boutique_id', g.boutique).limit(200),
    supplyDb().from('decisions_opportunites').select('opportunite_id, decision, motif_code, decide_par, decide_le').eq('boutique_id', g.boutique),
  ]);
  if (dec.error) return reponse({ error: dec.error.message }, 500);
  const decisions = new Map((dec.data || []).map((d: any) => [d.opportunite_id, d]));
  return reponse({
    disponible: !ops.error,
    note: ops.error ? 'Vue MIE growth.v_opportunites_appro_v1 non livrée' : null,
    opportunites: (ops.data || []).filter((o: any) => o.version_contrat === 1).map((o: any) => ({ ...o, decision: decisions.get(o.opportunite_id) || null })),
  });
}

export async function POST(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const c = await corpsJson(req);
  if (estReponse(c)) return c;
  const id = String(c?.opportunite_id || '');
  const decision = String(c?.decision || '');
  const motif = c?.motif_code == null ? null : String(c.motif_code);
  if (!UUID.test(id) || !DECISIONS.has(decision) || (motif !== null && !MOTIFS.has(motif))) return reponse({ error: 'décision invalide' }, 400);
  if (decision === 'ecartee' && !motif) return reponse({ error: 'un motif est requis pour écarter' }, 400);
  const { error } = await supplyDb().from('decisions_opportunites').upsert({
    boutique_id: g.boutique, opportunite_id: id, version_contrat: 1, decision, motif_code: motif, decide_par: 'titulaire', decide_le: new Date().toISOString(),
  }, { onConflict: 'boutique_id,opportunite_id' });
  if (error) return reponse({ error: error.message }, 500);
  return reponse({ ok: true });
}
