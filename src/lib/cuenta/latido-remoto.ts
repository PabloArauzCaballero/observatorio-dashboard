import 'server-only';
import { noticesSecret } from './avisos';
import type { HeartbeatFinding } from './latido-puro';
import { secretMayTravelTo, siteOriginFromProcess } from './origen';

/**
 * El latido de los avisos visto desde el portal.
 *
 * La tarea programada vive en la aplicación del SITIO PÚBLICO y su latido está
 * en la memoria de ese proceso; el portal `/admin` es otra aplicación. Para
 * mostrarlo en `/admin/health` el portal le pregunta al sitio por su ruta
 * `GET /api/servicios/avisos`, con el mismo `AVISOS_SECRET`. Si el portal no
 * tiene el secreto o no sabe cuál es el sitio (sin `SITE_ORIGIN`), lo dice en
 * vez de callar: consultar `https://datosbolivia.com` desde un portal de pruebas
 * mediría producción.
 */

export type RemoteHeartbeat =
  | { state: 'ok'; origin: string; findings: HeartbeatFinding[] }
  | { state: 'skipped'; reason: string }
  | { state: 'unavailable'; origin: string; level: 'warn' | 'bad'; reason: string };

const TIMEOUT_MS = 3_000;

const isFinding = (value: unknown): value is HeartbeatFinding => {
  if (typeof value !== 'object' || value === null) return false;
  const finding = value as Record<string, unknown>;
  return (
    (finding.level === 'ok' || finding.level === 'warn' || finding.level === 'bad') &&
    typeof finding.message === 'string'
  );
};

export async function remoteHeartbeat(): Promise<RemoteHeartbeat> {
  const secret = noticesSecret();
  if (!secret) {
    return {
      state: 'skipped',
      reason:
        'Este portal no tiene AVISOS_SECRET, así que no puede preguntarle al sitio público cuándo corrió la tarea de avisos. Fijarla aquí con el mismo valor.',
    };
  }
  const resolved = siteOriginFromProcess();
  if (resolved.source === 'default') {
    return {
      state: 'skipped',
      reason:
        'Este portal no sabe cuál es el sitio público (SITE_ORIGIN no está definida): consultar el predeterminado mediría producción, no este entorno.',
    };
  }
  const origin = resolved.origin;
  // El portador viaja en la cabecera: por http:// y a otra máquina quedaría a la vista de la red.
  if (!secretMayTravelTo(origin)) {
    return {
      state: 'skipped',
      reason: `SITE_ORIGIN (${origin}) es http:// y no es esta misma máquina: el portal no manda AVISOS_SECRET en claro por la red, así que no consulta el latido. Usar una dirección https:// para el sitio público o mirar el latido en ese despliegue.`,
    };
  }
  try {
    const response = await fetch(`${origin}/api/servicios/avisos`, {
      headers: { authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    });
    if (response.status === 503) {
      return {
        state: 'unavailable',
        origin,
        level: 'bad',
        reason:
          'El sitio público responde 503: allí AVISOS_SECRET no está fijada, y sin ella la ruta de avisos no corre.',
      };
    }
    if (response.status === 401) {
      return {
        state: 'unavailable',
        origin,
        level: 'bad',
        reason:
          'El sitio público rechazó el AVISOS_SECRET de este portal (401): no es el mismo valor en las dos aplicaciones.',
      };
    }
    if (!response.ok) {
      return {
        state: 'unavailable',
        origin,
        level: 'warn',
        reason: `El sitio público respondió HTTP ${response.status} al pedir el latido.`,
      };
    }
    const body = (await response.json()) as { findings?: unknown };
    const findings = Array.isArray(body.findings) ? body.findings.filter(isFinding) : [];
    if (findings.length === 0) {
      return {
        state: 'unavailable',
        origin,
        level: 'warn',
        reason: 'El sitio público respondió, pero sin el formato del latido (¿versión anterior?).',
      };
    }
    return { state: 'ok', origin, findings };
  } catch {
    return {
      state: 'unavailable',
      origin,
      level: 'warn',
      reason: 'El sitio público no respondió a tiempo al pedir el latido.',
    };
  }
}
