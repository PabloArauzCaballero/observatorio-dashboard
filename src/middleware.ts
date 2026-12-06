import { NextResponse, type NextRequest } from 'next/server';
import { decidePortalRoute } from '@/lib/admin/portal-host';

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
 * `ADMIN_HOST` es el nombre de host, sin esquema (p. ej. `portal.ejemplo.com`).
 * Sin la variable este archivo no hace nada, de modo que el sitio público y los
 * entornos locales quedan exactamente como estaban.
 */
export function middleware(request: NextRequest): NextResponse {
  const decision = decidePortalRoute({
    portalHost: process.env.ADMIN_HOST,
    forwardedHost: request.headers.get('x-forwarded-host'),
    host: request.headers.get('host'),
    pathname: request.nextUrl.pathname,
    forwardedProto: request.headers.get('x-forwarded-proto'),
  });
  return decision.action === 'redirect'
    ? NextResponse.redirect(decision.location)
    : NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image).*)'],
};
