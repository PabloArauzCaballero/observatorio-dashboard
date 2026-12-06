/**
 * La dirección pública del sitio, para los enlaces que viajan por correo
 * (activar la cuenta, recuperar la clave, invitar a un miembro, avisos) y para
 * el `canonical` de las páginas. UN solo resolvedor para todos esos sitios.
 *
 * Puro —ni Next, ni `server-only`, ni `node:*`— para probarlo con `node --test`
 * y para que lo importen tanto el servidor como el layout.
 *
 * Prioridad, de la primera variable con un valor válido a la última:
 *
 *  1. `SITE_ORIGIN`           la canónica. Se lee al ARRANCAR el contenedor: se
 *                             cambia en Coolify y basta reiniciar, sin reconstruir.
 *  2. `AVISOS_SITIO_URL`      el nombre anterior de los avisos; cae a la canónica.
 *  3. `NEXT_PUBLIC_SITE_URL`  la de antes del cambio. Next la FIJA AL CONSTRUIR la
 *                             imagen: si no estaba entonces, cambiarla en Coolify
 *                             no alcanza. Solo es respaldo.
 *
 * Sin ninguna válida:
 *  - si quien pide es un operador autenticado del portal (`requestHost`) y el
 *    host NO es el del portal (`ADMIN_HOST`), el host por el que llegó;
 *  - si no, `https://datosbolivia.com` (producción), y `source` lo dice con
 *    `'default'` para que `/admin/health` y el registro de arranque lo señalen.
 *
 * Nunca sale de una petición anónima: un `Host` alterado haría que el enlace de
 * recuperación de otra persona apuntara a un sitio ajeno y le entregara el token.
 */

export const DEFAULT_SITE_ORIGIN = 'https://datosbolivia.com';

/** Las variables que se miran, en orden de prioridad. */
export const ORIGIN_VARIABLES = [
  'SITE_ORIGIN',
  'AVISOS_SITIO_URL',
  'NEXT_PUBLIC_SITE_URL',
] as const;
export type OriginVariable = (typeof ORIGIN_VARIABLES)[number];

export interface OriginEnv {
  SITE_ORIGIN?: string | undefined;
  AVISOS_SITIO_URL?: string | undefined;
  NEXT_PUBLIC_SITE_URL?: string | undefined;
  ADMIN_HOST?: string | undefined;
}

export interface ResolvedOrigin {
  /** `https://host[:puerto]`, sin barra final ni ruta. */
  origin: string;
  source: OriginVariable | 'request' | 'default';
  /** Las variables que traían un valor pero no sirvieron (mal escrito, otro esquema). */
  ignored: OriginVariable[];
}

/**
 * Un origen normalizado, o `null` si el valor no sirve.
 *
 * Acepta `https://…` y `http://…` (la IP cruda por el puerto 3050 va por http),
 * y un host sin esquema se toma como https. Cualquier otro esquema
 * (`javascript:`, `ftp:`) o texto que no sea una dirección se descarta. La ruta,
 * la consulta y la barra final se pierden: solo importa el origen.
 */
export function normalizeOrigin(value: string | undefined | null): string | null {
  const text = value?.trim();
  if (!text) return null;
  // Con `://` hay esquema y se respeta (así `ftp://x` se descarta). Sin él, un
  // host —con o sin puerto— se toma como https: `test.datosbolivia.com:8443`
  // parece «esquema:ruta» y no lo es. `javascript:alert(1)` y similares caen en
  // `https://javascript:alert(1)`, que no es una dirección y se descarta.
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    // `mailto:a@b.co` se leería como usuario `mailto` en el host `b.co`.
    if (!url.hostname || url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

const hostOnly = (value: string | undefined | null): string =>
  (value ?? '').split(',')[0]?.trim().toLowerCase().replace(/:\d+$/u, '') ?? '';

export function resolveSiteOrigin(
  env: OriginEnv,
  request?: { host: string | null | undefined; proto?: string | null | undefined },
): ResolvedOrigin {
  const ignored: OriginVariable[] = [];
  for (const name of ORIGIN_VARIABLES) {
    const raw = env[name];
    if (raw === undefined || raw.trim() === '') continue;
    const origin = normalizeOrigin(raw);
    if (origin) return { origin, source: name, ignored };
    ignored.push(name);
  }

  const requestHost = request?.host?.split(',')[0]?.trim();
  if (requestHost && hostOnly(requestHost) !== hostOnly(env.ADMIN_HOST)) {
    const proto = request?.proto?.split(',')[0]?.trim().toLowerCase() === 'http' ? 'http' : 'https';
    const origin = normalizeOrigin(`${proto}://${requestHost}`);
    if (origin) return { origin, source: 'request', ignored };
  }
  return { origin: DEFAULT_SITE_ORIGIN, source: 'default', ignored };
}

/**
 * El origen con las variables del proceso. Las tres se nombran una por una:
 * Next sustituye `process.env.NEXT_PUBLIC_*` al construir y exige el acceso
 * literal para hacerlo.
 */
export function siteOriginFromProcess(request?: {
  host: string | null | undefined;
  proto?: string | null | undefined;
}): ResolvedOrigin {
  return resolveSiteOrigin(
    {
      SITE_ORIGIN: process.env.SITE_ORIGIN,
      AVISOS_SITIO_URL: process.env.AVISOS_SITIO_URL,
      NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
      ADMIN_HOST: process.env.ADMIN_HOST,
    },
    request,
  );
}
