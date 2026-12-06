import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/* ═══════════════════════════════════════════════════════════════
   S08 · INKÖPSASSISTENT : JETON À PORTÉE LIMITÉE

   La personne qui achète en Suède n'a pas de compte Supabase. Le
   back-office lui émet un jeton signé (HMAC-SHA256), limité à
   l'application d'achat, valable 30 jours au plus. L'« appareil » est une
   étiquette pour s'y retrouver et révoquer le bon jeton : il n'est PAS
   vérifié (un jeton copié sur un autre téléphone fonctionne). Les vraies
   protections : signature, portée, échéance, acheteur actif et empreinte
   révocable (contre-audit Growth du 6/12). En base, seule l'EMPREINTE du
   jeton est stockée (supply.jetons_acheteur).

   Le jeton n'ouvre aucune route de finance, de client ni de marge :
   la portée « inkop » est vérifiée à chaque appel.
   ═══════════════════════════════════════════════════════════════ */

export const PORTEE = 'inkop';
export const DUREE_MAX_JOURS = 30;

export type Charge = { v: 1; portee: typeof PORTEE; acheteur: string; appareil: string; exp: number; nonce: string };

const b64 = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function emettreJeton(secret: string, acheteur: string, appareil: string, maintenant: Date, jours = DUREE_MAX_JOURS): string {
  if (!secret || secret.length < 32) throw new Error('Secret de signature trop court');
  if (!/^[a-z0-9-]{3,64}$/i.test(acheteur) || !/^[a-z0-9-]{3,64}$/i.test(appareil)) throw new Error('Identifiants invalides');
  const charge: Charge = {
    v: 1, portee: PORTEE, acheteur, appareil,
    exp: Math.floor(maintenant.getTime() / 1000) + Math.min(jours, DUREE_MAX_JOURS) * 86400,
    nonce: randomBytes(12).toString('base64url'),
  };
  const corps = b64(JSON.stringify(charge));
  const sig = createHmac('sha256', secret).update(corps).digest('base64url');
  return `${corps}.${sig}`;
}

export type Verification = { ok: true; charge: Charge; empreinte: string } | { ok: false; raison: 'format' | 'signature' | 'expire' | 'portee' | 'revoque' };

/** Vérifie signature, portée, expiration et révocation (par empreinte). */
export function verifierJeton(secret: string, jeton: string, maintenant: Date, revoques: Set<string> = new Set()): Verification {
  const parts = String(jeton || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, raison: 'format' };
  const attendu = createHmac('sha256', secret).update(parts[0]).digest();
  let recu: Buffer;
  try { recu = Buffer.from(parts[1], 'base64url'); } catch { return { ok: false, raison: 'format' }; }
  if (recu.length !== attendu.length || !timingSafeEqual(recu, attendu)) return { ok: false, raison: 'signature' };
  let charge: Charge;
  try { charge = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch { return { ok: false, raison: 'format' }; }
  if (charge.v !== 1 || charge.portee !== PORTEE) return { ok: false, raison: 'portee' };
  if (!(charge.exp > Math.floor(maintenant.getTime() / 1000))) return { ok: false, raison: 'expire' };
  const e = empreinte(jeton);
  if (revoques.has(e)) return { ok: false, raison: 'revoque' };
  return { ok: true, charge, empreinte: e };
}

export const empreinte = (jeton: string) => createHash('sha256').update(jeton).digest('hex');

/* ─── Saisies hors connexion ─────────────────────────────────── */

export type Saisie = {
  cleClient: string;           // générée sur le téléphone, unique : rend la synchronisation idempotente
  type: 'prix' | 'indisponible' | 'nouveaute' | 'achat' | 'colis' | 'kilometrage' | 'temps' | 'frais' | 'substitution' | 'kvitto';
  ean: string | null;
  productId: string | null;
  valeur: number | null;
  unite: 'sek' | 'kg' | 'km' | 'minutes' | 'unites' | null;
  saisieLe: string;
};

/**
 * Types ouverts par la migration 313 (préparée, non appliquée) : frais du
 * déplacement (kr), substitution (produit prévu → EAN remplaçant, prix kr),
 * ticket photographié (total kr). Tant que 313 n'est pas appliquée, la
 * base les refuse : le serveur les rend « refusés » et le téléphone les garde.
 */
export const TYPES_313 = new Set(['frais', 'substitution', 'kvitto']);
const TYPES = new Set(['prix', 'indisponible', 'nouveaute', 'achat', 'colis', 'kilometrage', 'temps', ...Array.from(TYPES_313)]);
const UNITES = new Set(['sek', 'kg', 'km', 'minutes', 'unites']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validerSaisie(s: any): { ok: true; saisie: Saisie } | { ok: false; erreur: string } {
  if (!s || typeof s !== 'object') return { ok: false, erreur: 'saisie absente' };
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(String(s.cleClient || ''))) return { ok: false, erreur: 'cleClient invalide' };
  if (!TYPES.has(s.type)) return { ok: false, erreur: 'type inconnu' };
  if (s.ean != null && !/^\d{8,14}$/.test(String(s.ean))) return { ok: false, erreur: 'EAN invalide' };
  if (s.valeur != null && !(Number.isFinite(Number(s.valeur)) && Number(s.valeur) >= 0 && Number(s.valeur) < 1e7)) return { ok: false, erreur: 'valeur invalide' };
  if (Number.isNaN(Date.parse(String(s.saisieLe)))) return { ok: false, erreur: 'date invalide' };
  // Mêmes listes que les contraintes de supply.saisies_terrain : une saisie refusée en base bloquerait tout le lot.
  if (s.unite != null && !UNITES.has(s.unite)) return { ok: false, erreur: 'unité inconnue' };
  if (s.productId != null && !UUID.test(String(s.productId))) return { ok: false, erreur: 'produit invalide' };
  if (s.type === 'substitution' && (!s.productId || !s.ean)) return { ok: false, erreur: 'substitution : produit prévu et EAN remplaçant requis' };
  if (['frais', 'kvitto', 'achat', 'colis', 'kilometrage', 'temps'].includes(s.type) && s.valeur == null) return { ok: false, erreur: 'valeur requise' };
  return { ok: true, saisie: {
    cleClient: String(s.cleClient), type: s.type, ean: s.ean ? String(s.ean) : null,
    productId: s.productId ? String(s.productId) : null,
    valeur: s.valeur == null ? null : Number(s.valeur), unite: s.unite ?? null, saisieLe: String(s.saisieLe),
  } };
}

/** Fusion idempotente : une clé client déjà reçue n'est jamais ajoutée deux fois. */
export function fusionner(existantes: Set<string>, lot: Saisie[]): { nouvelles: Saisie[]; doublons: number } {
  const vues = new Set(existantes);
  const nouvelles: Saisie[] = [];
  let doublons = 0;
  for (const s of lot) {
    if (vues.has(s.cleClient)) { doublons++; continue; }
    vues.add(s.cleClient);
    nouvelles.push(s);
  }
  return { nouvelles, doublons };
}
