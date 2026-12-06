import { noticesAreConfigured, noticesSecret, runNotices } from '@/lib/cuenta/avisos';
import { bearerMatches } from '@/lib/cuenta/avisos-puro';
import { heartbeatReport, recordNoticesRun } from '@/lib/cuenta/latido';
import { totalsOf } from '@/lib/cuenta/latido-puro';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const noStore = { 'cache-control': 'no-store' };

const refuse = (status: number, code: string, message: string): Response =>
  Response.json({ error: { code, message } }, { status, headers: noStore });

/**
 * Una corrida que falló por configuración o por el núcleo queda anotada con su
 * código: es la prueba de que la tarea programada SÍ llega, y de por qué no
 * avanza. Los 401 no se anotan: podría ser cualquiera golpeando la ruta.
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

  const summary = await runNotices();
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
    return refuse(401, 'UNAUTHORIZED', 'Credencial no válida.');
  }
  const configured = noticesAreConfigured();
  const { snapshot, findings } = heartbeatReport({ secret: true, core: configured.core, mail: configured.mail });
  return Response.json({ ...snapshot, findings }, { status: 200, headers: noStore });
}
