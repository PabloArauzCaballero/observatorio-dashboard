/*
 * Ganchos de carga para ejecutar rutas y módulos del tablero con `node --test`,
 * sin Next ni base de datos.
 *
 * Node ejecuta los `.ts` pero no entiende el alias `@/` ni las importaciones sin
 * extensión, y las rutas importan `server-only`, la base y el núcleo. Estos
 * ganchos resuelven `@/` y las rutas relativas sin extensión dentro de `src/`,
 * dejan `server-only` vacío y cambian por dobles (en `dobles/`) lo que habla con
 * el exterior. Lo que es lógica propia —la política de descargas, plans.ts, las
 * rutas mismas— se ejecuta de verdad.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let raiz = '';
let dobles = {};

export async function initialize(datos) {
  raiz = datos.raiz;
  dobles = datos.dobles;
}

const esArchivo = (ruta) => existsSync(ruta) && statSync(ruta).isFile();

function archivoDe(base) {
  for (const candidato of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), `${base}.json`]) {
    if (esArchivo(candidato)) return candidato;
  }
  return null;
}

export async function resolve(especificador, contexto, siguiente) {
  if (especificador === 'server-only') {
    return { url: 'data:text/javascript,', format: 'module', shortCircuit: true };
  }
  if (dobles[especificador]) {
    return { url: pathToFileURL(dobles[especificador]).href, shortCircuit: true };
  }
  let base = null;
  if (especificador.startsWith('@/')) base = path.join(raiz, 'src', especificador.slice(2));
  else if (
    (especificador.startsWith('./') || especificador.startsWith('../')) &&
    contexto.parentURL?.startsWith('file:') &&
    fileURLToPath(contexto.parentURL).startsWith(path.join(raiz, 'src'))
  ) {
    base = path.resolve(path.dirname(fileURLToPath(contexto.parentURL)), especificador);
  }
  if (base) {
    const archivo = archivoDe(base);
    if (archivo) {
      const clave = path.relative(raiz, archivo).replaceAll('\\', '/');
      const sinExtension = clave.replace(/\.(ts|tsx|json)$/u, '');
      const doble = dobles[clave] ?? dobles[sinExtension];
      return { url: pathToFileURL(doble ?? archivo).href, shortCircuit: true };
    }
  }
  return siguiente(especificador, contexto);
}

export async function load(url, contexto, siguiente) {
  // Un JSON de `src/` entra como módulo por defecto, sin el atributo de importación que Next no pide.
  if (url.startsWith('file:') && url.endsWith('.json') && !url.includes('/node_modules/')) {
    const texto = readFileSync(fileURLToPath(url), 'utf8');
    return { format: 'module', source: `export default ${texto};`, shortCircuit: true };
  }
  return siguiente(url, contexto);
}
