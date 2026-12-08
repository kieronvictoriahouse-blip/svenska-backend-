import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { base, fichier, racine, valeur } from '../growth/base-pglite.mjs';

const require = createRequire(import.meta.url);
const { chargerTs } = require('../growth/charger-ts.cjs');
const doublures = { '@/lib/supabase': { supabaseAdmin: {} } };
const orc = chargerTs('src/lib/supply/interfaces/orchestrateur.ts', doublures);
const dbTs = chargerTs('src/lib/supply/db.ts', doublures);
const prixTs = chargerTs('src/lib/supply/fournisseurs/prix.ts', doublures);
const depTs = chargerTs('src/lib/supply/depenses/depenses.ts', doublures);

/* Migrations Supply (3xx) rejouées sur le schéma historique réel, dans un
   PostgreSQL éphémère (PGlite), sans réseau ni donnée réelle : droits,
   contraintes, idempotence, journal de publication à côté du déclencheur
   masquer_ruptures de production, et retour arrière. */

const rollback = (f) => resolve(racine, 'supabase/rollback', f);
const migration = (f) => resolve(racine, 'supabase/migrations', f);

// Copie de nouveaux-produits-2026-11-11/7-masquer-ruptures.sql, posé à la main en production.
const MASQUER_RUPTURES = `
CREATE OR REPLACE FUNCTION public.masquer_ruptures() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.track_stock IS FALSE OR COALESCE(NEW.preorder, false)
     OR 'box' = ANY (COALESCE(NEW.tags, '{}'))
     OR NOT (NEW.bundle_items IS NULL OR NEW.bundle_items::text IN ('null', '[]', '{}')) THEN
    RETURN NEW;
  END IF;
  IF COALESCE(NEW.stock, 0) > 0 AND 'masque-rupture' = ANY (COALESCE(NEW.tags, '{}')) THEN
    NEW.is_active := true;
    NEW.tags := array_remove(NEW.tags, 'masque-rupture');
  ELSIF COALESCE(NEW.stock, 0) <= 0 AND COALESCE(OLD.stock, 0) > 0 AND NEW.is_active THEN
    NEW.is_active := false;
    NEW.tags := array_append(COALESCE(NEW.tags, '{}'), 'masque-rupture');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS masquer_ruptures ON public.products;
CREATE TRIGGER masquer_ruptures BEFORE UPDATE OF stock ON public.products
FOR EACH ROW EXECUTE FUNCTION public.masquer_ruptures();`;

const TABLES = ['parametres', 'sources', 'faits', 'anomalies', 'journal_publication'];
const DERIVEES = ['disponibilite', 'ecoulement_lots', 'scenarios_demande', 'mouvements_stripe', 'economie_lignes', 'flux_prevus',
  'compta_lignes'];
const HISTORIQUES = ['erreurs_prevision', 'tresorerie_instantanes', 'depenses', 'propositions_achat', 'proposition_lignes',
  'prix_fournisseurs', 'duree_vie_produits', 'tournees', 'tarifs_transport', 'acheteurs', 'jetons_acheteur', 'saisies_terrain',
  'hypotheses_fiscales', 'simulations', 'rapports', 'questions', 'decisions_opportunites', 'imports_fichiers', 'banque_lignes',
  'odoo_agregats'];
const VUES = ['v_receipts_v1', 'v_availability_v1', 'v_demand_v1', 'v_product_economics_v1', 'v_replenishment_v1',
  'v_bloc_matin_v1', 'v_decisions_opportunites_v1'];
const MIGRATIONS = ['300_supply_socle.sql', '301_supply_publication.sql', '302_supply_disponibilite.sql',
  '303_supply_finance.sql', '307_supply_achats.sql', '309_supply_direction.sql', '312_supply_banque_compta.sql',
  '313_supply_inkop_kvitton.sql', '314_supply_odoo_agregats.sql', '316_supply_decide_par_mcp.sql'];
const impTs = chargerTs('src/lib/supply/finance/import.ts', doublures);
const apiTs = chargerTs('src/lib/supply/api.ts', { ...doublures, '@/lib/auth': { requireAuth: async () => null } });

test('Supply 300–309 : schéma privé, contraintes, journal de publication, contrats, retour arrière', async t => {
  const db = await base();
  t.after(() => db.close());

  await t.test('aucun droit pour anon ni authenticated, RLS sans politique', async () => {
    for (const role of ['anon', 'authenticated']) {
      const u = await valeur(db, `SELECT has_schema_privilege($1, 'supply', 'USAGE') AS ok`, [role]);
      assert.equal(u.ok, false, role + ' a USAGE sur supply');
      for (const tbl of TABLES) {
        for (const droit of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
          const r = await valeur(db, `SELECT has_table_privilege($1, $2, $3) AS ok`, [role, 'supply.' + tbl, droit]);
          assert.equal(r.ok, false, `${role} a ${droit} sur supply.${tbl}`);
        }
      }
    }
    for (const tbl of TABLES) {
      const rls = await valeur(db, `SELECT relrowsecurity FROM pg_class WHERE oid = $1::regclass`, ['supply.' + tbl]);
      assert.equal(rls.relrowsecurity, true, 'RLS inactive sur supply.' + tbl);
      const pol = await valeur(db, `SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'supply' AND tablename = $1`, [tbl]);
      assert.equal(pol.n, 0);
      const del = await valeur(db, `SELECT has_table_privilege('service_role', $1, 'DELETE') AS ok`, ['supply.' + tbl]);
      assert.equal(del.ok, false, 'aucune suppression possible sur supply.' + tbl);
    }
    const j = await valeur(db, `SELECT has_table_privilege('service_role', 'supply.journal_publication', 'INSERT') AS ok`);
    assert.equal(j.ok, false, 'le journal n’est écrit que par le déclencheur');
    const f = await valeur(db, `SELECT has_function_privilege('anon', 'supply.journaliser_publication()', 'EXECUTE') AS ok`);
    assert.equal(f.ok, false);
  });

  await t.test('valeurs initiales : N0 partout, IA 2 $, sources Odoo et banque non configurées', async () => {
    const p = Object.fromEntries((await db.query(`SELECT cle, valeur FROM supply.parametres WHERE boutique_id = 'sc'`)).rows.map(r => [r.cle, r.valeur]));
    assert.equal(p['autonomie.defaut'], 'N0');
    assert.equal(p['ia.plafond_usd_mois'], 2);
    assert.deepEqual(p['achats.repartition'], { reassort: 0.65, croissance: 0.25, tests: 0.10 });
    const s = Object.fromEntries((await db.query(`SELECT code, etat FROM supply.sources WHERE boutique_id = 'sc'`)).rows.map(r => [r.code, r.etat]));
    assert.deepEqual(s, { supabase: 'active', stripe: 'active', odoo: 'non_configuree', banque: 'non_configuree', urssaf: 'non_configuree' });
  });

  await t.test('un fait manquant n’a pas de valeur, une valeur n’est jamais manquante', async () => {
    const ins = `INSERT INTO supply.faits (boutique_id, domaine, cle, montant_minor, statut, fiabilite, source, regle_version)
                 VALUES ('sc', 'charges', $1, $2, $3, $4, 'test', 'v1')`;
    await db.query(ins, ['charge.ok', 1234, 'reel', 'A']);
    await db.query(ins, ['charge.manque', null, 'manquant', 'M']);
    await assert.rejects(db.query(ins, ['charge.invente', 0, 'manquant', 'M']), /check/i, 'un manquant à 0 serait un coût inventé');
    await assert.rejects(db.query(ins, ['charge.vide', null, 'reel', 'A']), /check/i);
    await assert.rejects(db.query(ins, ['charge.incoherent', 5, 'estime', 'M']), /check/i);
    await assert.rejects(db.query(ins, ['charge.ok', 99, 'reel', 'A']), /unique|duplicate/i, 'clé et version uniques');
  });

  await t.test('journal de publication : création, masquage automatique, retour en stock, échec absorbé', async () => {
    const colonnes = (await db.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'products'`)).rows.map(r => r.column_name);
    for (const c of ['is_active', 'tags', 'stock', 'boutique_id', 'track_stock', 'preorder', 'bundle_items']) {
      assert.ok(colonnes.includes(c), 'colonne products.' + c + ' absente du schéma rejoué');
    }
    await db.exec(MASQUER_RUPTURES);
    // track_stock vaut false par défaut dans le schéma historique ; les produits suivis l'ont à true en production.
    const p = await valeur(db, `INSERT INTO public.products (name_sv, name_fr, name_en, price, stock, is_active, tags, track_stock)
                                VALUES ('Kaviar', 'Kaviar', 'Kaviar', 4.9, 4, true, '{}', true) RETURNING id`);
    const journal = async () => (await db.query(
      `SELECT evenement, actif, masque_rupture, stock::int AS stock, boutique_id FROM supply.journal_publication WHERE product_id = $1 ORDER BY id`, [p.id])).rows;

    assert.deepEqual(await journal(), [{ evenement: 'creation', actif: true, masque_rupture: false, stock: 4, boutique_id: 'sc' }]);

    // Une vente qui ne touche que le stock ne journalise rien tant que rien n'est masqué.
    await db.query(`UPDATE public.products SET stock = 1 WHERE id = $1`, [p.id]);
    assert.equal((await journal()).length, 1);

    // Dernière unité vendue : masquer_ruptures (BEFORE UPDATE OF stock) masque le produit.
    // Le journal doit le voir alors que la commande ne cite que « stock ».
    await db.query(`UPDATE public.products SET stock = 0 WHERE id = $1`, [p.id]);
    const apres = await journal();
    assert.equal(apres.length, 2);
    assert.deepEqual(apres[1], { evenement: 'changement', actif: false, masque_rupture: true, stock: 0, boutique_id: 'sc' });

    // Réception : le produit revient automatiquement en ligne.
    await db.query(`UPDATE public.products SET stock = 6 WHERE id = $1`, [p.id]);
    const retour = await journal();
    assert.equal(retour.length, 3);
    assert.deepEqual(retour[2], { evenement: 'changement', actif: true, masque_rupture: false, stock: 6, boutique_id: 'sc' });

    // Le journal ne doit jamais faire échouer une mise à jour de produit.
    await db.exec(`ALTER TABLE supply.journal_publication ADD CONSTRAINT casse CHECK (false) NOT VALID`);
    await db.query(`UPDATE public.products SET is_active = false WHERE id = $1`, [p.id]);
    const etat = await valeur(db, `SELECT is_active FROM public.products WHERE id = $1`, [p.id]);
    assert.equal(etat.is_active, false, 'la mise à jour du produit a abouti malgré l’erreur du journal');
    assert.equal((await journal()).length, 3, 'la ligne en erreur n’a pas été écrite');
    await db.exec(`ALTER TABLE supply.journal_publication DROP CONSTRAINT casse`);

    // Élément NULL dans tags (revue Growth du 7/12) : « = ANY » vaut NULL. La ligne n'est plus perdue,
    // et l'état initial rejoué plus bas (migrations rejouables) ne fait plus échouer 301.
    const lot = await valeur(db, `INSERT INTO public.products (name_sv, name_fr, name_en, price, stock, is_active, tags, track_stock)
                                  VALUES ('Lot', 'Lot', 'Lot', 2.9, 3, true, ARRAY['a', NULL]::text[], true) RETURNING id`);
    await db.query(`UPDATE public.products SET stock = 2 WHERE id = $1`, [lot.id]);
    await db.query(`UPDATE public.products SET is_active = false WHERE id = $1`, [lot.id]);
    assert.deepEqual((await db.query(`SELECT evenement, actif, masque_rupture FROM supply.journal_publication WHERE product_id = $1 ORDER BY id`, [lot.id])).rows,
      [{ evenement: 'creation', actif: true, masque_rupture: false }, { evenement: 'changement', actif: false, masque_rupture: false }]);
  });

  await t.test('302–309 : aucun droit public, RLS, historiques sans suppression, vues en security_invoker', async () => {
    for (const role of ['anon', 'authenticated']) {
      for (const obj of [...DERIVEES, ...HISTORIQUES, ...VUES]) {
        for (const droit of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
          const r = await valeur(db, `SELECT has_table_privilege($1, $2, $3) AS ok`, [role, 'supply.' + obj, droit]);
          assert.equal(r.ok, false, `${role} a ${droit} sur supply.${obj}`);
        }
      }
      const f = await valeur(db, `SELECT has_function_privilege($1, 'supply.lignes_json(jsonb)', 'EXECUTE') AS ok`, [role]);
      assert.equal(f.ok, false);
    }
    for (const tbl of [...DERIVEES, ...HISTORIQUES]) {
      const rls = await valeur(db, `SELECT relrowsecurity FROM pg_class WHERE oid = $1::regclass`, ['supply.' + tbl]);
      assert.equal(rls.relrowsecurity, true, 'RLS inactive sur supply.' + tbl);
      const pol = await valeur(db, `SELECT count(*)::int AS n FROM pg_policies WHERE schemaname = 'supply' AND tablename = $1`, [tbl]);
      assert.equal(pol.n, 0);
    }
    for (const tbl of DERIVEES) {
      const del = await valeur(db, `SELECT has_table_privilege('service_role', $1, 'DELETE') AS ok`, ['supply.' + tbl]);
      assert.equal(del.ok, true, 'table dérivée recalculable : ' + tbl);
    }
    for (const tbl of HISTORIQUES) {
      const del = await valeur(db, `SELECT has_table_privilege('service_role', $1, 'DELETE') AS ok`, ['supply.' + tbl]);
      assert.equal(del.ok, false, 'historique jamais supprimé : ' + tbl);
    }
    for (const v of VUES) {
      const o = await valeur(db, `SELECT coalesce(reloptions, '{}') AS o FROM pg_class WHERE oid = $1::regclass`, ['supply.' + v]);
      assert.ok(o.o.includes('security_invoker=true'), v + ' sans security_invoker');
      const s = await valeur(db, `SELECT has_table_privilege('service_role', $1, 'SELECT') AS ok`, ['supply.' + v]);
      assert.equal(s.ok, true);
    }
  });

  await t.test('supply_receipts_v1 : mêmes règles que reception-utils, coût en couronnes jamais repris', async () => {
    const P1 = '11111111-1111-4111-8111-111111111111', P2 = '22222222-2222-4222-8222-222222222222';
    await db.query(
      `INSERT INTO public.receptions (number, status, received_at, lines) VALUES
         ('REC-T1', 'done', '2026-11-11T10:00:00+01:00', $1::jsonb),
         ('REC-T2', 'done', '2026-11-25T23:30:00+00:00', $2::jsonb),
         ('REC-T3', 'cancelled', '2026-11-12T10:00:00+01:00', $3::jsonb),
         ('REC-T4', 'draft', '2026-11-13T10:00:00+01:00', $3::jsonb)`,
      [JSON.stringify([{ product_id: P1, received_qty: 4, unit_cost_eur: 2.5, stock_unit_cost: 2.81 }]),
       // Lignes rangées en chaîne JSON, comme certaines réceptions réelles.
       JSON.stringify(JSON.stringify([{ product_id: P2, qty_received: 3, unit_cost: 27 }, 'pas un objet', { product_id: 'abc', received_qty: 1 }])),
       JSON.stringify([{ product_id: P1, received_qty: 9, unit_cost_eur: 1 }])]);
    const r = (await db.query(
      `SELECT reception_ref, ligne, product_id, recu_le::text AS recu_le, quantite_recue::float8 AS q, cout_unitaire_eur::float8 AS c
       FROM supply.v_receipts_v1 WHERE reception_ref LIKE 'REC-T%' ORDER BY reception_ref, ligne`)).rows;
    assert.deepEqual(r, [
      { reception_ref: 'REC-T1', ligne: 1, product_id: P1, recu_le: '2026-11-11', q: 4, c: 2.81 },
      { reception_ref: 'REC-T2', ligne: 1, product_id: P2, recu_le: '2026-11-26', q: 3, c: null },
      { reception_ref: 'REC-T2', ligne: 3, product_id: null, recu_le: '2026-11-26', q: 1, c: null },
    ]);
  });

  await t.test('contraintes : contribution manquante sans valeur, budget jamais dépassé, jeton 30 jours, saisie idempotente', async () => {
    const eco = `INSERT INTO supply.economie_lignes (boutique_id, order_id, ligne, jour, canal, recette_minor, contribution_minor, etat)
                 VALUES ('sc', gen_random_uuid(), 1, '2026-12-01', 'web', 490, $1, $2)`;
    await db.query(eco, [120, 'estimated']);
    await db.query(eco, [null, 'missing']);
    await assert.rejects(db.query(eco, [0, 'missing']), /check/i, 'une contribution manquante ne vaut jamais 0');
    await assert.rejects(db.query(eco, [null, 'realized']), /check/i);

    const prop = `INSERT INTO supply.propositions_achat (boutique_id, statut, budget_minor, depense_minor, parametres)
                  VALUES ('sc', $1, $2, $3, '{}'::jsonb) RETURNING id`;
    await db.query(prop, ['proposee', 57500, 57000]);
    await db.query(prop, ['budget_inconnu', null, 0]);
    await assert.rejects(db.query(prop, ['proposee', 57500, 57501]), /check/i, 'le budget n’est jamais dépassé');
    await assert.rejects(db.query(prop, ['commande_fournisseur', 57500, 100]), /check/i, 'aucun état de commande automatique');

    await db.query(`INSERT INTO supply.acheteurs (id, boutique_id, prenom) VALUES ('acheteur-se', 'sc', 'Anna')`);
    const jeton = `INSERT INTO supply.jetons_acheteur (empreinte, acheteur_id, appareil, emis_le, expire_le)
                   VALUES ($1, 'acheteur-se', 'iphone-1', '2026-12-06', $2)`;
    await db.query(jeton, ['a'.repeat(64), '2026-12-30']);
    await assert.rejects(db.query(jeton, ['b'.repeat(64), '2027-01-06']), /check/i, 'jeton de plus de 30 jours');
    await assert.rejects(db.query(jeton, ['secret-en-clair', '2026-12-30']), /check/i, 'seule l’empreinte est gardée');

    const saisie = `INSERT INTO supply.saisies_terrain (cle_client, boutique_id, acheteur_id, type, ean, valeur, unite, saisie_le)
                    VALUES ('cle-0001-abcd', 'sc', 'acheteur-se', 'prix', '7310350118250', 27.9, 'sek', '2026-12-06T10:00:00Z')
                    ON CONFLICT (cle_client) DO NOTHING`;
    await db.query(saisie);
    await db.query(saisie);
    const n = await valeur(db, `SELECT count(*)::int AS n FROM supply.saisies_terrain`);
    assert.equal(n.n, 1, 'un envoi rejoué hors ligne n’est compté qu’une fois');

    await db.query(`INSERT INTO supply.depenses (boutique_id, ref, fournisseur, categorie, le, montant_minor, paye_par, source)
                    VALUES ('sc', 'ionos-2026-12', 'IONOS', 'hebergement', '2026-12-01', 120, 'personnel', 'test')`);
  });

  await t.test('valeurs initiales 307–309 et contrat de retour vers la MIE', async () => {
    const tarif = await valeur(db, `SELECT prix_minor::int AS p, kg_max::int AS kg FROM supply.tarifs_transport WHERE transporteur = 'fedex_ubt'`);
    assert.deepEqual(tarif, { p: 3170, kg: 29 });
    const h = await valeur(db, `SELECT count(*)::int AS n, count(*) FILTER (WHERE a_confirmer)::int AS c FROM supply.hypotheses_fiscales`);
    assert.equal(h.n, 11, 'sept règles de 2026 + quatre règles pour rémunérer l’acheteuse en Suède');
    assert.ok(h.c >= 1, 'les règles non revérifiées sont marquées à confirmer');
    const micro = await valeur(db, `SELECT valeur::int AS v, a_confirmer AS c FROM supply.hypotheses_fiscales WHERE cle = 'micro_plafond_ventes'`);
    assert.deepEqual(micro, { v: 203100, c: false }, 'plafond micro 2026 revérifié');
    const cols = (await db.query(`SELECT column_name FROM information_schema.columns
                                  WHERE table_schema = 'supply' AND table_name = 'v_decisions_opportunites_v1' ORDER BY ordinal_position`)).rows.map(r => r.column_name);
    assert.deepEqual(cols, ['boutique_id', 'opportunite_id', 'version_contrat', 'decision', 'motif_code', 'decide_par', 'decide_le']);
    await db.query(`INSERT INTO supply.decisions_opportunites (boutique_id, opportunite_id, decision, motif_code, decide_par)
                    VALUES ('sc', md5('mie:test')::uuid, 'ecartee', 'marge', 'titulaire')`);
    await assert.rejects(db.query(`INSERT INTO supply.decisions_opportunites (boutique_id, opportunite_id, decision, decide_par)
                                   VALUES ('sc', md5('mie:x')::uuid, 'achetee', 'moteur')`), /check/i);
  });

  await t.test('316 : décision demandée par un assistant MCP, « mcp:<libellé> » accepté et borné (dc574df)', async () => {
    const ins = (cle, par) => db.query(`INSERT INTO supply.decisions_opportunites (boutique_id, opportunite_id, decision, decide_par)
                                         VALUES ('sc', md5($1)::uuid, 'a_etudier', $2)`, [cle, par]);
    // Ce que garde() rend vraiment (api.ts) : chaque valeur passe la contrainte.
    const mcp = (email) => apiTs.auteurDecision({ email, app_metadata: { provider: 'mcp' } });
    const produits = [mcp('mcp:Kieron'), mcp('mcp:Victoria V'), mcp(null), mcp('mcp:' + 'x'.repeat(100)), apiTs.auteurDecision({ email: 'admin@example.com' }), 'moteur'];
    assert.deepEqual(produits.slice(0, 3), ['mcp:Kieron', 'mcp:Victoria V', 'mcp:inconnu']);
    assert.equal(mcp('mcp:'), 'mcp:inconnu', 'préfixe seul : jamais « mcp: », que la contrainte refuserait (500)');
    assert.equal(produits[3].length, 60);
    for (const [i, par] of produits.entries()) await ins('mcp:ok:' + i, par);
    // Refusés : préfixe seul, autre valeur, casse, trop long, espace devant, ancien format des achats.
    for (const par of ['mcp:', 'autre', 'MCP:Kieron', 'mcpKieron', 'mcp-Kieron', 'mcp:' + 'x'.repeat(57), ' mcp:Kieron', 'titulaire:abc', '']) {
      await assert.rejects(ins('mcp:ko:' + par, par), /check/i, JSON.stringify(par));
    }
    // Une seule contrainte sur decide_par, même après plusieurs passages de 316.
    await fichier(db, migration('316_supply_decide_par_mcp.sql'));
    const n = await valeur(db, `SELECT count(*)::int AS n, min(conname) AS nom FROM pg_constraint
                                 WHERE conrelid = 'supply.decisions_opportunites'::regclass AND contype = 'c'
                                   AND pg_get_constraintdef(oid) LIKE '%decide_par%'`);
    assert.deepEqual(n, { n: 1, nom: 'decisions_opportunites_decide_par_check' });
    // Le retour arrière de 309 protège aussi les décisions MCP, même seules.
    const titulaire = await db.query(`DELETE FROM supply.decisions_opportunites WHERE decide_par = 'titulaire' RETURNING *`);
    await assert.rejects(fichier(db, rollback('309_supply_direction_down.sql')), /assistant MCP/);
    for (const r of titulaire.rows) {
      await db.query(`INSERT INTO supply.decisions_opportunites (boutique_id, opportunite_id, version_contrat, decision, motif_code, decide_par, decide_le)
                      VALUES ($1, $2, $3, $4, $5, $6, $7)`, [r.boutique_id, r.opportunite_id, r.version_contrat, r.decision, r.motif_code, r.decide_par, r.decide_le]);
    }
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'supply' AND tablename = 'decisions_opportunites'`)).n, 1);
  });

  await t.test('lignes produites par le code : conformes à growth.jobs et à supply.faits', async () => {
    // Les tâches Supply se déclarent dans le registre Growth : leurs lignes respectent ses contraintes.
    // La migration Growth 106 les pose déjà, coupées : le code et la migration doivent coïncider.
    const lignes = orc.lignesJobsGrowth('sc');
    for (const l of lignes) {
      await db.query(`INSERT INTO growth.jobs (boutique_id, code, engine, cadence, priority) VALUES ($1, $2, $3, $4, $5)
                      ON CONFLICT (boutique_id, code) DO NOTHING`,
        [l.boutique_id, l.code, l.engine, l.cadence, l.priority]);
    }
    const n = await valeur(db, `SELECT count(*)::int AS n, count(*) FILTER (WHERE enabled)::int AS actives FROM growth.jobs WHERE engine = 'SUP'`);
    assert.deepEqual(n, { n: lignes.length, actives: 0 });

    // Faits écrits par les tâches : une mesure n'a pas de montant, un manquant n'a rien.
    const faits = dbTs.lignesFaits('sc', [
      dbTs.mesure('stock', 'stock.dormants_60j', 7, 'S02', 'B', {}, '2026-12-06'),
      { domaine: 'tresorerie', cle: 'tresorerie.disponible_prudent', valeur: { statut: 'manquant', fiabilite: 'M', minor: null, source: 'S07' } },
      { domaine: 'cotisations', cle: 'cotisations.provision', valeur: { statut: 'estime', fiabilite: 'C', minor: 31868, source: 'S07' }, periodeFin: '2026-12-06' },
    ], new Date('2026-12-06T06:00:00Z'));
    for (const f of faits) {
      await db.query(`INSERT INTO supply.faits (boutique_id, domaine, cle, montant_minor, quantite, statut, fiabilite, source, source_ref,
                        periode_debut, periode_fin, regle_version, detail, maj_le) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [f.boutique_id, f.domaine, f.cle, f.montant_minor, f.quantite, f.statut, f.fiabilite, f.source, f.source_ref,
         f.periode_debut, f.periode_fin, f.regle_version, JSON.stringify(f.detail), f.maj_le]);
    }

    // Erreurs de prévision : semaine = lundi, réel posé plus tard.
    const ep = `INSERT INTO supply.erreurs_prevision (boutique_id, product_id, horizon_j, semaine, prevu) VALUES ('sc', gen_random_uuid(), 7, $1, 3)`;
    await db.query(ep, ['2026-11-30']);
    await assert.rejects(db.query(ep, ['2026-12-01']), /check/i, 'une semaine commence le lundi');

    // S04 : lignes de prix produites par le code, rejouées sans doublon (clé primaire).
    const pid = '33333333-3333-4333-8333-333333333333';
    const prix = prixTs.lignesPrixFournisseurs(
      [{ id: 't1', store: 'Gekås', purchased_at: '2026-11-01', currency: 'SEK', exchange_rate: 1 / 10.8, status: 'validated',
         lines: [{ product_id: pid, qty: 2, unit_sek: 20 }, { product_id: pid, qty: 1, unit_sek: 26 }] }],
      [{ cle_client: 'abcdefgh12', type: 'prix', product_id: pid, valeur: 16.9, unite: 'sek', saisie_le: '2026-12-01T10:00:00Z' }],
      (s) => s.slice(0, 10));
    const insPrix = `INSERT INTO supply.prix_fournisseurs (boutique_id, product_id, magasin, releve_le, prix_sek, change_estime, change_realise, source, source_ref)
                     VALUES ('sc', $1, $2, $3, $4, $5, $6, $7, $8)
                     ON CONFLICT (boutique_id, product_id, magasin, releve_le, source_ref) DO UPDATE SET prix_sek = EXCLUDED.prix_sek`;
    for (let i = 0; i < 2; i++) {
      for (const l of prix) await db.query(insPrix, [l.product_id, l.magasin, l.releve_le, l.prix_sek, l.change_estime, l.change_realise, l.source, l.source_ref]);
    }
    const np = await valeur(db, `SELECT count(*)::int AS n FROM supply.prix_fournisseurs`);
    assert.equal(np.n, 2);

    // S11 : une dépense validée passe les contraintes ; la même saisie sans référence est refusée en double.
    const d = depTs.validerDepense({ fournisseur: 'Vercel', categorie: 'hebergement_domaine', le: '2026-12-01', eur: '20', paye_par: 'personnel' }, '2026-12-06');
    const insDep = `INSERT INTO supply.depenses (boutique_id, ref, fournisseur, categorie, le, montant_minor, devise, paye_par, source, justificatif_ref)
                    VALUES ('sc', $1, $2, $3, $4, $5, $6, $7, $8, $9)`;
    const args = [d.ligne.ref, d.ligne.fournisseur, d.ligne.categorie, d.ligne.le, d.ligne.montant_minor, d.ligne.devise, d.ligne.paye_par, d.ligne.source, d.ligne.justificatif_ref];
    await db.query(insDep, args);
    await assert.rejects(db.query(insDep, args), /unique|duplicate/i);
    for (const c of depTs.CATEGORIES_DEPENSE) assert.match(c, /^[a-z_]{3,40}$/, 'catégorie conforme au CHECK');
  });

  await t.test('312 : lignes importées produites par le code conformes, fichier lu une seule fois', async () => {
    const releve = ['Date completed (UTC),ID,State,Description,Amount,Total amount,Fee,Balance',
      '2026-12-01,aaa-1,COMPLETED,STRIPE Payment from Stripe,100.00,100.00,0,300.00',
      '2026-12-03,aaa-4,COMPLETED,Sent from Revolut To Bo Exempel,-20.00,-20.20,0.20,279.80'].join('\n');
    const p = impTs.preparerImportBanque(releve);
    const imp = `INSERT INTO supply.imports_fichiers (boutique_id, nature, format, empreinte, lignes, du, au, solde_ouverture_minor, solde_fin_minor)
                 VALUES ('sc', 'banque', $1, $2, $3, $4, $5, $6, $7) RETURNING id`;
    const id = (await valeur(db, imp, [p.format, 'c'.repeat(64), p.lignes.length, p.du, p.au, p.ouvertureMinor, p.solde.minor])).id;
    await assert.rejects(db.query(imp, [p.format, 'c'.repeat(64), 1, null, null, null, null]), /unique|duplicate/i, 'même fichier, même nature : refusé');
    await assert.rejects(db.query(imp, [p.format, 'pas-une-empreinte', 1, null, null, null, null]), /check/i);
    const ins = `INSERT INTO supply.banque_lignes (boutique_id, ref, jour, montant_minor, devise, libelle, famille, regle, rapprochee, solde_apres_minor, import_id)
                 VALUES ('sc', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
                 ON CONFLICT (boutique_id, ref) DO UPDATE SET montant_minor = EXCLUDED.montant_minor`;
    for (let i = 0; i < 2; i++) {
      for (const l of p.lignes) await db.query(ins, [l.ref, l.jour, l.montantMinor, l.devise, l.libelle, l.famille, l.regle, l.rapprochee, l.soldeApresMinor, id]);
    }
    const lu = (await db.query(`SELECT ref, libelle, famille FROM supply.banque_lignes ORDER BY ref`)).rows;
    assert.deepEqual(lu, [{ ref: 'rev:aaa-1', libelle: 'STRIPE Payment from Stripe', famille: 'versement_stripe' },
      { ref: 'rev:aaa-4', libelle: 'Sent from Revolut To [personne]', famille: 'virement_personne' }]);
    await assert.rejects(db.query(ins, ['nimporte-quoi', '2026-12-01', 1, 'EUR', 'x', 'autre_sortie', 'r', null, null, id]), /check/i, 'ref de source obligatoire');
    const cl = `INSERT INTO supply.compta_lignes (boutique_id, ref, piece, jour, compte, debit_minor, credit_minor, libelle, import_id)
                VALUES ('sc', $1, 'BNK1/2026/00001', '2026-12-01', $2, $3, 0, 'x', $4)`;
    const idc = (await valeur(db, `INSERT INTO supply.imports_fichiers (boutique_id, nature, format, empreinte, lignes) VALUES ('sc', 'compta', 'odoo_ecritures_csv', $1, 1) RETURNING id`, ['c'.repeat(64)])).id;
    await db.query(cl, ['ml:1', '512001', 100, idc]);
    await assert.rejects(db.query(cl, ['ml:2', '512001 Banque', 100, idc]), /check/i, 'numéro de compte seul');
    await assert.rejects(db.query(cl, ['ml:3', '512001', -100, idc]), /check/i);
    await db.query(`UPDATE supply.banque_lignes SET justificatif_ref = 'NDF-2026-12-01' WHERE ref = 'rev:aaa-4'`);
  });

  await t.test('S06 : lignes d’économie produites par le code conformes (manquante sans valeur, idempotentes)', async () => {
    const ecoTs = chargerTs('src/lib/supply/rentabilite/economie.ts', doublures);
    const convTs = chargerTs('src/lib/conversion/contribution.ts', doublures);
    const P1 = '11111111-1111-4111-8111-111111111111';
    const prods = new Map([[P1, { cout: 2.5, lot: false, categorieId: null, fournisseurId: null }]]);
    const reglages = { tauxCotisations: 0.124, preparationMinor: 0, autresVariablesMinor: 0, emballageCaisseMinor: null, emballageWebMinor: null };
    const base = { numero: 'SC-0001', jour: '2026-12-01', canal: 'web', devise: 'EUR', totalMinor: 1690, portMinor: 490, rembourseMinor: 0, livraison: 'relay',
      transportMinor: 492, emballageMinor: 60, frais: { minor: 40, source: 'mouvements_stripe' }, taxeMinor: 0,
      lignes: [{ productId: P1, quantite: 2, prixUnitaireMinor: 600 }, { productId: P1, quantite: 1, prixUnitaireMinor: 0 }] };
    const ins = `INSERT INTO supply.economie_lignes (boutique_id, order_id, ligne, product_id, jour, canal, recette_minor, contribution_minor, etat, postes_manquants, categorie_id, fournisseur_id)
                 VALUES ('sc', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                 ON CONFLICT (boutique_id, order_id, ligne) DO UPDATE SET contribution_minor = EXCLUDED.contribution_minor, etat = EXCLUDED.etat`;
    for (const [id, o] of [['00000000-0000-4000-8000-0000000000e1', {}], ['00000000-0000-4000-8000-0000000000e2', { frais: null }]]) {
      const c = { ...base, id, ...o };
      const ls = ecoTs.lignesEconomie(c, convTs.calculerContribution(ecoTs.entreeCommande(c, null, prods, reglages)), prods);
      for (let i = 0; i < 2; i++) for (const l of ls) {
        await db.query(ins, [l.order_id, l.ligne, l.product_id, l.jour, l.canal, l.recette_minor, l.contribution_minor, l.etat, l.postes_manquants, l.categorie_id, l.fournisseur_id]);
      }
    }
    // Ids explicites : un filtre « LIKE '%e_' » attrapait aussi, 1 fois sur 16, les order_id
    // tirés au hasard (gen_random_uuid) du test des contraintes. C'était l'échec aléatoire du 7/12.
    const ids = ['00000000-0000-4000-8000-0000000000e1', '00000000-0000-4000-8000-0000000000e2'];
    const lu = (await db.query(`SELECT order_id, ligne, contribution_minor, etat, postes_manquants FROM supply.economie_lignes WHERE order_id = ANY ($1::uuid[]) ORDER BY order_id, ligne`, [ids])).rows;
    assert.equal(lu.length, 4);
    assert.ok(lu.slice(0, 2).every(l => l.etat === 'estimated' && l.contribution_minor !== null));
    assert.ok(lu.slice(2).every(l => l.etat === 'missing' && l.contribution_minor === null && l.postes_manquants.includes('fraisPaiement')));
    const vue = await valeur(db, `SELECT count(*)::int AS n FROM supply.v_product_economics_v1 WHERE version_contrat = 1 AND order_id = ANY ($1::uuid[])`, [ids]);
    assert.equal(vue.n, 4, 'contrat v_product_economics_v1 lisible');
  });

  await t.test('313 : frais, substitution et ticket photographié de l’assistant d’achat', async () => {
    const ins = `INSERT INTO supply.saisies_terrain (cle_client, boutique_id, acheteur_id, type, ean, product_id, valeur, unite, photo_chemin, saisie_le)
                 VALUES ($1, 'sc', 'acheteur-se', $2, $3, $4, $5, $6, $7, '2026-12-06T10:00:00Z')`;
    const P = '11111111-1111-4111-8111-111111111111';
    await db.query(ins, ['frais00001', 'frais', null, null, 40, 'sek', null]);
    await db.query(ins, ['subst00001', 'substitution', '7310000000001', P, 32.9, 'sek', null]);
    await db.query(ins, ['kvitto0001', 'kvitto', null, null, 1250.5, 'sek', 'sc/2026-12-06/kvitto0001.jpg']);
    await assert.rejects(db.query(ins, ['subst00002', 'substitution', null, P, 32.9, 'sek', null]), /check/i, 'remplaçant sans EAN');
    await assert.rejects(db.query(ins, ['kvitto0002', 'kvitto', null, null, 100, 'sek', null]), /check/i, 'ticket sans photo');
    await assert.rejects(db.query(ins, ['kvitto0003', 'kvitto', null, null, 100, 'sek', '../autre/x.jpg']), /check/i, 'chemin hors bucket');
    await assert.rejects(db.query(ins, ['frais00002', 'frais', null, null, null, 'sek', null]), /check/i, 'frais sans montant');
    await assert.rejects(db.query(ins, ['autre00001', 'paiement', null, null, 1, 'sek', null]), /check/i, 'type inconnu');
    const b = await valeur(db, `SELECT public FROM storage.buckets WHERE id = 'inkop-kvitton'`);
    assert.equal(b.public, false, 'bucket privé');
  });

  await t.test('S08 écart 1 : lot empoisonné rejoué saisie par saisie, raisons tirées des vraies erreurs PostgreSQL', async () => {
    const ecr = chargerTs('src/lib/supply/inkop/ecriture.ts', doublures);
    // Un seul INSERT de plusieurs lignes, comme l'upsert de PostgREST : une ligne fautive fait échouer tout le lot.
    const ecrire = async (lot) => {
      const vals = [], params = [];
      lot.forEach((l, i) => { const k = i * 7; vals.push(`($${k + 1}, 'sc', 'acheteur-se', $${k + 2}, $${k + 3}, $${k + 4}::uuid, $${k + 5}, $${k + 6}, $${k + 7}, '2026-12-07T10:00:00Z')`);
        params.push(l.cle_client, l.type, l.ean, l.product_id, l.valeur, l.unite, l.photo_chemin ?? null); });
      try {
        await db.query(`INSERT INTO supply.saisies_terrain (cle_client, boutique_id, acheteur_id, type, ean, product_id, valeur, unite, photo_chemin, saisie_le)
                        VALUES ${vals.join(', ')} ON CONFLICT (cle_client) DO NOTHING`, params);
        return { error: null };
      } catch (e) { return { error: { message: e.message, code: e.code } }; }
    };
    const P = '11111111-1111-4111-8111-111111111111';
    const lot = [
      { cle_client: 'lotfrais01', type: 'frais', ean: null, product_id: null, valeur: 40, unite: 'sek' },
      { cle_client: 'lotsubst01', type: 'substitution', ean: '7310000000002', product_id: null, valeur: 30, unite: 'sek' },
      { cle_client: 'lotprix001', type: 'prix', ean: null, product_id: P, valeur: 25, unite: 'sek' },
      { cle_client: 'lotautre01', type: 'paiement', ean: null, product_id: null, valeur: 1, unite: 'sek' },
    ];
    const r = await ecr.ecrireParLot(lot, ecrire);
    assert.equal(r.erreur, null);
    assert.deepEqual(r.acceptees, ['lotfrais01', 'lotprix001']);
    assert.deepEqual(r.refusees.map(x => x.cleClient), ['lotsubst01', 'lotautre01']);
    assert.match(r.refusees[0].erreur, /saisie incomplète/, 'contrainte 313 : la vraie raison');
    assert.equal(r.refusees[1].erreur, 'type pas encore activé (migration 313)', 'type absent : seul cas « migration 313 »');
    const ecrites = (await db.query(`SELECT cle_client FROM supply.saisies_terrain WHERE cle_client LIKE 'lot%' ORDER BY 1`)).rows.map(x => x.cle_client);
    assert.deepEqual(ecrites, ['lotfrais01', 'lotprix001']);
  });

  await t.test('314 : agrégats Odoo, des sommes seulement, clés contrôlées, reste dû jamais négatif, remplacés sans suppression', async () => {
    const ins = (cle, m, au = '2026-12-06', lib = null) => db.query(
      `INSERT INTO supply.odoo_agregats (boutique_id, cle, montant_minor, au, libelle) VALUES ('sc', $1, $2, $3, $4)
       ON CONFLICT (boutique_id, cle) DO UPDATE SET montant_minor = EXCLUDED.montant_minor, au = EXCLUDED.au, recu_le = now()`, [cle, m, au, lib]);
    await ins('banque.solde', 123456);
    await ins('charges:2026-11:646000', 5000, '2026-11-30', 'Cotisations exploitant');
    await ins('charges:2026-12:6226', -1250);
    await ins('achat_reste:PO-2026-031', 0);
    await ins('banque.solde', 120000, '2026-12-07');
    assert.deepEqual(await valeur(db, `SELECT montant_minor::int AS m, au::text AS au FROM supply.odoo_agregats WHERE cle = 'banque.solde'`), { m: 120000, au: '2026-12-07' });
    for (const cle of ['banque.lignes', 'charges:2026-13:646000', 'charges:2026-12:512000', 'achat_reste:x', 'achat_reste:PO 1', 'iban:FR76']) {
      await assert.rejects(ins(cle, 1), /check constraint/, 'clé refusée : ' + cle);
    }
    await assert.rejects(ins('achat_reste:PO-2026-032', -1), /odoo_agregats_reste_positif/);
    await assert.rejects(ins('charges:2026-12:627', 1, '2026-12-06', 'x'.repeat(81)), /check constraint/);
    await assert.rejects(ins('banque.solde', 100000000000), /check constraint/);
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM supply.odoo_agregats WHERE recu_le <> '2026-12-07 14:00:00+00'`)).n, 4);
  });
  await t.test('charges Odoo du 7/12 (données hors dépôt) : retour arrière ciblé, jamais un envoi du connecteur', async () => {
    // Les vraies sommes sont hors dépôt (dépôt public, R1 du 7/12) : ici, des montants fictifs au même recu_le.
    const SEED = `recu_le = '2026-12-07 14:00:00+00'`;
    const graine = (cle, minor, libelle) => db.query(`INSERT INTO supply.odoo_agregats (boutique_id, cle, montant_minor, au, libelle, recu_le)
      VALUES ('sc', $1, $2, '2026-12-07', $3, '2026-12-07 14:00:00+00') ON CONFLICT (boutique_id, cle) DO NOTHING`, [cle, minor, libelle]);
    await graine('charges:2026-10:627800', 100, 'Autres frais et commissions sur prestations de services');
    await graine('charges:2026-10:607000', 2000, 'Marchandises');
    await graine('charges:2026-12:606800', 300, 'Autres matériaux et fournitures');
    await graine('charges:2026-12:606400', 120, 'Fournitures administratives');
    await graine('charges:2026-12:624200', 450, 'Transport en vente');
    await graine('charges:2026-10:646000', 700, 'Cotisations exploitant');
    // Le connecteur renvoie décembre : sa valeur reste, même rejouée ; le retour arrière ne la touche pas.
    await db.query(`UPDATE supply.odoo_agregats SET montant_minor = 500, recu_le = now() WHERE cle = 'charges:2026-12:606800'`);
    await graine('charges:2026-12:606800', 300, 'Autres matériaux et fournitures');
    assert.equal((await valeur(db, `SELECT montant_minor::int AS m FROM supply.odoo_agregats WHERE cle = 'charges:2026-12:606800'`)).m, 500);
    await fichier(db, rollback('315_supply_odoo_charges_0712_down.sql'));
    assert.deepEqual(await valeur(db, `SELECT count(*)::int AS n, min(cle) AS cle FROM supply.odoo_agregats WHERE ${SEED}`),
      { n: 1, cle: 'charges:2026-10:646000' }, 'un autre compte au même recu_le reste');
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM supply.odoo_agregats WHERE cle = 'charges:2026-12:606800'`)).n, 1);
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM supply.odoo_agregats WHERE cle = 'banque.solde'`)).n, 1, 'hors charges : intact');
    // Aucun montant réel dans le dépôt : ni migration de données, ni nombre dans le retour arrière.
    assert.ok(!MIGRATIONS.some(f => /odoo_charges/.test(f)));
    const texte = readFileSync(rollback('315_supply_odoo_charges_0712_down.sql'), 'utf8');
    assert.ok(!/\d{3,}/.test(texte.replace(/2026-12-07 14:00:00\+00|2026|315|0712/g, '')), 'aucun montant dans le retour arrière');
  });
  await t.test('rejouables, puis retour arrière propre qui laisse products intact', async () => {
    // Base passée par une version antérieure de 309 (contre-audit N6) et une règle corrigée plus tard par le titulaire.
    await db.query(`UPDATE supply.hypotheses_fiscales SET valeur = 188700, verifiee_le = '2026-12-06', a_confirmer = true WHERE cle = 'micro_plafond_ventes'`);
    await db.query(`UPDATE supply.hypotheses_fiscales SET valeur = 0.31, verifiee_le = '2027-01-15' WHERE cle = 'skatteavdrag_sans_fskatt'`);
    for (const f of MIGRATIONS) await fichier(db, migration(f));
    assert.deepEqual(await valeur(db, `SELECT valeur::int AS v, a_confirmer AS c FROM supply.hypotheses_fiscales WHERE cle = 'micro_plafond_ventes'`),
      { v: 203100, c: false }, 'règle revérifiée depuis : remplacée');
    assert.equal(Number((await valeur(db, `SELECT valeur FROM supply.hypotheses_fiscales WHERE cle = 'skatteavdrag_sans_fskatt'`)).valeur), 0.31,
      'règle vérifiée plus récemment : jamais écrasée');
    const init = await valeur(db, `SELECT count(*)::int AS n FROM supply.journal_publication WHERE evenement = 'etat_initial'`);
    const produits = await valeur(db, `SELECT count(*)::int AS n FROM public.products`);
    assert.equal(init.n, produits.n, 'un seul état initial par produit, même rejoué');
    const tarifs = await valeur(db, `SELECT count(*)::int AS n FROM supply.tarifs_transport`);
    assert.equal(tarifs.n, 1, 'valeurs initiales non dupliquées');

    await assert.rejects(fichier(db, rollback('300_supply_socle_down.sql')), /301/, '300 refuse de partir avant 301');
    await assert.rejects(fichier(db, rollback('302_supply_disponibilite_down.sql')), /303/);
    // Les historiques bloquent le retour arrière tant qu'ils ne sont pas exportés.
    assert.ok((await valeur(db, `SELECT count(*)::int AS n FROM supply.decisions_opportunites WHERE decide_par LIKE 'mcp:%'`)).n > 0, 'rejouée, 316 garde les décisions MCP');
    await assert.rejects(fichier(db, rollback('316_supply_decide_par_mcp_down.sql')), /assistant MCP/);
    await db.exec(`DELETE FROM supply.decisions_opportunites WHERE decide_par LIKE 'mcp:%'`);
    await fichier(db, rollback('316_supply_decide_par_mcp_down.sql'));
    await assert.rejects(db.query(`INSERT INTO supply.decisions_opportunites (boutique_id, opportunite_id, decision, decide_par)
                                   VALUES ('sc', md5('apres-316')::uuid, 'a_etudier', 'mcp:Kieron')`), /check/i, 'contrainte de 309 rétablie');
    await fichier(db, rollback('315_supply_odoo_charges_0712_down.sql'));
    await fichier(db, rollback('314_supply_odoo_agregats_down.sql'));
    await assert.rejects(fichier(db, rollback('313_supply_inkop_kvitton_down.sql')), /exporter/);
    await db.exec("DELETE FROM supply.saisies_terrain WHERE type IN ('frais', 'substitution', 'kvitto')");
    await fichier(db, rollback('313_supply_inkop_kvitton_down.sql'));
    await assert.rejects(fichier(db, rollback('312_supply_banque_compta_down.sql')), /justificatifs/);
    await db.exec(`UPDATE supply.banque_lignes SET justificatif_ref = NULL`);
    await fichier(db, rollback('312_supply_banque_compta_down.sql'));
    await assert.rejects(fichier(db, rollback('309_supply_direction_down.sql')), /titulaire/);
    await db.exec(`DELETE FROM supply.decisions_opportunites`);
    await fichier(db, rollback('309_supply_direction_down.sql'));
    await assert.rejects(fichier(db, rollback('307_supply_achats_down.sql')), /exporter/);
    await db.exec(`DELETE FROM supply.saisies_terrain`);
    await fichier(db, rollback('307_supply_achats_down.sql'));
    await assert.rejects(fichier(db, rollback('303_supply_finance_down.sql')), /exporter/);
    await db.exec(`DELETE FROM supply.depenses`);
    await fichier(db, rollback('303_supply_finance_down.sql'));
    await fichier(db, rollback('302_supply_disponibilite_down.sql'));

    const avant = await valeur(db, `SELECT count(*)::int AS n, coalesce(sum(stock), 0)::int AS s FROM public.products`);
    const recs = await valeur(db, `SELECT count(*)::int AS n FROM public.receptions`);
    await fichier(db, rollback('301_supply_publication_down.sql'));
    await fichier(db, rollback('300_supply_socle_down.sql'));
    assert.equal((await valeur(db, `SELECT count(*)::int AS n FROM public.receptions`)).n, recs.n, 'réceptions intactes');
    const schema = await valeur(db, `SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = 'supply'`);
    assert.equal(schema.n, 0);
    const trg = await valeur(db, `SELECT count(*)::int AS n FROM pg_trigger WHERE tgname LIKE 'zz_supply%'`);
    assert.equal(trg.n, 0);
    const apres = await valeur(db, `SELECT count(*)::int AS n, coalesce(sum(stock), 0)::int AS s FROM public.products`);
    assert.deepEqual(apres, avant);
    const masq = await valeur(db, `SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'masquer_ruptures'`);
    assert.equal(masq.n, 1, 'masquer_ruptures intact');
  });
});
