import 'server-only';
import type { CoreResult } from '../admin/core-client';
import type { Periodo } from '../cobro-puro';
import {
  cuerpoDelReclamo,
  esCodigoDeCuenta,
  campoDelRechazo400,
  normalizarCodigo,
  origenCanonico,
  planAdmiteAviso,
  reclamoParaElNavegador,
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
/** Y por código: el código de un pedido sin cuenta es un secreto débil, no se adivina a golpes. */
export const CONSULTAS_POR_CODIGO_POR_HORA = 30;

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
  /**
   * El último aviso de un código. Con cuenta se pregunta por la cuenta; sin ella, por el pedido
   * (`serviceInquiryId` que el tablero ya comprobó con `orderCode(id) === código`, nunca un campo
   * del cuerpo). Contrato del núcleo (feat/pago-reclamos aee1bd1, endpoints.md): la propiedad la
   * decide el núcleo; con las dos manda la cuenta, y sin prueba contesta `claim: null`.
   */
  consultar(codigo: string, ancla: { accountId: string | null; serviceInquiryId: string | null }): Promise<CoreResult<{ claim: ReclamoPublico | null }>>;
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

  // La misma compuerta que el GET (`decidirAcceso`); aquí cada negativa tiene su mensaje para quien sí es el cliente.
  const acceso = await decidirAcceso(codigo, entrada.cliente, deps);
  if (!acceso.permitido) {
    if (acceso.motivo === 'sin-verificar') {
      return error(503, 'ORDER_LOOKUP_FAILED', 'No se pudo comprobar el pedido en este momento. Volver a intentar en unos minutos.');
    }
    if (acceso.motivo === 'cuenta-requerida') {
      return error(
        401,
        'ACCOUNT_LOGIN_REQUIRED',
        'Ese pedido ya tiene una cuenta. Ingresar a Mi cuenta y avisar el pago desde ahí (sección «Cómo pagar o renovar»).',
      );
    }
    return error(404, 'ORDER_NOT_FOUND', 'No se encontró ningún pedido con ese código. Revisarlo tal como aparece en pantalla o en el correo.', { field: 'codigo' });
  }

  let planCode: string;
  let periodo: Periodo;
  const accountId = acceso.accountId;
  const serviceInquiryId = acceso.pedido?.serviceInquiryId ?? null;
  if (acceso.pedido === null) {
    // El código de la propia cuenta: plan y periodo son los de la cuenta, no los que mande el navegador.
    const propia = entrada.cliente;
    if (!propia) return error(404, 'ORDER_NOT_FOUND', 'No se encontró ningún pedido con ese código.', { field: 'codigo' });
    planCode = propia.planCode;
    periodo = propia.billingPeriod;
  } else {
    if (!planAdmiteAviso(acceso.pedido.planCode)) {
      return error(422, 'PLAN_NOT_PRICED', 'Ese pedido es de un informe a medida: el monto llega en la propuesta y el aviso de pago se hace con ella.', { field: 'codigo' });
    }
    if (periodoPedido === null) {
      return error(400, 'VALIDATION_ERROR', 'Falta elegir si el pago es mensual o anual.', { field: 'billingPeriod' });
    }
    planCode = acceso.pedido.planCode;
    periodo = periodoPedido;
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
      // Mensaje fijo: no se usa el cuerpo del 409 (el núcleo lo manda pelado salvo a su dueño). El estado se consulta por GET con la misma compuerta.
      const actual = await deps.consultar(codigo, { accountId, serviceInquiryId: accountId ? null : serviceInquiryId });
      // Pasa por la misma proyección que el GET: lista blanca y, sin cuenta, sin el motivo del rechazo (un operador puede rechazar entre el 409 y esta consulta).
      const previo = actual.ok ? (actual.body.data?.claim ?? null) : null;
      const claim = previo ? reclamoParaElNavegador(previo, accountId !== null) : null;
      return error(409, rechazo.code, rechazo.message, { body: { claim } });
    }
    console.error('[reclamo] el núcleo rechazó el aviso', resultado.status, resultado.code);
    // El campo lo dice el núcleo (`details.issues`); si no lo dice no se marca ninguno, en vez de culpar siempre al número.
    const campo = rechazo.status === 400 ? campoDelRechazo400(resultado) : null;
    return error(rechazo.status, rechazo.code, rechazo.message, campo ? { field: campo } : {});
  }

  const claim = resultado.body.data?.claim;
  if (!claim) return error(503, 'CORE_UNAVAILABLE', 'No se pudo registrar el aviso en este momento. Volver a intentar en unos minutos.');
  return {
    status: 201,
    // Al navegador, solo los campos públicos; `nuevo.claim` (para el correo del operador) conserva lo que mandó el núcleo.
    body: { claim: reclamoParaElNavegador(claim, accountId !== null) },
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
 *
 * Tiene la MISMA compuerta de acceso que el POST (`decidirAcceso`): un pedido
 * que ya tiene cuenta solo lo consulta la sesión de esa cuenta; para cualquier
 * otro solicitante contesta `{ claim: null }`, idéntico a un código que no
 * existe, a un pedido sin aviso y a una base que no contestó (falla cerrado).
 * Al anónimo (pedido sin cuenta, donde el código es un secreto débil) solo se
 * le dice el estado, nunca el motivo del rechazo: ese llega por correo y se ve
 * en Mi cuenta. Se limita por dirección y por código.
 */
export async function estadoDelReclamo(
  entrada: { codigo: unknown; ip: string; cliente: ClienteSesion | null },
  deps: ReclamoDeps,
): Promise<Salida> {
  const codigo = normalizarCodigo(entrada.codigo);
  if (codigo === null) return error(400, 'VALIDATION_ERROR', 'El código de pedido no tiene la forma DB-XXXX-XXXX.', { field: 'codigo' });
  const admision = deps.admitir('reclamo-consulta', entrada.ip, CONSULTAS_POR_HORA, HORA_MS);
  const porCodigo = admision.ok ? deps.admitir('reclamo-consulta-codigo', codigo, CONSULTAS_POR_CODIGO_POR_HORA, HORA_MS) : admision;
  if (!porCodigo.ok) {
    return error(429, 'RATE_LIMITED', 'Demasiadas consultas. Volver a intentar en unos minutos.', {
      headers: { 'Retry-After': String(Math.max(1, Math.ceil(porCodigo.retryAfter))) },
    });
  }
  const sinAviso: Salida = { status: 200, body: { claim: null } };
  const acceso = await decidirAcceso(codigo, entrada.cliente, deps);
  if (!acceso.permitido) return sinAviso;
  const resultado = await deps.consultar(codigo, {
    accountId: acceso.accountId,
    serviceInquiryId: acceso.accountId ? null : (acceso.pedido?.serviceInquiryId ?? null),
  });
  if (!resultado.ok) return sinAviso;
  const claim = resultado.body.data?.claim ?? null;
  if (!claim) return sinAviso;
  // Solo los campos públicos y, sin la cuenta, sin el motivo del rechazo.
  return { status: 200, body: { claim: reclamoParaElNavegador(claim, acceso.accountId !== null) } };
}

/**
 * Quién puede ver o crear avisos de un código. Es la compuerta COMÚN del POST
 * y del GET (y de cualquier ruta hermana): un código de pedido sin cuenta lo usa
 * cualquiera que lo tenga; si el pedido tiene cuenta, solo la sesión de esa
 * cuenta. Lo que no se puede mirar (la base no contestó, en el pedido o en su
 * cuenta) NO se permite: falla cerrado. `pedido` es `null` cuando el código es
 * el de la propia cuenta conectada.
 */
export type Acceso =
  | { permitido: true; accountId: string | null; pedido: PedidoHallado | null }
  | { permitido: false; motivo: 'sin-pedido' | 'cuenta-requerida' | 'sin-verificar' };

export async function decidirAcceso(codigo: string, cliente: ClienteSesion | null, deps: ReclamoDeps): Promise<Acceso> {
  if (cliente && esCodigoDeCuenta(codigo, cliente.accountId)) return { permitido: true, accountId: cliente.accountId, pedido: null };
  const hallado = await deps.buscarPedido(codigo);
  if (!hallado.ok) return { permitido: false, motivo: 'sin-verificar' };
  const pedido = hallado.valor;
  if (!pedido) return { permitido: false, motivo: 'sin-pedido' };
  const cuenta = await deps.cuentaDelPedido(pedido.serviceInquiryId);
  if (!cuenta.ok) return { permitido: false, motivo: 'sin-verificar' };
  if (cuenta.valor === null) return { permitido: true, accountId: null, pedido };
  return cliente && cliente.accountId === cuenta.valor
    ? { permitido: true, accountId: cuenta.valor, pedido }
    : { permitido: false, motivo: 'cuenta-requerida' };
}
