import { createHmac, timingSafeEqual } from 'node:crypto';
import { PAYS_FRAIS } from '../shipping';

const DUREE_RELAIS_MS = 15 * 60_000;
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const PAYS = /^[A-Z]{2}$/;
const POINT = /^[A-Za-z0-9._-]{1,48}$/;
const BOUTIQUE = /^[a-z]{2,8}$/;
const POSTAL = /^[A-Z0-9][A-Z0-9 -]{1,8}[A-Z0-9]$/;
const VILLE = new RegExp("^[\\p{L}\\p{M}][\\p{L}\\p{M}\\d .’'()-]{0,59}$", 'u');
type Zone = { pays: string; codePostal: string; ville: string };

export type TransportOffres =
  | { mode: 'mondial_relay'; preuveRelais: string; pointId: string; transporteur: string }
  | { mode: 'domicile_frais'; codePostal: string; ville: string };

type RelaisSigne = Zone & { boutique: string; pointId: string; transporteur: string; expiration: number };

const objet = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const texte = (v: unknown) => typeof v === 'string' ? v.normalize('NFC').trim() : '';

function lireZone(pays: unknown, codePostal: unknown, ville: unknown): Zone | null {
  const zone = { pays: texte(pays).toUpperCase(), codePostal: texte(codePostal).toUpperCase(), ville: texte(ville) };
  return PAYS.test(zone.pays) && POSTAL.test(zone.codePostal) && VILLE.test(zone.ville) ? zone : null;
}

function lireRelaisSigne(brut: unknown): RelaisSigne | null {
  if (!objet(brut)) return null;
  const zone = lireZone(brut.pays, brut.codePostal, brut.ville);
  const { boutique, pointId, transporteur, expiration } = brut;
  return zone && typeof boutique === 'string' && BOUTIQUE.test(boutique) &&
    typeof pointId === 'string' && POINT.test(pointId) && typeof transporteur === 'string' && UUID.test(transporteur) &&
    typeof expiration === 'number' && Number.isSafeInteger(expiration)
    ? { ...zone, boutique, pointId, transporteur: transporteur.toLowerCase(), expiration }
    : null;
}

export function lireTransportOffres(brut: unknown): TransportOffres | null {
  if (!objet(brut)) return null;
  if (Object.keys(brut).length === 3 && typeof brut.preuveRelais === 'string' && brut.preuveRelais.length <= 640 &&
      typeof brut.pointId === 'string' && POINT.test(brut.pointId) &&
      typeof brut.transporteur === 'string' && UUID.test(brut.transporteur)) {
    return { mode: 'mondial_relay', preuveRelais: brut.preuveRelais, pointId: brut.pointId, transporteur: brut.transporteur.toLowerCase() };
  }
  if (Object.keys(brut).length === 2) {
    const zone = lireZone('FR', brut.codePostal, brut.ville);
    if (zone && /^\d{5}$/.test(zone.codePostal)) {
      return { mode: 'domicile_frais', codePostal: zone.codePostal, ville: zone.ville };
    }
  }
  return null;
}

function signer(cle: string, charge: string) {
  return createHmac('sha256', cle).update('conversion-relais-v1.').update(charge).digest();
}

export function attesterPointRelais(
  cle: string | undefined, boutique: string, paysRecherche: string, point: Record<string, unknown>, at: Date,
): string | null {
  if (!cle || cle.length < 32) return null;
  const relais = lireRelaisSigne({
    boutique, pays: point.pays, codePostal: point.cp, ville: point.ville, pointId: point.id,
    transporteur: point.carrier_uuid, expiration: at.valueOf() + DUREE_RELAIS_MS,
  });
  if (!relais || relais.pays !== paysRecherche) return null;
  const charge = Buffer.from(JSON.stringify(relais)).toString('base64url');
  return charge + '.' + signer(cle, charge).toString('base64url');
}

export function destinationOffres(
  transport: TransportOffres, boutique: string, pays: string, cle: string | undefined, at: Date,
): (Zone & { transporteur?: string }) | null {
  if (transport.mode === 'domicile_frais') {
    // Le barème frais n'ouvre pas l'outre-mer. Sa compatibilité et le montant restent confirmés par le tarif transporteur.
    return PAYS_FRAIS.includes(pays) && pays === 'FR' && !/^(?:97|98)/.test(transport.codePostal)
      ? { pays, codePostal: transport.codePostal, ville: transport.ville } : null;
  }
  if (!cle || cle.length < 32) return null;
  const token = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(transport.preuveRelais);
  if (!token || !timingSafeEqual(Buffer.from(signer(cle, token[1]).toString('base64url')), Buffer.from(token[2]))) return null;
  try {
    const relais = lireRelaisSigne(JSON.parse(Buffer.from(token[1], 'base64url').toString('utf8')));
    if (!relais || relais.boutique !== boutique || relais.pays !== pays || relais.pointId !== transport.pointId ||
        relais.transporteur !== transport.transporteur || relais.expiration <= at.valueOf() ||
        relais.expiration - at.valueOf() > DUREE_RELAIS_MS) return null;
    return { pays, codePostal: relais.codePostal, ville: relais.ville, transporteur: relais.transporteur };
  } catch {
    return null;
  }
}
