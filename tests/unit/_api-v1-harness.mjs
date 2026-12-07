/*
 * Para probar `authorize` y `serve` con el código real, sin Next ni el núcleo.
 *
 * Los módulos de la API se importan con alias `@/…`, sin extensión y con
 * `import 'server-only'`, que Node no entiende. Este archivo registra ganchos
 * de resolución (`module.registerHooks`) que:
 *   - reducen `server-only` a un módulo vacío;
 *   - resuelven `@/x` a `src/x.ts` y los relativos sin extensión a `.ts`;
 *   - reemplazan `@/lib/admin/core-client` por un doble que contesta lo que la
 *     prueba ponga en `globalThis.__coreDouble`;
 *   - resuelven `next/server` (y hermanos) a su `.js`, para ejecutar el
 *     middleware real con `NextRequest`.
 * No toca el sistema de archivos ni la red. Se importa UNA vez por archivo de prueba
 * y antes de importar el módulo a probar.
 */
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = new URL('../../', import.meta.url);
const src = new URL('src/', root);

const EMPTY = 'data:text/javascript,export {}';
const CORE_DOUBLE =
  'data:text/javascript,' +
  encodeURIComponent(
    'export async function callCore(path, session, init) { return globalThis.__coreDouble(path, session, init); }',
  );

function withTs(url) {
  for (const candidate of [url, `${url}.ts`, `${url}/index.ts`]) {
    const path = fileURLToPath(candidate);
    if (existsSync(path) && !path.endsWith('/') && /\.[a-z]+$/u.test(path)) return candidate;
  }
  return null;
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') return { url: EMPTY, shortCircuit: true };
    if (specifier === '@/lib/admin/core-client') return { url: CORE_DOUBLE, shortCircuit: true };
    if (specifier.startsWith('@/')) {
      const found = withTs(new URL(specifier.slice(2), src).href);
      if (found) return { url: found, shortCircuit: true };
    } else if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) {
      const found = withTs(new URL(specifier, context.parentURL).href);
      if (found) return { url: found, shortCircuit: true };
    }
    // Next publica `next/server`, `next/headers`… como `.js` y Node ESM exige la extensión.
    if (/^next\/[a-z-]+$/u.test(specifier)) return nextResolve(`${specifier}.js`, context);
    return nextResolve(specifier, context);
  },
});

export { pathToFileURL };
