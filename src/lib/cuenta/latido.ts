import 'server-only';
import {
  evaluateHeartbeat,
  type HeartbeatConfig,
  type HeartbeatFinding,
  type HeartbeatSnapshot,
  type NoticesRunRecord,
  type UnauthorizedRecord,
} from './latido-puro';

/**
 * El estado del latido, en memoria del proceso.
 *
 * Vive en `globalThis` y no en una variable del módulo: Next puede instanciar
 * este archivo una vez por ruta, y la ruta de avisos (que escribe) y la de
 * correo (que también escribe) tienen que ver la misma anotación que la página
 * que la lee.
 *
 * Límite que hay que conocer: es memoria, y se pierde en cada reinicio o
 * despliegue. Por eso el reloj de la alerta de «sin corrida» parte del arranque
 * del proceso cuando no hay ninguna anotada, y por eso este registro NO
 * reemplaza al historial de la tarea programada de Coolify.
 */

const KEY = Symbol.for('observatorio.avisos.latido');

interface Store {
  processStartedAt: string;
  lastRun: NoticesRunRecord | null;
  lastFailure: { at: string; status: number | null } | null;
  failuresSinceStart: number;
  lastSuccessAt: string | null;
  unauthorized: UnauthorizedRecord | null;
}

function store(): Store {
  const holder = globalThis as unknown as Record<symbol, Store | undefined>;
  let current = holder[KEY];
  if (!current) {
    current = {
      processStartedAt: new Date(Date.now() - Math.round(process.uptime() * 1000)).toISOString(),
      lastRun: null,
      lastFailure: null,
      failuresSinceStart: 0,
      lastSuccessAt: null,
      unauthorized: null,
    };
    holder[KEY] = current;
  }
  return current;
}

/** Anota una corrida de la ruta de avisos. Solo cifras y códigos. */
export function recordNoticesRun(run: Omit<NoticesRunRecord, 'at'> & { at?: Date }): void {
  const { at, ...rest } = run;
  store().lastRun = { ...rest, at: (at ?? new Date()).toISOString() };
}

/**
 * Anota una petición a la ruta de avisos con portador malo: solo la cuenta y la
 * hora. Sirve para distinguir «la tarea no llega» de «llega con otra clave».
 */
export function recordUnauthorized(at: Date = new Date()): void {
  const s = store();
  s.unauthorized = { count: (s.unauthorized?.count ?? 0) + 1, lastAt: at.toISOString() };
}

/** Anota el resultado de un envío a Resend: el código HTTP o `null` si no contestó. Nunca el destinatario. */
export function recordMailOutcome(
  outcome: { ok: true } | { ok: false; status: number | null },
): void {
  const s = store();
  const now = new Date().toISOString();
  if (outcome.ok) {
    s.lastSuccessAt = now;
    return;
  }
  s.lastFailure = { at: now, status: outcome.status };
  s.failuresSinceStart += 1;
}

export function heartbeatSnapshot(): HeartbeatSnapshot {
  const s = store();
  return {
    processStartedAt: s.processStartedAt,
    lastRun: s.lastRun,
    unauthorized: s.unauthorized,
    mail: {
      lastFailure: s.lastFailure,
      failuresSinceStart: s.failuresSinceStart,
      lastSuccessAt: s.lastSuccessAt,
    },
  };
}

/** Lo que este proceso sabe y los hallazgos que se desprenden de ello. */
export function heartbeatReport(
  config: HeartbeatConfig,
  now: Date = new Date(),
): { snapshot: HeartbeatSnapshot; findings: HeartbeatFinding[] } {
  const snapshot = heartbeatSnapshot();
  return { snapshot, findings: evaluateHeartbeat(snapshot, config, now) };
}
