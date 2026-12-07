/*
 * `next/headers` para las pruebas: `cookies()` fuera de una petición de Next
 * lanza. Aquí lee de una tabla que la prueba llena con `fijarCookies`.
 * Lo carga `_resolver-next-headers.mjs`; solo para pruebas.
 */
const CLAVE = Symbol.for('observatorio.pruebas.cookies');
const tabla = () => (globalThis[CLAVE] ??= new Map());

export const fijarCookies = (objeto) => {
  tabla().clear();
  for (const [nombre, valor] of Object.entries(objeto)) tabla().set(nombre, valor);
};

export async function cookies() {
  return {
    get: (nombre) => (tabla().has(nombre) ? { name: nombre, value: tabla().get(nombre) } : undefined),
    set: (nombre, valor) => void tabla().set(nombre, valor),
    delete: (nombre) => void tabla().delete(nombre),
  };
}

export async function headers() {
  return new Headers();
}
