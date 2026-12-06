import { CORS_HEADERS, notFoundResponse } from '@/lib/api-v1/errores';

/**
 * Toda ruta de `/api/v1` que la API no tiene: un 404 en JSON, no la página HTML
 * del tablero. Las rutas con nombre propio (`uso`, `series`…) tienen prioridad
 * sobre este comodín; el método no permitido en ellas lo contesta `middleware.ts`.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export function GET(request: Request): Response {
  return notFoundResponse(new URL(request.url).pathname);
}
