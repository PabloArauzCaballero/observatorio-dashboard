import { HOUR_MS, admit, clientIp } from '@/lib/ip-limit';
import { noticesAreConfigured, noticesSecret, runNotices } from '@/lib/cuenta/avisos';
import { bearerMatches } from '@/lib/cuenta/avisos-puro';
import { heartbeatReport, recordNoticesRun, recordUnauthorized } from '@/lib/cuenta/latido';
import { totalsOf } from '@/lib/cuenta/latido-puro';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStore = { 'cache-control': 'no-store' };

const refuse = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } }, { status, headers: noStore });

/** Los 401 que cuentan por hora: por dirección y entre todas (una ráfaga no infla el contador ni tapa al cron legítimo). */
const UNAUTHORIZED_PER_ADDRESS = 10;
const UNAUTHORIZED_IN_TOTAL = 100;

/**
 * Anota un 401 en el latido SOLO mientras no pase de los topes: un cron mal
 * configurado da 1 por hora; mil 401 de un tercero serían ruido que ahoga esa
 * señal. La respuesta es 401 igual; lo que se limita es el conteo.
 */
function countUnauthorized(request: Request): void {
  if (!admit('avisos-401', clientIp(request), UNAUTHORIZED_PER_ADDRESS, HOUR_MS).ok) return;
  if (!admit('avisos-401-total', 'todas', UNAUTHORIZED_IN_TOTAL, HOUR_MS).ok) return;
  recordUnauthorized();
}

/**
 * Una corrida que falló por configuración o por el núcleo queda anotada con su
 * código: es la prueba de que la tarea programada SÍ llega, y de por qué no
 * avanza. Los 401 NO entran como corrida (podría ser cualquiera golpeando la
 * ruta), pero se cuentan aparte —`recordUnauthorized`, solo cuenta y hora— para
 * que `/admin/health` distinga «la tarea no llega» de «llega con otra clave».
 */
function refuseAndRecord(status: number, code: string, message: string, startedAt: number): Response {
  recordNoticesRun({ ok: false, httpStatus: status, errorCode: code, durationMs: Date.now() - startedAt, totals: null });
  return refuse(status, code, message);
}

/**
 * La corrida de avisos a clientes: consumo al 80 %, vencimiento en cinco días
 * y periodo de gracia. La llama cada hora una tarea programada de Coolify con
 * `Authorization: Bearer $AVISOS_SECRET`; nadie más tiene por qué llamarla.
 * El comando de la tarea y la alerta están en `docs/operacion-cuentas-y-avisos.md`.
 *
 * Responde con cifras y nada más: ni correos ni identificadores de cuenta, que
 * quedarían en el registro de la tarea. Los totales de la última corrida
 * también quedan en el latido (`GET`, abajo) para `/admin/health`.
 */
export async function POST(request: Request): Promise<Response> {
  const startedAt = Date.now();
  const secret = noticesSecret();
  if (!secret) return refuse(503, 'NOT_CONFIGURED', 'Los avisos no están configurados en este despliegue.');
  if (!bearerMatches(request.headers.get('authorization'), secret)) {
    countUnauthorized(request);
    return refuse(401, 'UNAUTHORIZED', 'Credencial no válida.');
  }

  // Sin correo no se reclama nada: un aviso reclamado que no sale se devuelve, pero cada vuelta cuesta un intento.
  const configured = noticesAreConfigured();
  if (!configured.core) {
    return refuseAndRecord(503, 'CORE_NOT_CONFIGURED', 'El núcleo no está configurado en este despliegue.', startedAt);
  }
  if (!configured.mail) {
    return refuseAndRecord(503, 'MAIL_NOT_CONFIGURED', 'El correo no está configurado en este despliegue.', startedAt);
  }

  // Fuera de producción sin SITE_ORIGIN los enlaces apuntarían a datosbolivia.com: no se reclama nada.
  if (!configured.origin) {
    return refuseAndRecord(
      503,
      'ORIGIN_NOT_CONFIGURED',
      'SITE_ORIGIN no está definida y este entorno no es producción: no se emiten avisos con enlaces a otro sitio.',
      startedAt,
    );
  }

  // Una excepción no anotada saldría como un 500 de Next y el latido diría «ninguna corrida».
  // Solo se registra el nombre del error: su mensaje podría llevar un correo.
  let summary: Awaited<ReturnType<typeof runNotices>>;
  try {
    summary = await runNotices();
  } catch (error) {
    console.error('[avisos] la corrida lanzó una excepción', (error as Error | null)?.name ?? 'Error');
    return refuseAndRecord(500, 'RUN_FAILED', 'La corrida de avisos falló por un error interno.', startedAt);
  }
  if (!summary) {
    return refuseAndRecord(502, 'CORE_UNAVAILABLE', 'El núcleo no entregó las cuentas candidatas.', startedAt);
  }
  const durationMs = Date.now() - startedAt;
  recordNoticesRun({ ok: true, httpStatus: 200, errorCode: null, durationMs, totals: totalsOf(summary) });
  return Response.json({ ...summary, durationMs }, { status: 200, headers: noStore });
}

/**
 * El latido: cuándo corrió por última vez la tarea, cómo terminó y si Resend ha
 * fallado, con los hallazgos ya evaluados (alerta si pasaron más de 3 h). Mismo
 * portador que la corrida. Sin `AVISOS_SECRET` responde 503, pero ese 503 ya no
 * es mudo: el portal lo lee y lo muestra en `/admin/health`.
 *
 * No lleva correos, identificadores ni cuerpos de Resend; es memoria del proceso
 * y se reinicia con cada despliegue.
 */
export async function GET(request: Request): Promise<Response> {
  const secret = noticesSecret();
  if (!secret) return refuse(503, 'NOT_CONFIGURED', 'Los avisos no están configurados en este despliegue.');
  if (!bearerMatches(request.headers.get('authorization'), secret)) {
    countUnauthorized(request);
    return refuse(401, 'UNAUTHORIZED', 'Credencial no válida.');
  }
  const configured = noticesAreConfigured();
  const { snapshot, findings } = heartbeatReport({
    secret: true,
    core: configured.core,
    mail: configured.mail,
    origin: configured.origin,
  });
  return Response.json({ ...snapshot, findings }, { status: 200, headers: noStore });
}
