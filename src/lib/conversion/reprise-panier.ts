import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { ArticleDevis } from './devis';
import { lireDemandeDevis } from './devis-public';

const DUREE_MAX_MS = 30 * 24 * 60 * 60 * 1000;
const JETON = /^[a-zA-Z0-9_-]{42}[AEIMQUYcgkosw048]$/;
const EMPREINTE = /^[a-f0-9]{64}$/;

type JetonRepriseStocke = {
  empreinte: string;
  emissionMs: number;
  expirationMs: number;
  revoque?: boolean;
};

type PanierReprise = Pick<NonNullable<ReturnType<typeof lireDemandeDevis>>, 'country' | 'delivery_mode'> & {
  items: ArticleDevis[];
};

function hacherJeton(jeton: string): string {
  return createHash('sha256').update('swedish-cravings:reprise-panier:v1\0').update(jeton).digest('hex');
}

/** Empreinte de recherche pour la future persistance, indépendante des autres familles de jetons. */
export function empreinteJetonReprise(jeton: unknown): string | null {
  return typeof jeton === 'string' && jeton.length === 43 && JETON.test(jeton) ? hacherJeton(jeton) : null;
}

function fenetreValide(emissionMs: number, expirationMs: number): boolean {
  return Number.isSafeInteger(emissionMs) && emissionMs >= 0 && Number.isSafeInteger(expirationMs) &&
    expirationMs > emissionMs && expirationMs - emissionMs <= DUREE_MAX_MS;
}

export function creerJetonReprise(maintenant: Date, dureeMs: number) {
  if (!Number.isSafeInteger(dureeMs)) return null;
  const emissionMs = maintenant.getTime();
  const expirationMs = emissionMs + dureeMs;
  if (!fenetreValide(emissionMs, expirationMs)) return null;

  const jeton = randomBytes(32).toString('base64url');
  const aStocker: JetonRepriseStocke = { empreinte: hacherJeton(jeton), emissionMs, expirationMs };
  return { jeton, aStocker };
}

export function verifierJetonReprise(jeton: unknown, stocke: JetonRepriseStocke | null, maintenant: Date): boolean {
  const empreinte = empreinteJetonReprise(jeton);
  const courantMs = maintenant.getTime();
  if (!empreinte || !stocke || stocke.revoque === true || !fenetreValide(stocke.emissionMs, stocke.expirationMs) ||
      !Number.isSafeInteger(courantMs) || courantMs < stocke.emissionMs || courantMs >= stocke.expirationMs ||
      typeof stocke.empreinte !== 'string' || stocke.empreinte.length !== 64 || !EMPREINTE.test(stocke.empreinte)) return false;

  return timingSafeEqual(Buffer.from(empreinte, 'hex'), Buffer.from(stocke.empreinte, 'hex'));
}

/** Prépare des entrées pour un nouveau devis à partir du format de demande déjà validé côté serveur. */
export function assainirPanierReprise(brut: unknown): PanierReprise | null {
  const demande = lireDemandeDevis(brut);
  if (!demande) return null;
  return {
    items: demande.items.filter((item) => !item.gift).map(({ id, quantity, variant }) => ({ id, quantity, variant })),
    delivery_mode: demande.delivery_mode,
    country: demande.country,
  };
}
