/**
 * Lo que está mal puesto en las variables de entorno de cuentas, avisos, correo
 * y portal, dicho en frases. Puro: recibe el entorno como argumento.
 *
 * El MISMO tablero corre en dos aplicaciones (el sitio público y el portal
 * `/admin`) y de cada una solo se necesita la mitad de las variables. Por eso
 * esta lista no exige nada que no se haya empezado a configurar: señala lo que
 * está a medias (una variable sin su pareja), lo que está mal escrito y lo que
 * degrada en silencio. La tabla de quién necesita qué está en
 * `docs/operacion-cuentas-y-avisos.md` y en `.env.example`.
 *
 * Ninguna frase incluye el valor de una variable: llevan llaves privadas,
 * digests y secretos.
 */
import {
  linkOriginProblem,
  resolveSiteOrigin,
  type OriginPolicyEnv,
} from '../cuenta/origen';
import { parseOperators } from './operators-puro';

/**
 * El nombre de host y el puerto de un host o un origen. Con esquema, el puerto es
 * el escrito o el de omisión del esquema (80/443); sin esquema (`ADMIN_HOST`) es
 * el escrito, o `null` si no hay: sin puerto el portal vale para cualquiera, igual
 * que en el middleware, que compara el host de la petición sin su puerto.
 */
function authorityOf(value: string | undefined): { host: string; port: number | null } | null {
  const text = value?.split(',')[0]?.trim();
  if (!text) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//iu.test(text);
  try {
    const url = new URL(withScheme ? text : `https://${text}`);
    const host = url.hostname.toLowerCase();
    if (!host) return null;
    if (withScheme) {
      return { host, port: url.port ? Number(url.port) : url.protocol === 'http:' ? 80 : 443 };
    }
    const written = text.split('/')[0]?.match(/:(\d+)$/u);
    return { host, port: written ? Number(written[1]) : null };
  } catch {
    return null;
  }
}

/** Mismo host y, si los dos dicen puerto, mismo puerto (la misma IP con puertos distintos son dos servicios). */
function sameAuthority(
  a: { host: string; port: number | null } | null,
  b: { host: string; port: number | null } | null,
): boolean {
  if (!a || !b || a.host !== b.host) return false;
  return a.port === null || b.port === null || a.port === b.port;
}

export type ConfigLevel = 'error' | 'warn' | 'info';

export interface ConfigFinding {
  /** Estable, para probar y para buscar en el registro. */
  id: string;
  level: ConfigLevel;
  message: string;
}

export interface ConfigEnv extends OriginPolicyEnv {
  CORE_API_URL?: string | undefined;
  ADMIN_JWT_PRIVATE_KEY?: string | undefined;
  ADMIN_SESSION_SECRET?: string | undefined;
  ADMIN_OPERATORS?: string | undefined;
  ADMIN_PUBLIC_ORIGIN?: string | undefined;
  CUENTA_SESSION_SECRET?: string | undefined;
  SUBSCRIBER_SESSION_SECRET?: string | undefined;
  RESEND_API_KEY?: string | undefined;
  SERVICIOS_CORREO_REMITENTE?: string | undefined;
  AVISOS_SECRET?: string | undefined;
  SERVICIOS_CORREO_OPERADOR?: string | undefined;
  SERVICIOS_QR_URL?: string | undefined;
}

/**
 * El QR de cobro por omisión, tal como lo fija el código de cobro
 * (`cobro-puro.ts`, otra rama): debe coincidir con él. El archivo NO viaja en
 * este PR; llega en la rama de cobro.
 */
export const DEFAULT_QR_URL = '/cobro/yape-qr-tarjeta.png';

/** Lo que el chequeo no puede saber solo: si un archivo de `public/` existe. */
export interface ConfigProbes {
  /** Ruta relativa a `public/` (sin barra inicial). Ausente: no se comprueba. */
  publicFileExists?: (path: string) => boolean;
}

/** El entorno del proceso con los nombres que se revisan. */
export function configEnvFromProcess(): ConfigEnv {
  return {
    CORE_API_URL: process.env.CORE_API_URL,
    ADMIN_JWT_PRIVATE_KEY: process.env.ADMIN_JWT_PRIVATE_KEY,
    ADMIN_SESSION_SECRET: process.env.ADMIN_SESSION_SECRET,
    ADMIN_OPERATORS: process.env.ADMIN_OPERATORS,
    ADMIN_PUBLIC_ORIGIN: process.env.ADMIN_PUBLIC_ORIGIN,
    ADMIN_HOST: process.env.ADMIN_HOST,
    CUENTA_SESSION_SECRET: process.env.CUENTA_SESSION_SECRET,
    SUBSCRIBER_SESSION_SECRET: process.env.SUBSCRIBER_SESSION_SECRET,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    SERVICIOS_CORREO_REMITENTE: process.env.SERVICIOS_CORREO_REMITENTE,
    AVISOS_SECRET: process.env.AVISOS_SECRET,
    SERVICIOS_CORREO_OPERADOR: process.env.SERVICIOS_CORREO_OPERADOR,
    SERVICIOS_QR_URL: process.env.SERVICIOS_QR_URL,
    NODE_ENV: process.env.NODE_ENV,
    ADMIN_ENVIRONMENT_LABEL: process.env.ADMIN_ENVIRONMENT_LABEL,
    SITE_ORIGIN: process.env.SITE_ORIGIN,
    AVISOS_SITIO_URL: process.env.AVISOS_SITIO_URL,
    NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL,
  };
}

const has = (value: string | undefined): boolean => Boolean(value?.trim());
const SECRET_MIN = 32;

export function checkEnvironment(env: ConfigEnv, probes: ConfigProbes = {}): ConfigFinding[] {
  const findings: ConfigFinding[] = [];
  const add = (id: string, level: ConfigLevel, message: string): void => {
    findings.push({ id, level, message });
  };

  // --- Portal: la lista de operadores. ---
  if (has(env.ADMIN_OPERATORS)) {
    const { report } = parseOperators(env.ADMIN_OPERATORS);
    if (report.state === 'malformed' || report.state === 'not-a-list' || report.state === 'empty') {
      add('operators-unusable', 'error', report.message);
    } else if (report.state === 'partial') {
      add('operators-partial', 'warn', report.message);
    } else if (report.subscriptionAdmins === 0) {
      add(
        'operators-no-subscription-admin',
        'warn',
        'Ningún operador lleva el rol SUBSCRIPTION_ADMIN: /admin/clientes y /admin/pedidos responderán 403.',
      );
    }
    if (!has(env.ADMIN_SESSION_SECRET) || (env.ADMIN_SESSION_SECRET?.length ?? 0) < SECRET_MIN) {
      add(
        'admin-session-secret',
        'error',
        'ADMIN_OPERATORS está definida pero ADMIN_SESSION_SECRET falta o tiene menos de 32 caracteres: no se puede abrir sesión.',
      );
    }
  }

  // --- Núcleo: la URL y la llave van juntas. ---
  if (has(env.CORE_API_URL) !== has(env.ADMIN_JWT_PRIVATE_KEY)) {
    add(
      'core-pair',
      'error',
      has(env.CORE_API_URL)
        ? 'CORE_API_URL está definida pero falta ADMIN_JWT_PRIVATE_KEY: no se acuña el token hacia el núcleo y las cuentas, los avisos y el consumo quedan apagados.'
        : 'ADMIN_JWT_PRIVATE_KEY está definida pero falta CORE_API_URL: no hay a quién hablarle; cuentas, avisos y consumo quedan apagados.',
    );
  }
  const coreOk = has(env.CORE_API_URL) && has(env.ADMIN_JWT_PRIVATE_KEY);

  // --- Cuentas de cliente: el secreto de la cookie. ---
  if (coreOk) {
    const secrets = [
      env.CUENTA_SESSION_SECRET,
      env.SUBSCRIBER_SESSION_SECRET,
      env.ADMIN_SESSION_SECRET,
    ];
    if (!secrets.some((secret) => (secret?.trim().length ?? 0) >= SECRET_MIN)) {
      add(
        'customer-secret',
        'warn',
        'No hay secreto para la cookie de cliente (CUENTA_SESSION_SECRET, de al menos 32 caracteres): /cuenta responde «las cuentas no están disponibles».',
      );
    }
  }
  if (has(env.SUBSCRIBER_SESSION_SECRET) && !has(env.CUENTA_SESSION_SECRET)) {
    add(
      'customer-secret-alias',
      'info',
      'Se usa SUBSCRIBER_SESSION_SECRET, que es un alias: el nombre canónico es CUENTA_SESSION_SECRET.',
    );
  }

  // --- Correo. ---
  if (has(env.RESEND_API_KEY) !== has(env.SERVICIOS_CORREO_REMITENTE)) {
    add(
      'mail-pair',
      'error',
      has(env.RESEND_API_KEY)
        ? 'RESEND_API_KEY está definida pero falta SERVICIOS_CORREO_REMITENTE: no sale ningún correo.'
        : 'SERVICIOS_CORREO_REMITENTE está definida pero falta RESEND_API_KEY: no sale ningún correo.',
    );
  }
  const mailOk = has(env.RESEND_API_KEY) && has(env.SERVICIOS_CORREO_REMITENTE);

  // --- Avisos. ---
  if (has(env.AVISOS_SECRET)) {
    if ((env.AVISOS_SECRET?.trim().length ?? 0) < 16) {
      add(
        'avisos-secret-short',
        'warn',
        'AVISOS_SECRET tiene menos de 16 caracteres: generar una con `openssl rand -base64 32`.',
      );
    }
    if (!coreOk)
      add(
        'avisos-no-core',
        'error',
        'AVISOS_SECRET está definida pero el núcleo no está configurado (CORE_API_URL y ADMIN_JWT_PRIVATE_KEY): la ruta de avisos responde 503.',
      );
    if (!mailOk)
      add(
        'avisos-no-mail',
        'error',
        'AVISOS_SECRET está definida pero el correo no está configurado (RESEND_API_KEY y SERVICIOS_CORREO_REMITENTE): la ruta de avisos responde 503 y no reclama nada.',
      );
  } else if (coreOk && mailOk) {
    add(
      'avisos-no-secret',
      'warn',
      'Hay núcleo y correo pero AVISOS_SECRET falta: la ruta de avisos responde 503 y los avisos del 80 %, del vencimiento y de la gracia no salen.',
    );
  }

  // --- Origen público de los enlaces. ---
  const resolved = resolveSiteOrigin(env);
  for (const name of resolved.ignored) {
    add(
      `origin-ignored-${name}`,
      'error',
      `${name} tiene un valor que no es una dirección http(s): se ignoró.`,
    );
  }
  if ((coreOk || mailOk) && resolved.source === 'default') {
    const blocked = linkOriginProblem(resolved, env);
    // Falla cerrado: sin SITE_ORIGIN y sin etiqueta de producción explícita no
    // se emite ningún enlace (activar, recuperar, invitar, avisos).
    if (blocked) {
      add('origin-default', 'error', blocked);
    } else {
      add(
        'origin-default',
        'warn',
        `SITE_ORIGIN no está definida: los enlaces de correo (activar, recuperar, invitar, avisos) apuntan a ${resolved.origin}, porque ADMIN_ENVIRONMENT_LABEL declara producción. Fijar SITE_ORIGIN lo hace explícito.`,
      );
    }
  } else if (
    resolved.source !== 'default' &&
    resolved.source !== 'SITE_ORIGIN' &&
    resolved.source !== 'request'
  ) {
    add(
      'origin-legacy',
      'info',
      `El origen sale de ${resolved.source} (${resolved.origin}); el nombre canónico es SITE_ORIGIN, que se lee al arrancar y no se congela en el build.`,
    );
  }
  // El origen de los enlaces de cliente NO puede ser el del portal: el
  // middleware manda todo lo que no es del portal a /admin/login, así que el
  // cliente que abre su enlace de activación o recuperación (o el /cuenta al que
  // lo lleva el formulario) caería en el formulario de operadores.
  if (resolved.source !== 'default' && resolved.source !== 'request') {
    const site = authorityOf(resolved.origin);
    if (sameAuthority(site, authorityOf(env.ADMIN_HOST)) || sameAuthority(site, authorityOf(env.ADMIN_PUBLIC_ORIGIN))) {
      add(
        'origin-is-portal',
        'error',
        `El origen de los enlaces (${resolved.source}) tiene el mismo host y puerto que el portal (ADMIN_HOST o ADMIN_PUBLIC_ORIGIN): los enlaces de cliente saldrían al portal y rebotarían al login de operadores. Fijar SITE_ORIGIN con la dirección pública del sitio, distinta de la del portal, y reiniciar.`,
      );
    }
  }
  if (has(env.ADMIN_HOST) && !has(env.ADMIN_PUBLIC_ORIGIN)) {
    add(
      'admin-public-origin',
      'warn',
      'ADMIN_HOST está definida pero falta ADMIN_PUBLIC_ORIGIN: sin ella el portal no verifica el origen de las acciones de los operadores y solo se apoya en el token CSRF. Debe ser exactamente https://<ADMIN_HOST>, sin barra final.',
    );
  }

  // --- Servicios: cobro solo por Yape. ---
  // SERVICIOS_WHATSAPP, SERVICIOS_CORREO y SERVICIOS_PAGO_* son opcionales: el
  // código trae valores por omisión (QR, beneficiario, medio) y no se señalan.
  if (coreOk && !has(env.SERVICIOS_CORREO_OPERADOR)) {
    add(
      'operator-mailbox-missing',
      'warn',
      'SERVICIOS_CORREO_OPERADOR no está definida: nadie recibe por correo el aviso de un pedido nuevo ni el de un «Ya pagué» (reclamo de pago) salvo mirando /admin/pedidos y «Pagos por verificar» en /admin/clientes (las colas del portal siguen funcionando).',
    );
  }
  const qrUrl = env.SERVICIOS_QR_URL?.trim();
  if ((!qrUrl || qrUrl === DEFAULT_QR_URL) && probes.publicFileExists) {
    if (!probes.publicFileExists(DEFAULT_QR_URL.replace(/^\/+/u, ''))) {
      add(
        'qr-file-missing',
        'info',
        `El QR de cobro por omisión (${DEFAULT_QR_URL}) no está en public/: el bloque de pago dirá «Pago en configuración» hasta que se agregue ese archivo o se fije SERVICIOS_QR_URL.`,
      );
    }
  }
  return findings;
}

/** Escribe en el registro lo que `checkEnvironment` encontró; llamado al arrancar. */
export function logConfigFindings(
  findings: readonly ConfigFinding[],
  log: Pick<Console, 'error' | 'warn' | 'info'> = console,
): void {
  for (const finding of findings) {
    const line = `[config] ${finding.id}: ${finding.message}`;
    if (finding.level === 'error') log.error(line);
    else if (finding.level === 'warn') log.warn(line);
    else log.info(line);
  }
}
