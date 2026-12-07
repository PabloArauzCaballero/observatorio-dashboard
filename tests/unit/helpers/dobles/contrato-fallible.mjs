/*
 * Doble del OpenAPI de `/api/v1/openapi.json` para probar el camino de fallo de
 * la guía: `globalThis.__contratoFalla` es cuántas lecturas siguientes lanzan; el
 * resto delega en la ruta de verdad.
 */
const real = await import(new URL('../../../../src/app/api/v1/openapi.json/route.ts', import.meta.url).href);

globalThis.__contratoLecturas = 0;

export function GET(...argumentos) {
  globalThis.__contratoLecturas += 1;
  if ((globalThis.__contratoFalla ?? 0) > 0) {
    globalThis.__contratoFalla -= 1;
    throw new Error('contrato no disponible (doble de prueba)');
  }
  return real.GET(...argumentos);
}
