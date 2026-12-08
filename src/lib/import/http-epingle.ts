import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { pipeline, Readable } from 'node:stream';
import zlib from 'node:zlib';

/* ═══════════════════════════════════════════════════════════════════
   IMPORT : LECTURE ÉPINGLÉE SUR L'ADRESSE CONTRÔLÉE

   lib/import/adresse.ts résout le nom d'hôte et refuse toute adresse
   interne. Avec fetch, la connexion résolvait le nom une seconde fois :
   un DNS piégé pouvait répondre « publique » au contrôle puis « interne »
   à la lecture (rebinding). Ici, la connexion part vers l'adresse IP déjà
   contrôlée, sans nouvelle résolution. Le nom d'hôte reste dans l'en-tête
   Host et dans le SNI : le certificat TLS est vérifié pour ce nom.
   Aucune redirection suivie ici : lirePublique les contrôle une à une.
   ═══════════════════════════════════════════════════════════════════ */

export type ReponseEpinglee = {
  status: number;
  ok: boolean;
  headers: { get(nom: string): string | null };
  body: ReadableStream<Uint8Array>;
};

export type InitEpinglee = { headers: Record<string, string>; signal: AbortSignal };

function decompresser(res: http.IncomingMessage): Readable | null {
  const enc = String(res.headers['content-encoding'] || '').trim().toLowerCase();
  const z = enc === 'gzip' || enc === 'x-gzip' ? zlib.createGunzip()
    : enc === 'deflate' ? zlib.createInflate()
    : enc === 'br' ? zlib.createBrotliDecompress()
    : null;
  if (!z) return enc && enc !== 'identity' ? null : res;
  // pipeline : une erreur ou un arrêt d'un côté détruit l'autre (pas de lecture suspendue).
  pipeline(res, z, () => {});
  return z;
}

export function lireHttpEpinglee(url: URL, ip: string, init: InitEpinglee): Promise<ReponseEpinglee> {
  const famille = isIP(ip);
  if (famille !== 4 && famille !== 6) return Promise.reject(new Error('adresse épinglée invalide'));
  const mod = url.protocol === 'https:' ? https : url.protocol === 'http:' ? http : null;
  if (!mod) return Promise.reject(new Error('http ou https seulement'));
  const hote = url.hostname.replace(/^\[|\]$/g, '');
  return new Promise((resoudre, rejeter) => {
    const req = mod.request({
      protocol: url.protocol,
      hostname: hote,
      port: url.port || undefined,
      path: (url.pathname || '/') + url.search,
      method: 'GET',
      headers: { ...init.headers, 'Accept-Encoding': 'gzip, deflate, br' },
      signal: init.signal,
      agent: false,
      // Toute résolution du nom rend l'adresse contrôlée, et elle seule.
      lookup: ((_nom: string, options: any, rappel: any) => {
        if (options && options.all) rappel(null, [{ address: ip, family: famille }]);
        else rappel(null, ip, famille);
      }) as any,
      ...(url.protocol === 'https:' && !isIP(hote) ? { servername: hote } : {}),
    }, (res) => {
      const flux = decompresser(res);
      if (!flux) { res.destroy(); rejeter(new Error('encodage de réponse non pris en charge')); return; }
      const statut = res.statusCode || 0;
      resoudre({
        status: statut,
        ok: statut >= 200 && statut < 300,
        headers: {
          get: (n: string) => {
            const v = res.headers[n.toLowerCase()];
            return v === undefined ? null : Array.isArray(v) ? v.join(', ') : String(v);
          },
        },
        body: Readable.toWeb(flux) as unknown as ReadableStream<Uint8Array>,
      });
    });
    req.on('error', rejeter);
    req.end();
  });
}
