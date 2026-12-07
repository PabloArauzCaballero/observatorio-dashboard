/**
 * El latido de los avisos y del correo: qué se anota de cada corrida y cómo se
 * lee para decidir si hay que alertar.
 *
 * Puro —sin Next ni red— para probarlo con `node --test` y relojes fijos. El
 * estado vive en `./latido`; aquí solo están las formas y las reglas.
 *
 * Nada de lo anotado lleva datos personales: ni correos, ni identificadores de
 * cuenta, ni el cuerpo de lo que contestó Resend. Solo cifras, el código HTTP
 * y la hora.
 */

/** Pasado este tiempo sin una corrida de avisos, se alerta. La tarea es cada hora. */
export const STALE_AFTER_MS = 3 * 60 * 60 * 1000;

/** Un fallo de Resend sin un envío bueno después se sigue mostrando como alerta este tiempo. */
export const MAIL_FAILURE_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface NoticeTotals {
  candidates: number;
  due: number;
  alreadySent: number;
  sent: number;
  mailFailed: number;
  claimFailed: number;
}

/** Una corrida de la ruta de avisos, tal como se anota. */
export interface NoticesRunRecord {
  /** ISO. */
  at: string;
  /** La ruta contestó 200 con su resumen. */
  ok: boolean;
  /** Con qué código HTTP terminó la corrida. */
  httpStatus: number;
  /** El código de error de la ruta (`CORE_UNAVAILABLE`, `MAIL_NOT_CONFIGURED`…); `null` si salió bien. */
  errorCode: string | null;
  durationMs: number;
  totals: NoticeTotals | null;
}

export interface MailFailureRecord {
  /** ISO. */
  at: string;
  /** El código HTTP de Resend, o `null` si no contestó. */
  status: number | null;
}

/** Peticiones a la ruta de avisos rechazadas por portador malo. Solo cuenta y hora: ni IP ni cabeceras. */
export interface UnauthorizedRecord {
  count: number;
  /** ISO de la última. */
  lastAt: string;
}

export interface HeartbeatSnapshot {
  /** ISO: cuándo arrancó este proceso. Sin corrida registrada, el reloj de la alerta parte de aquí. */
  processStartedAt: string;
  lastRun: NoticesRunRecord | null;
  /** 401 desde que arrancó el proceso. Ausente o `null`: ninguno. */
  unauthorized?: UnauthorizedRecord | null;
  mail: {
    lastFailure: MailFailureRecord | null;
    failuresSinceStart: number;
    /** ISO del último envío que Resend aceptó. */
    lastSuccessAt: string | null;
  };
}

export type FindingLevel = 'ok' | 'warn' | 'bad';

export interface HeartbeatFinding {
  level: FindingLevel;
  message: string;
}

export interface HeartbeatConfig {
  secret: boolean;
  core: boolean;
  mail: boolean;
  /**
   * El enlace de los avisos tiene un origen público seguro (ver
   * `linkOriginProblem`). Ausente se toma como que sí; `false` frena la corrida.
   */
  origin?: boolean;
}

const sumar = (counts: Record<string, number>): number =>
  Object.values(counts).reduce((total, n) => total + n, 0);

/** El resumen de una corrida colapsado a cifras sin desglose por tipo de aviso. */
export function totalsOf(summary: {
  candidates: number;
  due: Record<string, number>;
  alreadySent: Record<string, number>;
  sent: Record<string, number>;
  mailFailed: Record<string, number>;
  claimFailed: Record<string, number>;
}): NoticeTotals {
  return {
    candidates: summary.candidates,
    due: sumar(summary.due),
    alreadySent: sumar(summary.alreadySent),
    sent: sumar(summary.sent),
    mailFailed: sumar(summary.mailFailed),
    claimFailed: sumar(summary.claimFailed),
  };
}

/** «hace 4 h 10 min», en español y sin decimales. */
export function agoLabel(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 1) return 'hace menos de un minuto';
  if (minutes < 60) return `hace ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 48) return rest ? `hace ${hours} h ${rest} min` : `hace ${hours} h`;
  return `hace ${Math.floor(hours / 24)} días`;
}

const timeOf = (iso: string): number => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : Number.NaN;
};

/**
 * Lo que se dice de Resend: el último fallo (código y hora, sin destinatario) y
 * si un envío posterior salió bien. Vacío si nunca falló.
 */
export function mailFindings(
  snapshot: HeartbeatSnapshot,
  now: Date = new Date(),
): HeartbeatFinding[] {
  const findings: HeartbeatFinding[] = [];
  const nowMs = now.getTime();
  const failure = snapshot.mail.lastFailure;
  if (failure) {
    const failedAt = timeOf(failure.at);
    const okAt = snapshot.mail.lastSuccessAt ? timeOf(snapshot.mail.lastSuccessAt) : Number.NaN;
    const recovered = Number.isFinite(okAt) && Number.isFinite(failedAt) && okAt > failedAt;
    const what =
      failure.status === null ? 'no contestó' : `rechazó el envío con HTTP ${failure.status}`;
    if (!recovered) {
      const recent = Number.isFinite(failedAt) && nowMs - failedAt <= MAIL_FAILURE_WINDOW_MS;
      findings.push({
        level: recent ? 'bad' : 'warn',
        message: `Resend ${what} (${failure.at}) y no hubo un envío bueno después. Con 401 o 403 revisar la llave; con 402 o 429, el saldo o el límite; con 422, el dominio del remitente.`,
      });
    } else {
      findings.push({
        level: 'warn',
        message: `Resend ${what} el ${failure.at}, pero un envío posterior salió bien. Fallos desde el arranque: ${snapshot.mail.failuresSinceStart}.`,
      });
    }
  }

  return findings;
}

/**
 * Lo que `/admin/health` debe decir de los avisos y del correo.
 *
 * Cada hallazgo es una frase completa con su nivel. Sin hallazgos en `bad` ni
 * `warn`, queda uno solo en `ok`.
 */
export function evaluateHeartbeat(
  snapshot: HeartbeatSnapshot,
  config: HeartbeatConfig,
  now: Date = new Date(),
): HeartbeatFinding[] {
  const findings: HeartbeatFinding[] = [];
  const nowMs = now.getTime();

  if (!config.secret) {
    findings.push({
      level: 'bad',
      message:
        'AVISOS_SECRET no está fijada: la ruta de avisos responde 503 y ningún aviso sale, aunque la tarea programada exista.',
    });
  }
  if (!config.core) {
    findings.push({
      level: 'bad',
      message: 'CORE_API_URL o ADMIN_JWT_PRIVATE_KEY faltan: la corrida no puede leer las cuentas.',
    });
  }
  if (!config.mail) {
    findings.push({
      level: 'bad',
      message:
        'RESEND_API_KEY o SERVICIOS_CORREO_REMITENTE faltan: la corrida no reclama ningún aviso para no perderlo.',
    });
  }

  if (config.origin === false) {
    findings.push({
      level: 'bad',
      message:
        'SITE_ORIGIN no está definida y este entorno no es producción: la corrida no reclama ningún aviso, porque sus enlaces apuntarían a datosbolivia.com. Fijar SITE_ORIGIN y reiniciar.',
    });
  }

  const reference = snapshot.lastRun
    ? timeOf(snapshot.lastRun.at)
    : timeOf(snapshot.processStartedAt);
  const age = Number.isFinite(reference) ? nowMs - reference : Number.NaN;
  const rejected = snapshot.unauthorized && snapshot.unauthorized.count > 0 ? snapshot.unauthorized : null;
  if (snapshot.lastRun === null) {
    if (Number.isFinite(age) && age > STALE_AFTER_MS) {
      findings.push({
        level: 'bad',
        message: rejected
          ? `Ninguna corrida de avisos desde que arrancó el proceso (${agoLabel(age)}), pero la ruta SÍ recibió ${rejected.count} petición(es) con una credencial no válida (la última ${rejected.lastAt}): la tarea llega y su AVISOS_SECRET no coincide con la de esta aplicación (o es alguien más golpeando la ruta).`
          : `Ninguna corrida de avisos desde que arrancó el proceso (${agoLabel(age)}). La tarea programada de Coolify no existe, no corre o no llega a la ruta.`,
      });
    } else {
      findings.push({
        level: 'warn',
        message:
          'Todavía no hubo ninguna corrida desde que arrancó el proceso. El registro se pierde en cada reinicio; si pasan más de 3 h sin corrida se marca como caída.',
      });
    }
  } else {
    if (Number.isFinite(age) && age > STALE_AFTER_MS) {
      findings.push({
        level: 'bad',
        message: `La última corrida de avisos fue ${agoLabel(age)}: pasaron más de 3 h y la tarea es cada hora.`,
      });
    }
    if (!snapshot.lastRun.ok) {
      findings.push({
        level: 'bad',
        message: `La última corrida terminó en error (HTTP ${snapshot.lastRun.httpStatus}${
          snapshot.lastRun.errorCode ? `, ${snapshot.lastRun.errorCode}` : ''
        }).`,
      });
    } else if (snapshot.lastRun.totals && snapshot.lastRun.totals.mailFailed > 0) {
      findings.push({
        level: 'warn',
        message: `La última corrida no pudo mandar ${snapshot.lastRun.totals.mailFailed} correo(s); se reintentan en la hora siguiente.`,
      });
    }
  }

  if (rejected && snapshot.lastRun !== null) {
    findings.push({
      level: 'warn',
      message: `La ruta de avisos rechazó ${rejected.count} petición(es) por credencial no válida desde el arranque (la última ${rejected.lastAt}). Si la tarea programada corre bien, es alguien más golpeando la ruta.`,
    });
  }

  findings.push(...mailFindings(snapshot, now));

  if (findings.length === 0) {
    const last = snapshot.lastRun;
    findings.push({
      level: 'ok',
      message: last
        ? `Última corrida ${agoLabel(nowMs - timeOf(last.at))}, sin fallos de correo anotados.`
        : 'Sin novedades.',
    });
  }
  return findings;
}

/** El peor nivel de una lista de hallazgos. */
export function worstLevel(findings: readonly HeartbeatFinding[]): FindingLevel {
  if (findings.some((finding) => finding.level === 'bad')) return 'bad';
  if (findings.some((finding) => finding.level === 'warn')) return 'warn';
  return 'ok';
}
