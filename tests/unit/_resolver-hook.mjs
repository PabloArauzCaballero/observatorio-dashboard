/* El gancho que registra `_resolver-ts.mjs`. Corre en el hilo de carga de módulos. */
let srcUrl = '';

export function initialize(data) {
  srcUrl = data.srcUrl;
}

const needsTs = (specifier) =>
  (/^\.{1,2}\//u.test(specifier) || specifier.startsWith('file:')) && !/\.[a-z]+$/u.test(specifier);

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'server-only') return { url: 'data:text/javascript,', shortCircuit: true };
  if (specifier.startsWith('@/')) specifier = new URL(specifier.slice(2), srcUrl).href;
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    // Next publica `next/server`, `next/headers`… como `.js` y Node ESM exige la extensión.
    if (error && error.code === 'ERR_MODULE_NOT_FOUND' && /^next\/[a-z-]+$/u.test(specifier)) {
      return nextResolve(`${specifier}.js`, context);
    }
    if (error && error.code === 'ERR_MODULE_NOT_FOUND' && needsTs(specifier)) {
      return nextResolve(`${specifier}.ts`, context);
    }
    throw error;
  }
}
