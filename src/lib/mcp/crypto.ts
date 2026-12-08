import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/* Jetons opaques : 32 octets aléatoires, seule leur empreinte SHA-256 est
   gardée en base. Une fuite de la table ne donne aucun jeton utilisable. */

export function aleatoire(octets = 32): string {
  return randomBytes(octets).toString('base64url');
}

export function empreinte(valeur: string): string {
  return createHash('sha256').update(valeur, 'utf8').digest('hex');
}

export function egalConstant(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** PKCE S256 (RFC 7636) : BASE64URL(SHA256(verifier)) == challenge. */
export function pkceValide(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const calcule = createHash('sha256').update(verifier, 'ascii').digest('base64url');
  return egalConstant(calcule, challenge);
}

/** JSON canonique (clés triées) : la même action donne toujours la même empreinte. */
export function canonique(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return '[' + v.map(canonique).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + canonique(o[k])).join(',') + '}';
}

export function empreinteAction(parts: { type: string; params: unknown; userId: string; montantMinor: number | null; versionObjet: string | null }): string {
  return empreinte(canonique(parts));
}
