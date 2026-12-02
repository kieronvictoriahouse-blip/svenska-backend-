import crypto from 'crypto';
import { supabaseAdmin } from '@/lib/supabase';

/* ═══════════════════════════════════════════════════════════════
   RÉGLAGES DU CONNECTEUR ODOO (company_settings, migration 071)

   Les adresses d'import des journaux Odoo ne sont jamais écrites dans
   le code : le dépôt est public, et une adresse connue permettrait à
   n'importe qui de déposer des factures dans la comptabilité.
   ═══════════════════════════════════════════════════════════════ */

export type ConfigOdoo = {
  /** Adresse d'import du journal des ventes (factures et avoirs clients). */
  aliasVentes: string;
  /** Adresse d'import du journal des achats (tickets de caisse). */
  aliasAchats: string;
  /** Adresse d'import du journal Stripe (relevé quotidien CAMT.053). */
  aliasStripe: string;
  /** Première date de pièce envoyée (AAAA-MM-JJ). */
  depuis: string;
  actif: boolean;
  /** Base de l'instance, pour les liens vers les pièces. */
  url: string;
  /** Dernier passage de la tâche Claude (retour Odoo → back-office). */
  dernierRetour: string | null;
  /** Un jeton de retour a été généré (on ne garde que son empreinte). */
  jetonRetour: boolean;
};

const CLES = {
  aliasVentes: 'odoo_alias_ventes',
  aliasAchats: 'odoo_alias_achats',
  aliasStripe: 'odoo_alias_stripe',
  depuis: 'odoo_depuis',
  actif: 'odoo_actif',
  url: 'odoo_url',
  dernierRetour: 'odoo_retour_dernier',
  jeton: 'odoo_retour_jeton',
} as const;

export const emailValide = (s: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
const dateValide = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

export async function lireConfigOdoo(): Promise<ConfigOdoo> {
  const { data, error } = await supabaseAdmin.from('company_settings')
    .select('key, value').in('key', Object.values(CLES));
  /* Une lecture ratée n'est pas une config vide : envoyer avec des
     adresses vides ferait échouer chaque pièce, et marquerait des
     erreurs qui n'en sont pas. */
  if (error) throw new Error(`Réglages Odoo illisibles : ${error.message}`);
  const v = Object.fromEntries((data || []).map((r: any) => [r.key, String(r.value ?? '')]));
  return {
    aliasVentes: v[CLES.aliasVentes] || '',
    aliasAchats: v[CLES.aliasAchats] || '',
    aliasStripe: v[CLES.aliasStripe] || '',
    depuis: dateValide(v[CLES.depuis] || '') ? v[CLES.depuis] : '2026-01-01',
    actif: v[CLES.actif] === '1',
    url: (v[CLES.url] || '').replace(/\/+$/, ''),
    dernierRetour: v[CLES.dernierRetour] || null,
    jetonRetour: !!v[CLES.jeton],
  };
}

export async function ecrireConfigOdoo(p: { aliasVentes?: string; aliasAchats?: string; aliasStripe?: string; depuis?: string; actif?: boolean; url?: string }) {
  const lignes: { key: string; value: string }[] = [];
  if (p.aliasVentes !== undefined) {
    const a = p.aliasVentes.trim();
    if (a && !emailValide(a)) throw new Error('Adresse d’import des ventes invalide');
    lignes.push({ key: CLES.aliasVentes, value: a });
  }
  if (p.aliasAchats !== undefined) {
    const a = p.aliasAchats.trim();
    if (a && !emailValide(a)) throw new Error('Adresse d’import des achats invalide');
    lignes.push({ key: CLES.aliasAchats, value: a });
  }
  if (p.aliasStripe !== undefined) {
    const a = p.aliasStripe.trim();
    if (a && !emailValide(a)) throw new Error('Adresse d’import du journal Stripe invalide');
    lignes.push({ key: CLES.aliasStripe, value: a });
  }
  if (p.depuis !== undefined) {
    if (!dateValide(p.depuis)) throw new Error('Date de départ invalide (AAAA-MM-JJ)');
    lignes.push({ key: CLES.depuis, value: p.depuis });
  }
  if (p.actif !== undefined) lignes.push({ key: CLES.actif, value: p.actif ? '1' : '0' });
  if (p.url !== undefined) {
    const u = p.url.trim().replace(/\/+$/, '');
    if (u && !/^https:\/\/[a-z0-9.-]+$/i.test(u)) throw new Error('Adresse Odoo invalide (https://…)');
    lignes.push({ key: CLES.url, value: u });
  }
  if (!lignes.length) return;
  const { error } = await supabaseAdmin.from('company_settings').upsert(lignes, { onConflict: 'key' });
  if (error) throw new Error(error.message);
}

/* ── Jeton de la tâche Claude ──────────────────────────────────────
   Généré dans le back-office, montré une seule fois. La base ne garde
   que son empreinte : une fuite de la table ne donne pas le jeton. */

const empreinte = (jeton: string) => crypto.createHash('sha256').update(jeton).digest('hex');

export async function genererJetonRetour(): Promise<string> {
  const jeton = 'scodoo_' + crypto.randomBytes(24).toString('base64url');
  const { error } = await supabaseAdmin.from('company_settings')
    .upsert({ key: CLES.jeton, value: empreinte(jeton) }, { onConflict: 'key' });
  if (error) throw new Error(error.message);
  return jeton;
}

export async function jetonRetourValide(jeton: string | null | undefined): Promise<boolean> {
  if (!jeton || jeton.length < 20) return false;
  const { data } = await supabaseAdmin.from('company_settings')
    .select('value').eq('key', CLES.jeton).maybeSingle();
  const attendu = String(data?.value || '');
  if (!attendu) return false;
  const a = Buffer.from(empreinte(jeton));
  const b = Buffer.from(attendu);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function noterPassageRetour() {
  await supabaseAdmin.from('company_settings')
    .upsert({ key: CLES.dernierRetour, value: new Date().toISOString() }, { onConflict: 'key' });
}
