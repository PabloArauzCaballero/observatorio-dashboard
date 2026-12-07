/**
 * La decisión del middleware del portal, sin Next: qué hacer con una petición
 * según el host y la ruta. Pura para probarla con `node --test`.
 *
 * El dominio del portal solo sirve el portal; todo lo demás se manda al
 * formulario de acceso de operadores. Con UNA excepción deliberada: las páginas
 * que un CLIENTE abre desde un enlace de correo —fijar la contraseña
 * (`/cuenta/activar`) y pedir otro enlace (`/cuenta/recuperar`)— y las dos rutas
 * de API que esas páginas llaman. Si un enlace llegara al host del portal (el
 * origen público mal configurado, un correo viejo), el cliente vería el
 * formulario de operadores y creería que su enlace no sirve. El arreglo de
 * fondo es que los enlaces salgan con el origen público (`SITE_ORIGIN`, ver
 * `src/lib/cuenta/origen.ts`); esto evita que el error sea además mudo.
 *
 * El resto del área de cliente (`/cuenta`, `/cuenta/ingresar`) NO se abre aquí:
 * termina de fijar la contraseña y la persona sigue en el sitio público.
 */

/** Lo que pertenece al portal: sigue su camino. */
export const PORTAL_PREFIXES = ['/admin', '/api/admin', '/api/analytics', '/_next'] as const;

/** Lo que un cliente abre desde un enlace de correo: sigue su camino también en el host del portal. */
export const CUSTOMER_LINK_PREFIXES = [
  '/cuenta/activar',
  '/cuenta/recuperar',
  '/api/cuenta/activar',
  '/api/cuenta/recuperar',
] as const;

export type PortalDecision = { action: 'next' } | { action: 'redirect'; location: string };

const hostOf = (value: string | null | undefined): string =>
  (value ?? '').split(',')[0]?.trim().toLowerCase().replace(/:\d+$/u, '') ?? '';

const underPrefix = (pathname: string, prefixes: readonly string[]): boolean =>
  prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

export function decidePortalRoute(input: {
  /** `ADMIN_HOST`, sin esquema. Vacío o ausente: el middleware no hace nada. */
  portalHost: string | undefined;
  forwardedHost: string | null;
  host: string | null;
  pathname: string;
  forwardedProto: string | null;
}): PortalDecision {
  const portalHost = input.portalHost?.trim().toLowerCase();
  if (!portalHost) return { action: 'next' };

  const forwarded = (input.forwardedHost ?? input.host ?? '').split(',')[0]?.trim() ?? '';
  if (hostOf(forwarded) !== portalHost) return { action: 'next' };

  const { pathname } = input;
  if (underPrefix(pathname, PORTAL_PREFIXES) || underPrefix(pathname, CUSTOMER_LINK_PREFIXES)) {
    return { action: 'next' };
  }
  // Archivos estáticos (favicon, imágenes, mapas) llevan extensión.
  if (/\.[a-z0-9]+$/iu.test(pathname)) return { action: 'next' };

  // Detrás del proxy `request.url` trae el host interno del contenedor, no el
  // que escribió la persona: la redirección se arma con el host público.
  // `X-Forwarded-Proto` solo puede ser http o https; cualquier otra cosa (un
  // esquema inventado, texto basura) se trata como https.
  const given = input.forwardedProto?.split(',')[0]?.trim().toLowerCase();
  const proto = given === 'http' || given === 'https' ? given : 'https';
  try {
    return {
      action: 'redirect',
      location: new URL('/admin/login', `${proto}://${forwarded}`).toString(),
    };
  } catch {
    // Un host con puerto fuera de rango o caracteres que no son de un host
    // (`x-forwarded-host: portal.ejemplo.com:99999`) hacía lanzar `new URL` y
    // la petición terminaba en 500. Sin una dirección válida no se redirige.
    return { action: 'next' };
  }
}

/** Lo que `decidePortalRoute` lee de una petición: las cabeceras y la ruta. */
export interface PortalRequestLike {
  headers: { get(name: string): string | null };
  nextUrl: { pathname: string };
}

/**
 * La decisión del portal para una petición de Next, con las cabeceras de
 * verdad. El middleware solo traduce `redirect` a una respuesta; esta función
 * existe para que el cableado de cabeceras tenga prueba sin cargar Next.
 *
 * Contrato con `/api/v1` (rama `fix/api-v1-limites`): el middleware responde
 * ANTES el 405 de los métodos que `/api/v1` no admite
 * (`if (path.startsWith('/api/v1') && !V1_METHODS.has(request.method)) return
 * methodNotAllowedResponse(request.method);` como PRIMERA sentencia) y solo
 * después llama a esta función. Aquí no hay nada que ese 405 estorbe: una ruta
 * `/api/v1/...` en el host del portal no es del portal y se manda al acceso,
 * igual que antes; en cualquier otro host, `next`.
 */
export function portalDecisionFor(
  request: PortalRequestLike,
  portalHost: string | undefined,
): PortalDecision {
  return decidePortalRoute({
    portalHost,
    forwardedHost: request.headers.get('x-forwarded-host'),
    host: request.headers.get('host'),
    pathname: request.nextUrl.pathname,
    forwardedProto: request.headers.get('x-forwarded-proto'),
  });
}
