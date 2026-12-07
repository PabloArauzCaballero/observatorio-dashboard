/* El gancho de `_resolver-next-headers.mjs`: `next/headers` se resuelve al doble de pruebas. */
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'next/headers') {
    return { url: new URL('./_next-headers-falso.mjs', import.meta.url).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}
