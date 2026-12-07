import { NextResponse, type NextRequest } from 'next/server';
import { portalDecisionFor } from '@/lib/admin/portal-host';
import { methodNotAllowedResponse } from '@/lib/api-v1/errores';

/**
 * El dominio del portal administrativo solo sirve el portal.
 *
 * El mismo despliegue atiende el sitio público y `/admin`. Sin esto, abrir la
 * raíz del dominio del portal mostraba el tablero público: quien llega ahí
 * viene a iniciar sesión, así que todo lo que no sea del portal lo manda al
 * formulario de acceso (que a su vez reenvía a `/admin` si ya hay sesión).
 * Excepción: los enlaces de activación y de recuperación que recibe un cliente
 * (`/cuenta/activar`, `/cuenta/recuperar`) no rebotan al acceso de operadores.
 * La decisión está en `src/lib/admin/portal-host.ts`, con sus pruebas.
 *
 * CONTRATO con la rama `fix/api-v1-limites` (#25): ese PR agrega, como PRIMERA
 * sentencia de `middleware()`, el 405 JSON de los métodos que `/api/v1` no
 * admite (`methodNotAllowedResponse`), y por eso la firma de retorno es
 * `NextResponse | Response`. Ya está integrado: esa sentencia va ANTES del
 * bloque del portal de abajo; `portalDecisionFor` no depende de ella ni la
 * estorba (ver su comentario). `tests/unit/middleware.test.mjs` comprueba el
 * orden en este archivo.
 *
 * `ADMIN_HOST` es el nombre de host, sin esquema (p. ej. `portal.ejemplo.com`).
 * Sin la variable este archivo no hace nada, de modo que el sitio público y los
 * entornos locales quedan exactamente como estaban.
 */
/**
 * `/api/v1` solo se lee. Un método que ninguna ruta exporta lo contestaría Next
 * con un 405 sin cuerpo; aquí sale en JSON, como el resto de los errores de la
 * API. (Las rutas que no existen las contesta `src/app/api/v1/[[...ruta]]`, también `/api/v1` y `/api/v1/` a secas.)
 */
const V1_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function middleware(request: NextRequest): NextResponse | Response {
  const { pathname: path } = request.nextUrl;
  if ((path === '/api/v1' || path.startsWith('/api/v1/')) && !V1_METHODS.has(request.method)) {
    return methodNotAllowedResponse(request.method);
  }
  const decision = portalDecisionFor(request, process.env.ADMIN_HOST);
  return decision.action === 'redirect'
    ? NextResponse.redirect(decision.location)
    : NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image).*)'],
};
