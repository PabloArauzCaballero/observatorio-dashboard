/**
 * La forma de todo error de `/api/v1`: JSON en castellano, con CORS y sin caché.
 *
 * Puro —sin `server-only`, sin importar nada— para que lo usen el
 * `middleware` (que corre en el runtime edge), las rutas y las pruebas con
 * `node --test`.
 */

/** Los encabezados propios que un cliente en el navegador necesita poder leer. */
export const EXPOSED_HEADERS = [
  'X-Cupo-Limite',
  'X-Cupo-Restante',
  'X-Cupo-Reinicio',
  'Retry-After',
  'X-Siguiente',
  'X-Tope-Lugares',
  'X-Lectura-Truncada',
  'X-Aviso-Ciudad',
] as const;

/** Permitir `GET` desde cualquier origen con la llave en `Authorization`. */
export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Authorization',
  'Access-Control-Expose-Headers': EXPOSED_HEADERS.join(', '),
  'Access-Control-Max-Age': '86400',
};

/** Un error de la API: siempre JSON, siempre con CORS y sin caché. */
export function apiError(
  status: number,
  error: string,
  headers: Record<string, string>,
  extra: Record<string, unknown> = {},
): Response {
  return Response.json(
    { error, ...extra },
    { status, headers: { ...CORS_HEADERS, ...headers, 'Cache-Control': 'no-store' } },
  );
}

/** Una ruta que la API no tiene (404), con la pista de dónde está el contrato. */
export function notFoundResponse(pathname: string): Response {
  return apiError(
    404,
    `No existe la ruta «${pathname.slice(0, 120)}» en la API. Las rutas están en /api/v1/openapi.json.`,
    {},
  );
}

/** Un método que la API no ofrece (405): solo se lee, con GET. */
export function methodNotAllowedResponse(method: string): Response {
  return apiError(
    405,
    `La API es de solo lectura: el método ${method.slice(0, 16)} no está permitido. Se usa GET.`,
    { Allow: 'GET, HEAD, OPTIONS' },
  );
}
