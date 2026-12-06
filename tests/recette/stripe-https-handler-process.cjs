const fs = require('node:fs');
const http = require('node:http');
const { join } = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const root = join(process.cwd(), 'src');
const route = '/api/webhook/stripe';
const port = Number(process.argv[2]);
if (process.env.CONVERSION_RECIPE_MODE !== '1' || !Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('Lanceur du webhook réservé à la recette locale');
}

const load = Module._load;
Module._load = function (name, parent, isMain) {
  return load.call(this, name.startsWith('@/') ? join(root, name.slice(2)) : name, parent, isMain);
};
require.extensions['.ts'] = (module, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  module._compile(outputText, filename);
};
const { POST } = require(join(root, 'app', 'api', 'webhook', 'stripe', 'route.ts'));

const server = http.createServer(async (req, res) => {
  if (req.url === '/api/public-config' && req.method === 'GET') return res.writeHead(204).end();
  if (req.url !== route || req.method !== 'POST') return res.writeHead(404).end();
  try {
    let size = 0;
    const chunks = [];
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > 192 * 1024) return res.writeHead(413, { Connection: 'close' }).end();
      chunks.push(chunk);
    }
    const result = await POST(new Request('http://127.0.0.1:' + port + route, {
      method: 'POST', headers: req.headers, body: Buffer.concat(chunks),
    }));
    res.writeHead(result.status, Object.fromEntries(result.headers));
    res.end(Buffer.from(await result.arrayBuffer()));
  } catch {
    res.writeHead(500).end();
  }
});
server.listen(port, '127.0.0.1');
