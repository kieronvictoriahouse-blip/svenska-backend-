import { LIMITE_CORPS_DEVIS } from './devis-public';

export class CorpsTropGrand extends Error {}

export async function corpsJson(req: Request): Promise<unknown> {
  const declare = Number(req.headers.get('content-length'));
  if (declare > LIMITE_CORPS_DEVIS) throw new CorpsTropGrand();
  if (!req.body) return null;
  const reader = req.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let longueur = 0;
  let texte = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      longueur += value.byteLength;
      if (longueur > LIMITE_CORPS_DEVIS) throw new CorpsTropGrand();
      texte += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    // Une annulation ou un flux interrompu ne réserve aucun travail serveur supplémentaire.
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(texte + decoder.decode());
}
