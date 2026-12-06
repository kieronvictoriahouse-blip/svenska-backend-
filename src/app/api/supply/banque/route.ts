import crypto from 'crypto';
import { NextRequest } from 'next/server';
import { jourDe } from '@/lib/growth/moteurs/pie/commun';
import { corpsJson, estReponse, garde, reponse } from '@/lib/supply/api';
import { ajouterJours } from '@/lib/supply/commun';
import { ecrireAnomalies, lireParametres, supplyDb, toutLire, verifier } from '@/lib/supply/db';
import { LIBELLE_FAMILLE, resumeParMois } from '@/lib/supply/finance/banque';
import { preparerImportBanque, preparerImportCompta, TAILLE_MAX_IMPORT } from '@/lib/supply/finance/import';
import { dernierSoldeImporte, lireBanque } from '@/lib/supply/taches/compta';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/* ═══════════════════════════════════════════════════════════════
   S07 / S10 · RELEVÉ BANCAIRE ET EXPORT COMPTABLE DÉPOSÉS

   GET    : dernier solde, imports, synthèse par mois et famille,
            virements à une personne à justifier.
   POST   : { nature: 'banque' | 'compta', contenu: CSV,
            ouverture_eur?: solde avant la première ligne }.
   PATCH  : { ref, justificatif_ref } rattache une pièce à une ligne.

   Administrateur seulement. Rien n'est envoyé à Odoo ni à la banque, et
   aucune IA ne lit ces fichiers.
   ═══════════════════════════════════════════════════════════════ */

export async function GET(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  try {
    const auj = jourDe(new Date());
    const [banque, imports, solde] = await Promise.all([
      lireBanque(g.boutique),
      toutLire((de, a) => supplyDb().from('imports_fichiers').select('id, nature, format, lignes, rejets, du, au, solde_fin_minor, importe_le')
        .eq('boutique_id', g.boutique).order('id', { ascending: false }).range(de, a), 'imports'),
      dernierSoldeImporte(g.boutique),
    ]);
    const depuis = ajouterJours(auj, -365);
    return reponse({
      solde, familles: LIBELLE_FAMILLE,
      imports: imports.slice(0, 20),
      resume: resumeParMois(banque.filter(l => l.jour >= depuis)),
      a_justifier: banque.filter(l => l.famille === 'virement_personne' && l.montantMinor < 0 && !l.justificatifRef)
        .map(l => ({ ref: l.ref, jour: l.jour, montant_minor: l.montantMinor, libelle: l.libelle })).slice(-100),
      lignes: banque.length,
    });
  } catch (e: any) {
    return reponse({ indisponible: true, error: String(e?.message || e) }, 503);
  }
}

export async function POST(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const c = await corpsJson(req);
  if (estReponse(c)) return c;
  const nature = c?.nature;
  const contenu = typeof c?.contenu === 'string' ? c.contenu : '';
  if (nature !== 'banque' && nature !== 'compta') return reponse({ error: 'nature : banque ou compta' }, 400);
  if (!contenu || contenu.length > TAILLE_MAX_IMPORT) return reponse({ error: 'Fichier CSV vide ou trop lourd (3 Mo au plus)' }, 400);
  const empreinte = crypto.createHash('sha256').update(contenu).digest('hex');
  const table = nature === 'banque' ? 'banque_lignes' : 'compta_lignes';
  const deja = await supplyDb().from('imports_fichiers').select('id').eq('boutique_id', g.boutique).eq('nature', nature).eq('empreinte', empreinte).limit(1);
  if (deja.error) return reponse({ error: deja.error.message }, 500);
  // Un import interrompu (fichier enregistré, aucune ligne écrite) peut être repris ; un import abouti, non.
  let reprise: number | null = null;
  if (deja.data?.length) {
    const n = await supplyDb().from(table).select('ref', { count: 'exact', head: true }).eq('boutique_id', g.boutique).eq('import_id', deja.data[0].id);
    if (n.error) return reponse({ error: n.error.message }, 500);
    if (n.count) return reponse({ error: 'Ce fichier a déjà été importé' }, 409);
    reprise = Number(deja.data[0].id);
  }
  const enregistrer = async (ligne: Record<string, unknown>): Promise<number> => reprise ?? Number((verifier(await supplyDb().from('imports_fichiers')
    .insert({ boutique_id: g.boutique, nature, empreinte, importe_par: g.adminId, ...ligne }).select('id').single(), 'import') as any).id);

  try {
    if (nature === 'banque') {
      const params = await lireParametres(g.boutique);
      const p = preparerImportBanque(contenu, { ouvertureEur: c.ouverture_eur ?? null, regles: Array.isArray(params['banque.regles']) ? params['banque.regles'] : [] });
      const imp = { id: await enregistrer({ format: p.format, lignes: p.lignes.length, rejets: p.rejets.length,
        du: p.du, au: p.au, solde_ouverture_minor: p.ouvertureMinor, solde_fin_minor: p.solde?.minor ?? null }) };
      const lignes = p.lignes.map(l => ({
        boutique_id: g.boutique, ref: l.ref, jour: l.jour, montant_minor: l.montantMinor, devise: l.devise, libelle: l.libelle,
        famille: l.famille, regle: l.regle.slice(0, 120), rapprochee: l.rapprochee, solde_apres_minor: l.soldeApresMinor,
        import_id: imp.id, lu_le: new Date().toISOString(),
      }));
      // Upsert sans justificatif_ref : une pièce rattachée à la main n'est jamais effacée par un nouvel import.
      for (let i = 0; i < lignes.length; i += 500) {
        verifier(await supplyDb().from('banque_lignes').upsert(lignes.slice(i, i + 500), { onConflict: 'boutique_id,ref' }), 'lignes bancaires');
      }
      if (p.anomalies.length) await ecrireAnomalies(g.boutique, [], p.anomalies, new Date());
      return reponse({ ok: true, format: p.format, lignes: lignes.length, rejets: p.rejets.slice(0, 20), du: p.du, au: p.au,
        solde: p.solde, anomalies: p.anomalies.map(a => a.objet) });
    }
    const p = preparerImportCompta(contenu);
    const imp = { id: await enregistrer({ format: 'odoo_ecritures_csv', lignes: p.lignes.length, rejets: p.rejets.length, du: p.du, au: p.au }) };
    const lignes = p.lignes.map(l => ({
      boutique_id: g.boutique, ref: l.ref, piece: l.piece, jour: l.jour, journal: l.journal, compte: l.compte,
      debit_minor: l.debitMinor, credit_minor: l.creditMinor, libelle: l.libelle, lettrage: l.lettrage, import_id: imp.id,
    }));
    for (let i = 0; i < lignes.length; i += 500) {
      verifier(await supplyDb().from('compta_lignes').upsert(lignes.slice(i, i + 500), { onConflict: 'boutique_id,ref' }), 'lignes d’écritures');
    }
    // Instantané : sur la période du fichier, ce qu'il ne contient plus (écriture supprimée ou modifiée dans Odoo) est retiré.
    verifier(await supplyDb().from('compta_lignes').delete().eq('boutique_id', g.boutique).neq('import_id', imp.id)
      .gte('jour', p.du as string).lte('jour', p.au as string), 'anciennes lignes d’écritures');
    return reponse({ ok: true, lignes: lignes.length, rejets: p.rejets.slice(0, 20), du: p.du, au: p.au });
  } catch (e: any) {
    return reponse({ error: String(e?.message || e).slice(0, 300) }, 400);
  }
}

export async function PATCH(req: NextRequest) {
  const g = await garde(req);
  if (estReponse(g)) return g;
  const c = await corpsJson(req);
  if (estReponse(c)) return c;
  const ref = typeof c?.ref === 'string' ? c.ref : '';
  const just = typeof c?.justificatif_ref === 'string' ? c.justificatif_ref.trim() : '';
  if (!/^(rev|odoo):[A-Za-z0-9_.-]{1,80}$/.test(ref)) return reponse({ error: 'ligne inconnue' }, 400);
  if (just.length > 120 || (just && just.length < 2)) return reponse({ error: 'pièce : 2 à 120 caractères (vide pour retirer)' }, 400);
  const { data, error } = await supplyDb().from('banque_lignes').update({ justificatif_ref: just || null })
    .eq('boutique_id', g.boutique).eq('ref', ref).select('ref');
  if (error) return reponse({ error: error.message }, 500);
  if (!data?.length) return reponse({ error: 'ligne inconnue' }, 404);
  return reponse({ ok: true });
}
