import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/auth';
import { DRAPEAUX, etatDrapeaux } from '@/lib/conversion/drapeaux';
import {
  CODES_INTERRUPTEUR, DECISIONS_ACTIVABLES, basculer, cleTechnique, estVitrine, interrupteurEnEffet, lireInterrupteurs, lireJournal,
} from '@/lib/conversion/interrupteurs';

export const dynamic = 'force-dynamic';

const ENTETES = { 'Cache-Control': 'private, no-store' };

/** Drapeaux du Conversion Engine : présence et décision, jamais de valeur ;
 *  interrupteurs commerciaux (double clé) et leur journal. */
export async function GET(req: NextRequest) {
  const user = await requireAuth(req);
  if (!user) return NextResponse.json({ code: 'UNAUTHORIZED' }, { status: 401, headers: ENTETES });
  const etat = etatDrapeaux(process.env);
  const [inter, journal] = await Promise.all([lireInterrupteurs(), lireJournal()]);
  const interrupteurs = DRAPEAUX.filter(d => CODES_INTERRUPTEUR.includes(d.code)).map(d => {
    const i = inter.get(d.code);
    const technique = cleTechnique(d.code, process.env);
    return {
      code: d.code,
      actif: i?.actif === true,
      motif: i?.motif ?? null,
      // Décision sous laquelle il a été allumé (null : éteint).
      decision_allumage: i?.decision ?? null,
      modifie_par: i?.modifie_par ?? null,
      modifie_le: i?.modifie_le ?? null,
      cle_technique: technique,
      vitrine: estVitrine(d),
      // On peut allumer : décision GO et clé technique posée. Éteindre : toujours.
      activable: DECISIONS_ACTIVABLES.includes(d.decision as any) && technique,
      // Effet réel côté serveur : les deux clés, sous la décision en vigueur (une fonction de vitrine dépend aussi de SD_SITE).
      effective: technique && interrupteurEnEffet(d, i),
    };
  });
  // « moi » : pour afficher « vous » plutôt que l'identifiant du compte.
  return NextResponse.json({ ...etat, interrupteurs, journal, moi: user.id ?? null, lu_le: new Date().toISOString() }, { headers: ENTETES });
}

/** POST { code, actif, motif } : interrupteur commercial, journalisé en base. */
export async function POST(req: NextRequest) {
  const user = await requireAuth(req);
  if (!user) return NextResponse.json({ code: 'UNAUTHORIZED' }, { status: 401, headers: ENTETES });
  let c: any;
  try { c = await req.json(); } catch { return NextResponse.json({ error: 'JSON invalide' }, { status: 400, headers: ENTETES }); }
  if (typeof c?.code !== 'string' || typeof c?.actif !== 'boolean') {
    return NextResponse.json({ error: 'code et actif requis' }, { status: 400, headers: ENTETES });
  }
  // L'identifiant du compte, jamais l'adresse e-mail : le journal ne s'efface pas.
  const r = await basculer(c.code, c.actif, typeof c.motif === 'string' ? c.motif : null, String(user.id || ''));
  return NextResponse.json(r, { status: r.ok ? 200 : 400, headers: ENTETES });
}
