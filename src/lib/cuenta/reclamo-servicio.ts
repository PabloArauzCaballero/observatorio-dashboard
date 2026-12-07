import 'server-only';
import type { CoreResult } from '../admin/core-client';
import type { Periodo } from '../cobro-puro';
import {
  cuerpoDelReclamo,
  esCodigoDeCuenta,
  normalizarCodigo,
  origenCanonico,
  reclamoRefusal,
  validarFecha,
  validarOperacion,
  type ReclamoPublico,
} from './reclamo-puro';

/**
 * El «Ya pagué» del lado del servidor, sin Next y sin red propia: las rutas
 * `/api/servicios/reclamo` le pasan lo que leyeron de la petición y las
 * dependencias reales (`reclamo-red.ts`); las pruebas, dobles. Aquí vive la
 * decisión, no el cableado.
 *
 * Lo que este lado comprueba ANTES de llamar al núcleo, porque el núcleo no
 * puede: que el código `DB-XXXX-XXXX` corresponda a un pedido (o a la cuenta de
 * quien está conectado), que un pedido con cuenta se reclame desde la cuenta, y
 * los topes por dirección, por cuenta y por pedido. El prefijo de red (`origin`)
 * se calcula aquí a partir de la dirección que el servidor considera confiable,
 * nunca del cuerpo.
 */

/** Cuántos avisos de pago admite el tablero por día y por dirección, por cuenta y por pedido. */
export const AVISOS_POR_DIA = 5;
const DIA_MS = 86_400_000;
/** Cuántas consultas de estado admite por hora una misma dirección. */
export const CONSULTAS_POR_HORA = 120;
const HORA_MS = 3_600_000;

const PLANES_DE_PAGO = ['analista', 'profesional', 'institucional'] as const;

export interface PedidoHallado {
  serviceInquiryId: string;
  planCode: string;
}

/** `ok: false` es «no se pudo mirar» (la base no contestó): no es lo mismo que «no existe». */
export type Busqueda<T> = { ok: true; valor: T } | { ok: false };

export interface ReclamoDeps {
  ahora(): number;
  admitir(nombre: string, clave: string, maximo: number, ventanaMs: number): { ok: boolean; retryAfter: number };
  /** El pedido que tiene ese código (ya normalizado), o `null`. */
  buscarPedido(codigo: string): Promise<Busqueda<PedidoHallado | null>>;
  /** La cuenta que nació de ese pedido, o `null`. Mejor esfuerzo: si no se puede mirar, `ok: false`. */
  cuentaDelPedido(serviceInquiryId: string): Promise<Busqueda<string | null>>;
  radicar(cuerpo: Record<string, unknown>): Promise<CoreResult<{ claim: ReclamoPublico }>>;
  consultar(codigo: string, accountId: string | null): Promise<CoreResult<{ claim: ReclamoPublico | null }>>;
}

/** Quien está conectado y puede reclamar: la titular de la cuenta, con lo que el núcleo dice de ella. */
export interface ClienteSesion {
  accountId: string;
  planCode: string;
  billingPeriod: Periodo;
  email: string;
  fullName: string;
  organization: string | null;
}

/** Lo que hace falta saber de un reclamo nuevo para avisar al operador. */
export interface ReclamoNuevo {
  claim: ReclamoPublico;
  /** El número de operación tal como lo escribió el cliente. */
  operacion: string;
  origen: string;
  accountId: string | null;
  serviceInquiryId: string | null;
  cliente: ClienteSesion | null;
}

export interface Salida {
  status: number;
  body: Record<string, unknown>;
  headers?: Record<string, string>;
  nuevo?: ReclamoNuevo;
}

const error = (status: number, code: string, message: string, extra: { field?: string; headers?: Record<string, string>; body?: Record<string, unknown> } = {}): Salida => ({
  status,
  body: { error: { code, message, ...(extra.field ? { field: extra.field } : {}) }, ...(extra.body ?? {}) },
  ...(extra.headers ? { headers: extra.headers } : {}),
});

const limitado = (cual: string, retryAfter: number): Salida =>
  error(429, 'RATE_LIMITED', `Ya se enviaron varios avisos de pago ${cual}. Volver a intentar mañana o escribir al equipo.`, {
    headers: { 'Retry-After': String(Math.max(1, Math.ceil(retryAfter))) },
  });

export interface EntradaDeReclamo {
  /** El cuerpo JSON de la petición, sin tocar. */
  cuerpo: unknown;
  /** La dirección que el servidor considera confiable (`clientIp`). */
  ip: string;
  cliente: ClienteSesion | null;
}

/**
 * Registra un «Ya pagué»: valida, limita, ancla al pedido o a la cuenta y se lo
 * pasa al núcleo. Nunca activa nada: el reclamo queda `OPEN` hasta que el
 * operador lo verifica.
 */
export async function radicarReclamo(entrada: EntradaDeReclamo, deps: ReclamoDeps): Promise<Salida> {
  const cuerpo = entrada.cuerpo && typeof entrada.cuerpo === 'object' ? (entrada.cuerpo as Record<string, unknown>) : null;
  if (!cuerpo) return error(400, 'VALIDATION_ERROR', 'El aviso llegó vacío. Recargar la página y volver a intentar.');

  const codigo = normalizarCodigo(cuerpo['codigo']);
  if (codigo === null) {
    return error(400, 'VALIDATION_ERROR', 'El código de pedido no tiene la forma DB-XXXX-XXXX. Copiarlo tal como aparece en pantalla.', { field: 'codigo' });
  }
  const operacion = validarOperacion(cuerpo['operationNumber']);
  if (!operacion.ok) return error(400, 'VALIDATION_ERROR', operacion.razon, { field: 'operationNumber' });
  const ahora = deps.ahora();
  const fecha = validarFecha(cuerpo['paidAt'], ahora);
  if (!fecha.ok) return error(400, 'VALIDATION_ERROR', fecha.razon, { field: 'paidAt' });
  const periodoPedido = cuerpo['billingPeriod'] === 'ANNUAL' ? 'ANNUAL' : cuerpo['billingPeriod'] === 'MONTHLY' ? 'MONTHLY' : null;

  // Los topes van antes de cualquier consulta: un aviso rechazado por el tope no cuesta una lectura de la base.
  const porIp = deps.admitir('reclamo-ip', entrada.ip, AVISOS_POR_DIA, DIA_MS);
  if (!porIp.ok) return limitado('desde esta conexión', porIp.retryAfter);
  if (entrada.cliente) {
    const porCuenta = deps.admitir('reclamo-cuenta', entrada.cliente.accountId, AVISOS_POR_DIA, DIA_MS);
    if (!porCuenta.ok) return limitado('desde esta cuenta', porCuenta.retryAfter);
  }
  const porPedido = deps.admitir('reclamo-pedido', codigo, AVISOS_POR_DIA, DIA_MS);
  if (!porPedido.ok) return limitado('para este pedido', porPedido.retryAfter);

  let planCode: string;
  let periodo: Periodo;
  let accountId: string | null = null;
  let serviceInquiryId: string | null = null;

  if (entrada.cliente && esCodigoDeCuenta(codigo, entrada.cliente.accountId)) {
    // El código de la propia cuenta: plan y periodo son los de la cuenta, no los que mande el navegador.
    accountId = entrada.cliente.accountId;
    planCode = entrada.cliente.planCode;
    periodo = entrada.cliente.billingPeriod;
  } else {
    const hallado = await deps.buscarPedido(codigo);
    if (!hallado.ok) {
      return error(503, 'ORDER_LOOKUP_FAILED', 'No se pudo comprobar el pedido en este momento. Volver a intentar en unos minutos.');
    }
    const pedido = hallado.valor;
    if (!pedido) {
      return error(404, 'ORDER_NOT_FOUND', 'No se encontró ningún pedido con ese código. Revisarlo tal como aparece en pantalla o en el correo.', { field: 'codigo' });
    }
    if (!(PLANES_DE_PAGO as readonly string[]).includes(pedido.planCode)) {
      return error(422, 'PLAN_NOT_PRICED', 'Ese pedido es de un informe a medida: el monto llega en la propuesta y el aviso de pago se hace con ella.', { field: 'codigo' });
    }
    if (periodoPedido === null) {
      return error(400, 'VALIDATION_ERROR', 'Falta elegir si el pago es mensual o anual.', { field: 'billingPeriod' });
    }
    planCode = pedido.planCode;
    periodo = periodoPedido;
    serviceInquiryId = pedido.serviceInquiryId;

    // Un pedido que ya tiene cuenta se reclama desde la cuenta: así lo hace quien la controla.
    const cuenta = await deps.cuentaDelPedido(pedido.serviceInquiryId);
    if (cuenta.ok && cuenta.valor !== null) {
      if (!entrada.cliente || entrada.cliente.accountId !== cuenta.valor) {
        return error(
          401,
          'ACCOUNT_LOGIN_REQUIRED',
          'Ese pedido ya tiene una cuenta. Ingresar a Mi cuenta y avisar el pago desde ahí (sección «Cómo pagar o renovar»).',
        );
      }
      accountId = cuenta.valor;
    }
  }

  const origen = origenCanonico(entrada.ip);
  const resultado = await deps.radicar(
    cuerpoDelReclamo({
      codigo,
      planCode,
      billingPeriod: periodo,
      operationNumber: operacion.valor,
      paidAt: fecha.valor,
      serviceInquiryId,
      subscriberAccountId: accountId,
      origen,
    }),
  );

  if (!resultado.ok) {
    const rechazo = reclamoRefusal(resultado);
    if (rechazo.code === 'CLAIM_ALREADY_OPEN') {
      // Se devuelve el aviso abierto para que la pantalla muestre «Pago en verificación».
      const actual = await deps.consultar(codigo, accountId);
      const claim = actual.ok ? (actual.body.data?.claim ?? null) : null;
      return error(409, rechazo.code, rechazo.message, { body: { claim } });
    }
    console.error('[reclamo] el núcleo rechazó el aviso', resultado.status, resultado.code);
    return error(rechazo.status, rechazo.code, rechazo.message, {
      ...(rechazo.status === 400 ? { field: 'operationNumber' } : {}),
    });
  }

  const claim = resultado.body.data?.claim;
  if (!claim) return error(503, 'CORE_UNAVAILABLE', 'No se pudo registrar el aviso en este momento. Volver a intentar en unos minutos.');
  return {
    status: 201,
    body: { claim },
    nuevo: {
      claim,
      operacion: operacion.valor,
      origen,
      accountId,
      serviceInquiryId,
      cliente: entrada.cliente && accountId === entrada.cliente.accountId ? entrada.cliente : null,
    },
  };
}

/**
 * El estado del último aviso de un código, para mostrar «Pago en verificación».
 * Con sesión y el código de la propia cuenta se pregunta al núcleo por esa
 * cuenta; sin sesión solo se contesta por un código que corresponda a un pedido
 * (el núcleo pide autenticar al cliente antes de preguntar por una cuenta).
 */
export async function estadoDelReclamo(
  entrada: { codigo: unknown; ip: string; cliente: ClienteSesion | null },
  deps: ReclamoDeps,
): Promise<Salida> {
  const codigo = normalizarCodigo(entrada.codigo);
  if (codigo === null) return error(400, 'VALIDATION_ERROR', 'El código de pedido no tiene la forma DB-XXXX-XXXX.', { field: 'codigo' });
  const admision = deps.admitir('reclamo-consulta', entrada.ip, CONSULTAS_POR_HORA, HORA_MS);
  if (!admision.ok) {
    return error(429, 'RATE_LIMITED', 'Demasiadas consultas. Volver a intentar en unos minutos.', {
      headers: { 'Retry-After': String(Math.max(1, Math.ceil(admision.retryAfter))) },
    });
  }
  let cuenta: string | null = null;
  if (entrada.cliente && esCodigoDeCuenta(codigo, entrada.cliente.accountId)) {
    cuenta = entrada.cliente.accountId;
  } else {
    const hallado = await deps.buscarPedido(codigo);
    if (!hallado.ok) return error(503, 'ORDER_LOOKUP_FAILED', 'No se pudo comprobar el pedido en este momento.');
    // Un código que no es de ningún pedido contesta igual que un pedido sin aviso: no confirma qué existe.
    if (!hallado.valor) return { status: 200, body: { claim: null } };
  }
  const resultado = await deps.consultar(codigo, cuenta);
  if (!resultado.ok) {
    return error(503, 'CORE_UNAVAILABLE', 'No se pudo consultar el estado del aviso en este momento.');
  }
  return { status: 200, body: { claim: resultado.body.data?.claim ?? null } };
}
