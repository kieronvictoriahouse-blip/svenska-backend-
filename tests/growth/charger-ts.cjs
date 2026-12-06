/* Charge un module TypeScript du dépôt pour un test node:test, sans
   build ni Next : transpilation à la volée par le compilateur du dépôt
   (même méthode que les tests du Conversion Engine). Les imports
   relatifs et « @/… » vers d'autres fichiers .ts sont chargés de la même
   façon ; les autres modules (supabase-js…) peuvent être remplacés par
   des doublures via `doublures`. */
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const ts = require('typescript');

const racine = path.resolve(__dirname, '../..');

function resoudre(depuis, specifier) {
  let base;
  if (specifier.startsWith('@/')) base = path.join(racine, 'src', specifier.slice(2));
  else if (specifier.startsWith('.')) base = path.resolve(path.dirname(depuis), specifier);
  else return null;
  for (const c of [base + '.ts', base + '.tsx', path.join(base, 'index.ts'), base]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  throw new Error('Module introuvable : ' + specifier + ' (depuis ' + depuis + ')');
}

function chargerTs(fichier, doublures = {}, cache = new Map()) {
  const absolu = path.isAbsolute(fichier) ? fichier : path.join(racine, fichier);
  if (cache.has(absolu)) return cache.get(absolu).exports;
  const sortie = ts.transpileModule(fs.readFileSync(absolu, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    fileName: absolu,
  });
  const m = new Module(absolu, module);
  m.filename = absolu;
  m.paths = Module._nodeModulePaths(path.dirname(absolu));
  cache.set(absolu, m);
  m.require = (specifier) => {
    if (Object.prototype.hasOwnProperty.call(doublures, specifier)) return doublures[specifier];
    const local = resoudre(absolu, specifier);
    if (local && /\.tsx?$/.test(local)) return chargerTs(local, doublures, cache);
    return require(Module._resolveFilename(local || specifier, m));
  };
  m._compile(sortie.outputText, absolu);
  return m.exports;
}

module.exports = { chargerTs, racine };
