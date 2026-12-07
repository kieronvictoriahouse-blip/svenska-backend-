import { NextRequest } from 'next/server';
import { growthDb } from '@/lib/growth/db';
import { supabaseAdmin } from '@/lib/supabase';
import { estReponse, garde, reponse } from '@/lib/supply/api';
import { ajouterJours, versMinor } from '@/lib/supply/commun';
import { toutLire } from '@/lib/supply/db';
import { lireBanque } from '@/lib/supply/taches/compta';
import { PARAMS_DEFAUT } from '@/lib/supply/transport/tournee';
import { type BonAchat, ecartModele, etiquettesContreCommandes, scenariosTournee, tourneesReelles } from '@/lib/supply/transport/reel';

export const dynamic = 'force-dynamic';

/* S05 · transport réel contre modèle, lu à la demande (lecture seule) :
   bons d'achat (port des tournées), lignes bancaires importées
   (étiquettes), commandes payées des 12 derniers mois (transport saisi). */

const nombre = (v: unknown) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const auj = new Date().toISOString().slice(0, 10);
  const depuis = ajouterJours(auj, -365);
  try {
    const [bons, banque, payees] = await Promise.all([
      toutLire((de, a) => supabaseAdmin.from('purchase_orders').select('number, status, supplier_name, subtotal, shipping, created_at').order('created_at').range(de, a), 'bons d’achat'),
      lireBanque(g.boutique),
      toutLire((de, a) => growthDb().from('v_paid_orders').select('id, jour, canal').eq('boutique_id', g.boutique).gte('jour', depuis).order('id').range(de, a), 'commandes payées'),
    ]);
    const details = new Map<string, any>();
    const ids = payees.filter((o: any) => o.canal !== 'caisse').map((o: any) => String(o.id));
    for (let i = 0; i < ids.length; i += 150) {
      const r = await supabaseAdmin.from('orders').select('id, delivery_mode, transport_cost_real').in('id', ids.slice(i, i + 150));
      if (r.error) throw new Error('commandes : ' + r.error.message);
      for (const o of r.data || []) details.set(String(o.id), o);
    }
    const tournees = tourneesReelles(bons.map((b: any): BonAchat => ({
      numero: b.number, statut: b.status, fournisseur: b.supplier_name || '—', creeLe: String(b.created_at).slice(0, 10),
      sousTotalEur: nombre(b.subtotal), portEur: nombre(b.shipping),
    })));
    const derniereAvecPort = tournees.find(t => t.tauxPort !== null) || null;
    const etiquettes: Record<string, number> = {};
    for (const l of banque) if (l.famille === 'etiquette_transport') etiquettes[l.jour.slice(0, 7)] = (etiquettes[l.jour.slice(0, 7)] || 0) - l.montantMinor;
    const sortant = etiquettesContreCommandes(etiquettes, payees.filter((o: any) => o.canal !== 'caisse').map((o: any) => {
      const d = details.get(String(o.id)) || {};
      const t = nombre(d.transport_cost_real);
      return { jour: String(o.jour).slice(0, 10), expediee: d.delivery_mode !== 'pickup', transportMinor: t === null ? null : versMinor(t) };
    }), banque.length > 0);
    return reponse({
      entrant: {
        tournees: tournees.slice(0, 24).map(t => ({ ...t, modele: ecartModele(t) })),
        note: 'Port saisi sur les bons d’achat (aucune facture de transporteur dans Odoo). Montants en euros.',
      },
      scenarios: {
        params: PARAMS_DEFAUT,
        taux_port_reel: derniereAvecPort?.tauxPort ?? null,
        tournee_reference: derniereAvecPort ? { du: derniereAvecPort.du, marchandises_eur: derniereAvecPort.marchandisesEur, port_eur: derniereAvecPort.portEur } : null,
        lignes: scenariosTournee([300, 575, 750, 1000, 1500, 2500, 5000], PARAMS_DEFAUT, derniereAvecPort?.tauxPort ?? null),
        note: 'Rémunération 500 kr par déplacement, kilométrage à part. Palette : aucun devis, donc manquante.',
      },
      sortant: { mois: sortant.slice(0, 12), banque_importee: banque.length > 0 },
    });
  } catch (e: any) {
    return reponse({ error: String(e?.message || e) }, 500);
  }
}
