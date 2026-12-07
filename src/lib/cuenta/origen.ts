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

/** Lo que decide si el origen predeterminado (producción) puede salir en un enlace. */
export interface OriginPolicyEnv extends OriginEnv {
  NODE_ENV?: string | undefined;
  /**
   * `ADMIN_ENVIRONMENT_LABEL`: «test», «dev», «producción»… Solo una etiqueta de
   * producción EXPLÍCITA cuenta como producción; vacía = entorno desconocido.
   */
  ADMIN_ENVIRONMENT_LABEL?: string | undefined;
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

const PRODUCTION_LABELS = new Set(['produccion', 'producción', 'production', 'prod', 'prd']);

/**
 * Si este proceso es PRODUCCIÓN, y solo si lo DICE: `NODE_ENV=production` y una
 * etiqueta de entorno de producción EXPLÍCITA (`ADMIN_ENVIRONMENT_LABEL` =
 * produccion, production, prod o prd). Las imágenes de test y de producción se
 * construyen igual y las dos corren con `NODE_ENV=production`, así que ese valor
 * solo descarta el desarrollo local. Una etiqueta vacía es un entorno
 * DESCONOCIDO, no producción: fallar abierto aquí mandaría a un cliente de test
 * a https://datosbolivia.com con un token que solo existe en test.
 */
export function isProductionDeployment(env: OriginPolicyEnv): boolean {
  if (env.NODE_ENV !== 'production') return false;
  const label = env.ADMIN_ENVIRONMENT_LABEL?.trim().toLowerCase();
  return label !== undefined && PRODUCTION_LABELS.has(label);
}

/**
 * Por qué un enlace de correo NO debe salir con este origen, o `null` si puede.
 *
 * Con el origen predeterminado (`source === 'default'`) el enlace apunta a
 * https://datosbolivia.com. En producción eso es lo correcto; en test o en
 * desarrollo manda al cliente a donde su cuenta no existe y le entrega allí un
 * token de un solo uso. Falla CERRADO: sin `SITE_ORIGIN` válida y sin etiqueta de
 * producción explícita (ver `isProductionDeployment`) no se emite ningún enlace.
 */
export function linkOriginProblem(resolved: ResolvedOrigin, env: OriginPolicyEnv): string | null {
  if (resolved.source !== 'default') return null;
  if (isProductionDeployment(env)) return null;
  return `SITE_ORIGIN no está definida y este entorno no declara ser producción: el enlace apuntaría a ${resolved.origin}, donde la cuenta puede no existir. Fijar SITE_ORIGIN=https://<dirección pública de este entorno> (o, solo en producción, ADMIN_ENVIRONMENT_LABEL=produccion) en las dos aplicaciones y reiniciar; mientras tanto no se emiten enlaces.`;
}

/**
 * Si el portador de la tarea de avisos puede viajar a este origen: `https:` sí;
 * `http:` solo hacia esta misma máquina (la IP cruda de Contabo por el 3050 va
 * en claro y el secreto quedaría a la vista de la red).
 */
export function secretMayTravelTo(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol === 'https:') return true;
    if (url.protocol !== 'http:') return false;
    const host = url.hostname.toLowerCase();
    return host === 'localhost' || host === '[::1]' || host === '::1' || /^127(?:\.\d{1,3}){3}$/u.test(host);
  } catch {
    return false;
  }
}

/** El entorno del proceso para la política de enlaces. */
export function originPolicyEnvFromProcess(): OriginPolicyEnv {
  return {
    NODE_ENV: process.env.NODE_ENV,
    ADMIN_ENVIRONMENT_LABEL: process.env.ADMIN_ENVIRONMENT_LABEL,
    ADMIN_HOST: process.env.ADMIN_HOST,
  };
}

/**
 * Por qué no se puede emitir un enlace de correo ahora (con las variables del
 * proceso), o `null`. Se consulta ANTES de crear la cuenta, emitir el token o
 * reclamar el aviso: lo que ya se hizo no se deshace.
 */
export function linkOriginProblemFromProcess(request?: {
  host: string | null | undefined;
  proto?: string | null | undefined;
}): string | null {
  return linkOriginProblem(siteOriginFromProcess(request), originPolicyEnvFromProcess());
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
