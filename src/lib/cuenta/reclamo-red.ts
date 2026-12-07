import 'server-only';
import { callCore } from '../admin/core-client';
import type { AdminSession } from '../admin/session';
import { operatorMailbox } from '../cobro';
import { pool } from '../db';
import { admit } from '../ip-limit';
import { PLANS } from '../plans';
import { sendMail } from './correo';
import { crearAvisador, type AvisadorDeps } from './reclamo-aviso';
import { entornoDeEnlaces } from './reclamo-admin';
import { enlaceAlPortal, enlaceDeReclamo, pedidoDeCodigo, type ReclamoPublico } from './reclamo-puro';
import type { Busqueda, PedidoHallado, ReclamoDeps } from './reclamo-servicio';
import { subscriptionsIdentity } from './servidor';

/**
 * Lo que habla con el exterior en el «Ya pagué»: la base de lectura del tablero,
 * el núcleo con el rol de sitio y el correo. Las decisiones están en
 * `reclamo-servicio.ts` y `reclamo-aviso.ts`; esto solo las cablea.
 */

const SITE_CLAIMS = '/api/v1/site/subscriptions/claims';
/** Los pedidos más viejos que esto no se reclaman: un pago de hace más de un año no es un «Ya pagué». */
const VENTANA_DE_PEDIDOS_DIAS = 400;
const LIMITE_DE_PEDIDOS = 50_000;

const codigoDeError = (error: unknown): string => String((error as { code?: unknown })?.code ?? 'desconocido');

type FilaDePedido = { id: string; plan_code: string };

/**
 * El pedido que tiene ese código. El código sale de una función fija del
 * identificador (`orderCode`) y no se puede invertir, así que se leen los
 * identificadores recientes y se comparan: son cientos, no millones. Solo se
 * leen el identificador y el plan; ningún dato personal. Necesita que la cadena
 * de solo lectura del tablero (`DASHBOARD_DATABASE_URL`) pueda hacer SELECT en
 * `operations.service_inquiry`; si no puede, devuelve `ok: false` (503 para el
 * cliente) y lo deja en el registro con el código del error de PostgreSQL.
 */
export async function buscarPedidoEnBase(codigo: string): Promise<Busqueda<PedidoHallado | null>> {
  try {
    const leido = await pool().query<FilaDePedido>(
      `SELECT service_inquiry_id::text AS id, plan_code
         FROM operations.service_inquiry
        WHERE created_at > now() - make_interval(days => $1::integer)
        ORDER BY created_at DESC
        LIMIT $2::integer`,
      [VENTANA_DE_PEDIDOS_DIAS, LIMITE_DE_PEDIDOS],
    );
    const hallado = pedidoDeCodigo(
      codigo,
      leido.rows.map((fila) => ({ serviceInquiryId: fila.id, planCode: fila.plan_code })),
    );
    return { ok: true, valor: hallado };
  } catch (error) {
    console.error('[reclamo] no se pudo leer operations.service_inquiry', codigoDeError(error));
    return { ok: false };
  }
}

type FilaDeCuenta = { id: string };

/** La cuenta que nació de un pedido. Mejor esfuerzo: sin permiso de lectura sobre la tabla, `ok: false`. */
export async function cuentaDelPedidoEnBase(serviceInquiryId: string): Promise<Busqueda<string | null>> {
  try {
    const leido = await pool().query<FilaDeCuenta>(
      'SELECT subscriber_account_id::text AS id FROM operations.subscriber_account WHERE service_inquiry_id = $1::uuid LIMIT 1',
      [serviceInquiryId],
    );
    return { ok: true, valor: leido.rows[0]?.id ?? null };
  } catch (error) {
    console.error('[reclamo] no se pudo leer operations.subscriber_account', codigoDeError(error));
    return { ok: false };
  }
}

type FilaDeDatos = { full_name: string; email: string; organization: string | null };

async function datosDelPedidoEnBase(serviceInquiryId: string) {
  try {
    const leido = await pool().query<FilaDeDatos>(
      'SELECT full_name, email, organization FROM operations.service_inquiry WHERE service_inquiry_id = $1::uuid',
      [serviceInquiryId],
    );
    const fila = leido.rows[0];
    return fila ? { nombre: fila.full_name, correo: fila.email, organizacion: fila.organization } : null;
  } catch (error) {
    console.error('[reclamo] no se pudo leer los datos del pedido', codigoDeError(error));
    return null;
  }
}

/** Las dependencias reales del servicio: el núcleo con el rol de sitio, los contadores en memoria y la base de lectura. */
export function depsReales(): ReclamoDeps {
  const sitio = (): AdminSession => subscriptionsIdentity();
  return {
    ahora: () => Date.now(),
    admitir: (nombre, clave, maximo, ventanaMs) => admit(nombre, clave, maximo, ventanaMs),
    buscarPedido: buscarPedidoEnBase,
    cuentaDelPedido: cuentaDelPedidoEnBase,
    radicar: (cuerpo) =>
      callCore<{ claim: ReclamoPublico }>(SITE_CLAIMS, sitio(), { method: 'POST', body: cuerpo, timeoutMs: 8_000 }),
    consultar: (codigo, accountId) => {
      const search = new URLSearchParams({ orderCode: codigo });
      if (accountId) search.set('subscriberAccountId', accountId);
      return callCore<{ claim: ReclamoPublico | null }>(SITE_CLAIMS, sitio(), { search, timeoutMs: 8_000 });
    },
  };
}

/* ---------------------------------------------------------------- aviso */

/**
 * La identidad con que se pregunta al núcleo por `newSince` y `counts.OPEN` para
 * el resumen. Ese conteo es del rol de operador (`SUBSCRIPTION_ADMIN`), que el
 * rol de sitio no tiene; se firma, solo para esta lectura, con la misma llave
 * del sitio y por 120 s. Si el núcleo no la acepta, el resumen sale con el
 * conteo propio de este proceso y sin el total de la cola.
 */
function identidadDeConteo(): AdminSession {
  return {
    subject: `${process.env.SITE_TELEMETRY_SUBJECT ?? 'observatorio-dashboard'}-resumen`,
    name: 'Sitio público (resumen de reclamos)',
    roles: ['SUBSCRIPTION_ADMIN'],
    expiresAt: Math.floor(Date.now() / 1000) + 120,
    csrf: '',
  };
}

function depsDelAvisador(): AvisadorDeps {
  return {
    ahora: () => Date.now(),
    buzon: operatorMailbox,
    enviar: (correo) => sendMail(correo),
    planNombre: (codigo) => PLANS.find((plan) => plan.code === codigo)?.nombre ?? codigo,
    enlace: (claimId) => enlaceDeReclamo(entornoDeEnlaces(), claimId),
    enlaceCola: () => enlaceAlPortal(entornoDeEnlaces(), '/admin/clientes'),
    datosDelPedido: datosDelPedidoEnBase,
    conteo: async (desdeIso) => {
      const resultado = await callCore<{ counts?: { OPEN?: number }; newSince?: number | null }>(
        '/api/v1/admin/subscriptions/claims',
        identidadDeConteo(),
        { search: new URLSearchParams({ pageSize: '1', since: desdeIso }), timeoutMs: 8_000 },
      );
      if (!resultado.ok) return null;
      const datos = resultado.body.data;
      const nuevos = datos?.newSince;
      const abiertos = datos?.counts?.OPEN;
      return typeof nuevos === 'number' && typeof abiertos === 'number' ? { nuevos, abiertos } : null;
    },
    programar: (accion, ms) => {
      const temporizador = setTimeout(accion, ms);
      // No retiene el proceso al apagarlo.
      (temporizador as { unref?: () => void }).unref?.();
    },
  };
}

const CLAVE = Symbol.for('observatorio.reclamos.avisador');

/** El avisador del proceso: sus contadores sobreviven a que Next cargue este módulo más de una vez. */
export function avisadorDelProceso(): ReturnType<typeof crearAvisador> {
  const sitio = globalThis as unknown as Record<symbol, ReturnType<typeof crearAvisador> | undefined>;
  let actual = sitio[CLAVE];
  if (!actual) {
    actual = crearAvisador(depsDelAvisador());
    sitio[CLAVE] = actual;
  }
  return actual;
}
