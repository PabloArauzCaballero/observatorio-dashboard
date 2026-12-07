/*
 * Un solo reemplazo: el OpenAPI que lee el compositor de la guía pasa por un
 * doble que puede fallar a pedido (`dobles/contrato-fallible.mjs`). Todo lo
 * demás lo resuelven los ganchos de `hooks.mjs`, ya registrados por `cargar.mjs`.
 */
export async function initialize(datos) {
  doble = datos.doble;
}

let doble = '';

export async function resolve(especificador, contexto, siguiente) {
  if (especificador === '@/app/api/v1/openapi.json/route') {
    return { url: doble, shortCircuit: true };
  }
  return siguiente(especificador, contexto);
}
