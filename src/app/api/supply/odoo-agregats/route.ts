import { NextRequest, NextResponse } from 'next/server';
import { BOUTIQUE_DEFAUT } from '@/lib/boutique';
import { jetonConnecteur } from '@/lib/odoo/acces';
import { jourDe } from '@/lib/growth/moteurs/pie/commun';
import { supplyDb } from '@/lib/supply/db';
import { moisAcceptes, validerAgregats } from '@/lib/supply/finance/odoo-agregats';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/* ═══════════════════════════════════════════════════════════════
   AGRÉGATS ODOO → SUPPLY (314)

   Même accès que /api/odoo/retour : le jeton du connecteur, utilisé par
   la tâche quotidienne qui lit Odoo. Elle envoie des SOMMES : solde du
   journal Banque, charges mensuelles par compte 6xx, reste dû des pièces
   d'achat. Aucune ligne bancaire, aucun libellé de banque, aucun IBAN.
   GET dit ce qui est attendu et ce qui a été reçu en dernier.
   ═══════════════════════════════════════════════════════════════ */

const repondre = (corps: unknown, status = 200) => NextResponse.json(corps, { status, headers: { 'Cache-Control': 'no-store' } });

/* Le jeton du connecteur est unique (company_settings), lié à l'Odoo de la
   boutique : on n'accepte pas d'autre boutique par ?boutique= ou en-tête
   (revue Growth du 7/12, L1). */
const boutique = BOUTIQUE_DEFAUT;

export async function GET(req: NextRequest) {
  if (!await jetonConnecteur(req)) return repondre({ error: 'Non autorisé' }, 401);
  const { data, error } = await supplyDb().from('odoo_agregats').select('cle, au, recu_le').eq('boutique_id', boutique)
    .order('recu_le', { ascending: false }).limit(1);
  if (error) return repondre({ error: error.message }, 500);
  const mois = moisAcceptes(jourDe(new Date()));
  return repondre({
    dernier_envoi: data?.[0]?.recu_le ?? null,
    attendu: {
      banque: '{ "solde": nombre en euros, "au": "AAAA-MM-JJ" } : solde du journal Banque, rien d’autre',
      charges: '[{ "mois": "AAAA-MM", "compte": "6xxxxx", "libelle": "nom du compte", "montant": débit − crédit en euros }] : les 13 mois, en un seul envoi (le dernier envoi d’un mois remplace les précédents)',
      achats: '[{ "numero": "PO-AAAA-NNN", "reste_du": euros }] : pièces d’achat validées non soldées',
      mois_demandes: mois,
    },
  });
}

export async function POST(req: NextRequest) {
  if (!await jetonConnecteur(req)) return repondre({ error: 'Non autorisé' }, 401);
  const corps = await req.json().catch(() => null);
  const { lignes, rejets } = validerAgregats(corps, jourDe(new Date()));
  if (!lignes.length) return repondre({ ok: false, lignes: 0, rejets }, 400);
  const recu = new Date().toISOString();
  const { error } = await supplyDb().from('odoo_agregats').upsert(lignes.map(l => ({ boutique_id: boutique, ...l, recu_le: recu })), { onConflict: 'boutique_id,cle' });
  if (error) return repondre({ error: error.message, rejets }, 500);
  return repondre({ ok: true, lignes: lignes.length, rejets });
}
