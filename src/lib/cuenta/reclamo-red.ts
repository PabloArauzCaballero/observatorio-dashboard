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
import { enlaceAlPortal, enlaceDeReclamo, type ReclamoPublico } from './reclamo-puro';
import { crearIndiceDePedidos, type FilaDePedido, type IndiceDePedidos } from './reclamo-indice';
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

const codigoDeError = (error: unknown): string => String((error as { code?: unknown })?.code ?? 'desconocido');

type FilaLeida = { id: string; plan_code: string; created_at: Date };

/**
 * Lee de `operations.service_inquiry` solo el identificador, el plan y la fecha
 * (ningún dato personal): la ventana completa para la primera carga, o los
 * pedidos posteriores a un instante para ponerse al día. Necesita que la cadena
 * de solo lectura del tablero (`DASHBOARD_DATABASE_URL`) pueda hacer SELECT en
 * esa tabla; si no puede, la excepción llega al índice, que contesta `ok: false`
 * (503 para el cliente) y lo deja en el registro con el código de PostgreSQL.
 */
async function leerPedidos({ desde, limite }: { desde: Date | null; limite: number }): Promise<FilaDePedido[]> {
  try {
    const leido =
      desde === null
        ? await pool().query<FilaLeida>(
            `SELECT service_inquiry_id::text AS id, plan_code, created_at
               FROM operations.service_inquiry
              WHERE created_at > now() - make_interval(days => $1::integer)
              ORDER BY created_at DESC
              LIMIT $2::integer`,
            [VENTANA_DE_PEDIDOS_DIAS, limite],
          )
        : await pool().query<FilaLeida>(
            `SELECT service_inquiry_id::text AS id, plan_code, created_at
               FROM operations.service_inquiry
              WHERE created_at >= $1::timestamptz
              ORDER BY created_at ASC
              LIMIT $2::integer`,
            [desde.toISOString(), limite],
          );
    return leido.rows.map((fila) => ({ id: fila.id, planCode: fila.plan_code, creadoEn: new Date(fila.created_at) }));
  } catch (error) {
    console.error('[reclamo] no se pudo leer operations.service_inquiry', codigoDeError(error));
    throw error;
  }
}

const CLAVE_DEL_INDICE = Symbol.for('observatorio.reclamos.indice');

/** El índice del proceso: sobrevive a que Next cargue este módulo más de una vez, y lo comparten todas las consultas. */
export function indiceDelProceso(): IndiceDePedidos {
  const sitio = globalThis as unknown as Record<symbol, IndiceDePedidos | undefined>;
  let actual = sitio[CLAVE_DEL_INDICE];
  if (!actual) {
    actual = crearIndiceDePedidos({ leer: leerPedidos, ahora: () => Date.now() });
    sitio[CLAVE_DEL_INDICE] = actual;
  }
  return actual;
}

/**
 * El pedido que tiene ese código, desde el índice compartido (ver `reclamo-indice.ts`):
 * una lectura de la tabla por proceso y ventana, no una por consulta.
 */
export const buscarPedidoEnBase = (codigo: string): Promise<Busqueda<PedidoHallado | null>> => indiceDelProceso().buscar(codigo);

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
    consultar: (codigo, ancla) => {
      const search = new URLSearchParams({ orderCode: codigo });
      if (ancla.accountId) search.set('subscriberAccountId', ancla.accountId);
      else if (ancla.serviceInquiryId) search.set('serviceInquiryId', ancla.serviceInquiryId);
      return callCore<{ claim: ReclamoPublico | null }>(SITE_CLAIMS, sitio(), { search, timeoutMs: 8_000 });
    },
  };
}

/* ---------------------------------------------------------------- aviso */

function depsDelAvisador(): AvisadorDeps {
  return {
    ahora: () => Date.now(),
    buzon: operatorMailbox,
    enviar: (correo) => sendMail(correo),
    planNombre: (codigo) => PLANS.find((plan) => plan.code === codigo)?.nombre ?? codigo,
    enlace: (claimId) => enlaceDeReclamo(entornoDeEnlaces(), claimId),
    enlaceCola: () => enlaceAlPortal(entornoDeEnlaces(), '/admin/clientes'),
    datosDelPedido: datosDelPedidoEnBase,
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
