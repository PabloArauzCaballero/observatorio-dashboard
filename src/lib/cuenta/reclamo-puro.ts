/**
 * «Ya pagué»: el reclamo de un pago por Yape, sin red y sin navegador.
 *
 * El cliente paga el QR de Yape con el código de pedido en el mensaje y el
 * monto exacto; Yape no avisa al sitio, así que el cliente lo dice aquí. Eso es
 * un RECLAMO, no un pago: no cambia la cuenta ni el plan. Solo el operador, tras
 * mirar su app de Yape, lo verifica (el núcleo registra el pago) o lo rechaza.
 *
 * Este archivo decide lo que ESTE lado decide: qué número de operación y qué
 * fecha se aceptan, el prefijo de red (`origin`) que se manda al núcleo, qué
 * pedido corresponde a un código, la forma exacta del cuerpo que viaja, el
 * mensaje propio de cada rechazo, las marcas de la cola del operador y los
 * correos. El núcleo decide el resto (precio de lista, topes, duplicados); lo
 * que se repite de él se ata con una prueba (`tests/unit/reclamo.test.mjs`).
 *
 * Puro, para usarlo en el servidor, en el navegador y con `node --test`.
 */

import { armar, bs, claveReferencia, diaDeLaPaz, orderCode, unaLinea, type Correo, type Periodo } from '../cobro-puro';
import {
  REASON_MAX,
  REASON_MIN,
  REFERENCE_CAUSE_MESSAGES,
  adminRefusal,
  buildPaymentBody,
  coverageOverrideProblem,
  operationProblem,
  reasonOf,
  referenceCause,
  referenceCauseOfCore,
  type CoreFailure,
  type Refusal,
} from './admin-puro';
import { linkOriginProblem, normalizeOrigin, resolveSiteOrigin, type OriginPolicyEnv } from './origen';

/* --------------------------------------------------------------- tipos */

export type EstadoReclamo = 'OPEN' | 'VERIFIED' | 'REJECTED';

/** Los planes con precio de lista fijo: los únicos cuyo pago se avisa con «Ya pagué» (el núcleo los exige). */
export const PLANES_DE_PAGO = ['analista', 'profesional', 'institucional'] as const;

/** ¿Este plan tiene un pago que avisar? Un informe a medida no: el monto llega en la propuesta (422 PLAN_NOT_PRICED). */
export const planAdmiteAviso = (plan: string): boolean => (PLANES_DE_PAGO as readonly string[]).includes(plan);

/** El reclamo como lo devuelve el núcleo al sitio: sin correo ni datos de otros. */
export interface ReclamoPublico {
  claimId: string;
  orderCode: string;
  status: EstadoReclamo;
  planCode: string;
  billingPeriod: Periodo;
  listPriceBob: number | string;
  /** Los últimos 4 caracteres de la clave: el cliente ya conoce el número completo. */
  operationNumberTail: string;
  paidAt: string | null;
  claimedAt: string;
  resolvedAt: string | null;
  rejectionReason: string | null;
}

/**
 * Lo que el navegador recibe de un reclamo: SOLO los once campos de `ReclamoPublico`,
 * copiados uno a uno (lista blanca). Lo que el núcleo agregue mañana a su respuesta
 * (marcas de duplicado, claves de operación, quién resolvió) no llega al cliente por
 * descuido. El motivo del rechazo solo sale con `conMotivo` (quien tiene la cuenta);
 * al anónimo, que se identifica con el código del pedido, se le borra siempre.
 */
export function reclamoParaElNavegador(claim: ReclamoPublico, conMotivo: boolean): ReclamoPublico {
  return {
    claimId: claim.claimId,
    orderCode: claim.orderCode,
    status: claim.status,
    planCode: claim.planCode,
    billingPeriod: claim.billingPeriod,
    listPriceBob: claim.listPriceBob,
    operationNumberTail: claim.operationNumberTail,
    paidAt: claim.paidAt ?? null,
    claimedAt: claim.claimedAt,
    resolvedAt: claim.resolvedAt ?? null,
    rejectionReason: conMotivo ? (claim.rejectionReason ?? null) : null,
  };
}

/** El reclamo de la cola del operador (`GET /admin/subscriptions/claims`). */
export interface ReclamoAdmin extends ReclamoPublico {
  operationNumber: string;
  operationKey: string;
  resolvedBy: string | null;
  operatorNote: string | null;
  subscriberAccountId: string | null;
  serviceInquiryId: string | null;
  subscriberPaymentId: string | null;
  duplicate: {
    isDuplicate: boolean;
    ofPaymentId: string | null;
    ofClaimId: string | null;
    heldByPaymentId: string | null;
    sameOperationClaims: number;
  } | null;
  account: {
    email: string;
    fullName: string;
    planCode: string;
    billingPeriod: Periodo;
    status: string;
    paidUntil: string | null;
    listPriceBob: number | string;
    planMatchesClaim: boolean;
  } | null;
}

/* ----------------------------------------------------------------- fechas */

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/**
 * «14 de octubre de 2026». Repite `longDate` de `puro.ts`, que no se importa
 * aquí: ese módulo trae `node:crypto` y este lo usa el navegador. Una prueba las ata.
 */
export function fechaLarga(valor: string | null | undefined): string {
  if (!valor) return '—';
  const fecha = /^\d{4}-\d{2}-\d{2}$/u.test(valor) ? new Date(`${valor}T12:00:00Z`) : new Date(valor);
  if (Number.isNaN(fecha.getTime())) return '—';
  return `${fecha.getUTCDate()} de ${MESES[fecha.getUTCMonth()]} de ${fecha.getUTCFullYear()}`;
}

/** «27 de octubre de 2026, 18:30 (hora de Bolivia)»: UTC−4 todo el año. Repite `longDateTime` de `puro.ts`. */
export function fechaHoraLarga(valor: string | null | undefined): string {
  if (!valor) return '—';
  const fecha = new Date(valor);
  if (Number.isNaN(fecha.getTime())) return '—';
  const local = new Date(fecha.getTime() - 4 * 60 * 60 * 1000);
  const hora = `${String(local.getUTCHours()).padStart(2, '0')}:${String(local.getUTCMinutes()).padStart(2, '0')}`;
  return `${fechaLarga(local.toISOString())}, ${hora} (hora de Bolivia)`;
}

/* ------------------------------------------------------ código de pedido */

const CODIGO = /^DB-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/u;

/**
 * El código de pedido como lo guarda y compara el núcleo (`normalizeOrderCode`):
 * `DB-XXXX-XXXX` en mayúsculas. Se perdonan minúsculas, espacios y guiones de más
 * o de menos; el alfabeto no. `null` si no es un código.
 */
export function normalizarCodigo(crudo: unknown): string | null {
  if (typeof crudo !== 'string' || crudo.length > 80) return null;
  const junto = crudo
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/gu, '');
  if (junto.length !== 10 || !junto.startsWith('DB')) return null;
  const candidato = `DB-${junto.slice(2, 6)}-${junto.slice(6)}`;
  return CODIGO.test(candidato) ? candidato : null;
}

/**
 * El pedido al que corresponde un código: el primero de `pedidos` cuyo código
 * (`orderCode(id)`, la misma función que lo muestra al cliente y al operador)
 * es el dado. El núcleo solo valida la FORMA del código; que corresponda a un
 * pedido que existe lo comprueba el tablero con esto, antes de llamarlo.
 */
export function pedidoDeCodigo<T extends { serviceInquiryId: string }>(
  codigo: string,
  pedidos: readonly T[],
): T | null {
  const buscado = normalizarCodigo(codigo);
  if (buscado === null) return null;
  return pedidos.find((pedido) => orderCode(pedido.serviceInquiryId) === buscado) ?? null;
}

/** Si un código es el de esta cuenta (`orderCode(accountId)`). */
export function esCodigoDeCuenta(codigo: string, accountId: string): boolean {
  const buscado = normalizarCodigo(codigo);
  return buscado !== null && buscado === orderCode(accountId);
}

/* ---------------------------------------------- número de operación (Yape) */

export const OPERACION_TEXTO_MAX = 64;
export const OPERACION_CLAVE_MIN = 6;
export const OPERACION_CLAVE_MAX = 32;
/** Letras, cifras y los separadores con que se copia un número: sin marcas ni texto libre. */
const OPERACION_CARACTERES = /^[\p{L}\p{N}][\p{L}\p{N} ._/#-]*$/u;

export type OperacionLeida =
  | { ok: true; valor: string; clave: string }
  | { ok: false; razon: string };

/**
 * El número de operación que escribió el cliente: el mismo contrato que valida
 * el núcleo, y con la misma regla que el operador (`referenceCause`, una sola
 * función): tras NFKC y minúsculas solo a-z, 0-9 y los separadores permitidos;
 * con la clave del libro (`claveReferencia`) de 6 a 32 caracteres, al menos 3
 * distintos (`000000` no es un número de operación) y al menos una cifra. Se
 * manda tal como lo escribió, con los espacios colapsados; la clave solo sirve
 * para validar.
 */
export function validarOperacion(crudo: unknown): OperacionLeida {
  if (typeof crudo !== 'string') return { ok: false, razon: 'Falta el número de operación de Yape.' };
  const valor = crudo.replace(/\s+/gu, ' ').trim();
  if (valor === '') return { ok: false, razon: 'Falta el número de operación de Yape: está en el comprobante del pago.' };
  if (valor.length > OPERACION_TEXTO_MAX) {
    return { ok: false, razon: `El número de operación no puede pasar de ${OPERACION_TEXTO_MAX} caracteres.` };
  }
  if (!OPERACION_CARACTERES.test(valor)) {
    return { ok: false, razon: 'El número de operación lleva solo letras, cifras, espacios y . _ / # -' };
  }
  const clave = claveReferencia(valor);
  const causa = referenceCause(valor);
  if (causa === 'PAYMENT_REFERENCE_TOO_SHORT') {
    return { ok: false, razon: `El número de operación tiene al menos ${OPERACION_CLAVE_MIN} letras o cifras: revisar el comprobante.` };
  }
  if (causa !== null) return { ok: false, razon: REFERENCE_CAUSE_MESSAGES[causa] };
  if (clave.length > OPERACION_CLAVE_MAX) {
    return { ok: false, razon: `El número de operación tiene como máximo ${OPERACION_CLAVE_MAX} letras o cifras: revisar el comprobante.` };
  }
  return { ok: true, valor, clave };
}

/* ------------------------------------------------------ fecha aproximada */

/** La fecha aproximada del pago no puede ser de hace más de esto. */
export const FECHA_MAX_DIAS = 45;
const DIA_MS = 86_400_000;
const TOLERANCIA_FUTURO_MS = 10 * 60_000;
const INSTANTE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/u;

export type FechaLeida = { ok: true; valor: string | null } | { ok: false; razon: string };

/**
 * La fecha y hora aproximadas que dice el cliente, o `null` si no dice ninguna
 * (es opcional). Debe ser un instante con zona (el navegador lo convierte desde
 * el campo de fecha), no futuro (10 minutos de tolerancia) ni de hace más de 45
 * días: lo mismo que exige el núcleo. Sale en ISO UTC.
 */
export function validarFecha(crudo: unknown, ahoraMs: number): FechaLeida {
  if (crudo === undefined || crudo === null || (typeof crudo === 'string' && crudo.trim() === '')) {
    return { ok: true, valor: null };
  }
  if (typeof crudo !== 'string' || !INSTANTE.test(crudo.trim())) {
    return { ok: false, razon: 'La fecha y hora del pago no se entienden. Dejarla vacía o elegirla de nuevo.' };
  }
  const ms = Date.parse(crudo.trim());
  if (!Number.isFinite(ms)) return { ok: false, razon: 'La fecha y hora del pago no se entienden. Dejarla vacía o elegirla de nuevo.' };
  if (ms > ahoraMs + TOLERANCIA_FUTURO_MS) return { ok: false, razon: 'La fecha y hora del pago no pueden ser futuras.' };
  if (ms < ahoraMs - FECHA_MAX_DIAS * DIA_MS) {
    return { ok: false, razon: `La fecha del pago es de hace más de ${FECHA_MAX_DIAS} días: dejarla vacía y escribir el número de operación.` };
  }
  return { ok: true, valor: new Date(ms).toISOString() };
}

/* --------------------------------------------------------- origen de red */

/** Lo que se manda cuando no hay una dirección confiable: un cubo común, que falla cerrado. */
export const ORIGEN_SIN_DIRECCION = '0.0.0.0/24';

/**
 * El prefijo de red canónico de una dirección, como lo exige el núcleo: IPv4
 * `a.b.c.0/24` o IPv6 `g:g:g:g::/64` (grupos en hexadecimal minúscula sin ceros
 * a la izquierda; una IPv4 mapeada cuenta como IPv4). Sale SOLO de la dirección
 * que el servidor considera confiable (`clientIp`), nunca del cuerpo de la
 * petición. Sin una dirección válida (`sin-ip`) es el cubo común
 * `ORIGEN_SIN_DIRECCION`: todos los que no se pueden distinguir comparten un
 * mismo tope en lugar de quedar sin ninguno.
 */
export function origenCanonico(direccion: string): string {
  const texto = direccion.trim().toLowerCase();
  const v4 = (a: string, b: string, c: string, d: string): string | null => {
    const octetos = [a, b, c, d].map(Number);
    return octetos.every((o) => Number.isInteger(o) && o >= 0 && o <= 255) ? `${octetos[0]}.${octetos[1]}.${octetos[2]}.0/24` : null;
  };
  const cuatro = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(texto);
  if (cuatro) return v4(cuatro[1] ?? '', cuatro[2] ?? '', cuatro[3] ?? '', cuatro[4] ?? '') ?? ORIGEN_SIN_DIRECCION;
  const mapeada = /^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(texto);
  if (mapeada) return v4(mapeada[1] ?? '', mapeada[2] ?? '', mapeada[3] ?? '', mapeada[4] ?? '') ?? ORIGEN_SIN_DIRECCION;
  if (!texto.includes(':')) return ORIGEN_SIN_DIRECCION;
  const mitades = texto.split('::');
  if (mitades.length > 2) return ORIGEN_SIN_DIRECCION;
  const grupos = (parte: string | undefined): string[] => (parte ? parte.split(':') : []);
  const izquierda = grupos(mitades[0]);
  const derecha = grupos(mitades[1]);
  const total = izquierda.length + derecha.length;
  if (mitades.length === 1 ? total !== 8 : total > 7) return ORIGEN_SIN_DIRECCION;
  const completa = [...izquierda, ...Array<string>(8 - total).fill('0'), ...derecha];
  if (!completa.every((grupo) => /^[0-9a-f]{1,4}$/u.test(grupo))) return ORIGEN_SIN_DIRECCION;
  const primeros = completa.slice(0, 4).map((grupo) => Number.parseInt(grupo, 16).toString(16));
  return `${primeros.join(':')}::/64`;
}

/* ------------------------------------------------- el cuerpo hacia el núcleo */

export interface ReclamoEntrada {
  codigo: string;
  planCode: string;
  billingPeriod: Periodo;
  operationNumber: string;
  /** ISO UTC o `null`. */
  paidAt: string | null;
  /** El pedido (uuid) del núcleo al que pertenece el código. */
  serviceInquiryId: string | null;
  /** La cuenta autenticada, si la hay. */
  subscriberAccountId: string | null;
  /** El prefijo de red calculado en el servidor (`origenCanonico(clientIp(...))`). */
  origen: string;
}

/**
 * El cuerpo EXACTO de `POST /site/subscriptions/claims`. El esquema del núcleo
 * es `.strict()`: un campo de más es un 400, así que aquí no sale ninguno que no
 * esté en el contrato. No lleva `amountBob` (el núcleo guarda su precio de
 * lista, nunca el del navegador) y `origin` solo viaja cuando no hay cuenta: es
 * lo que acota los reclamos anónimos y lo calcula este servidor. El código sale
 * ya normalizado.
 */
export function cuerpoDelReclamo(entrada: ReclamoEntrada): Record<string, unknown> {
  return {
    orderCode: normalizarCodigo(entrada.codigo) ?? entrada.codigo,
    planCode: entrada.planCode,
    billingPeriod: entrada.billingPeriod,
    operationNumber: entrada.operationNumber,
    ...(entrada.paidAt ? { paidAt: entrada.paidAt } : {}),
    ...(entrada.subscriberAccountId ? { subscriberAccountId: entrada.subscriberAccountId } : {}),
    ...(entrada.serviceInquiryId ? { serviceInquiryId: entrada.serviceInquiryId } : {}),
    ...(entrada.subscriberAccountId ? {} : { origin: entrada.origen }),
  };
}

/* ------------------------------------------- rechazos del núcleo al cliente */

const LIMITES: Record<string, string> = {
  ORDER_DAILY_LIMIT: 'Este pedido ya tuvo varios avisos de pago en las últimas 24 horas. Escribir al equipo si todavía no se confirmó.',
  ACCOUNT_OPEN_LIMIT: 'La cuenta ya tiene varios avisos de pago esperando verificación. Esperar a que el equipo los revise.',
  INQUIRY_OPEN_LIMIT: 'Este pedido ya tiene varios avisos de pago esperando verificación. Esperar a que el equipo los revise.',
  ORIGIN_OPEN_LIMIT: 'Desde esta conexión ya hay varios avisos de pago esperando verificación. Volver a intentar cuando el equipo los revise.',
  NO_ACCOUNT_BUCKET_FULL: 'Hay muchos avisos de pago en espera ahora mismo. Volver a intentar más tarde o escribir al equipo.',
};

/** Lo que se le dice al cliente cuando ya hay un aviso abierto de ese pedido. */
export const MENSAJE_YA_ABIERTO =
  'Este pedido ya tiene un aviso de pago en verificación. El equipo lo revisa en su app Yape y, si coincide, activa el plan: no hace falta avisar otra vez.';

/**
 * El rechazo del núcleo a un «Ya pagué», con un mensaje propio para el cliente.
 * Se traduce por `details.reason`; el texto del núcleo (inglés, puede repetir un
 * dato) no se reenvía. `limit` de un 429 elige el mensaje; uno desconocido cae
 * en el genérico.
 */
export function reclamoRefusal(fallo: CoreFailure): Refusal {
  const motivo = reasonOf(fallo);
  if (fallo.status === 409 && motivo === 'CLAIM_ALREADY_OPEN') {
    return { status: 409, code: 'CLAIM_ALREADY_OPEN', message: MENSAJE_YA_ABIERTO };
  }
  if (fallo.status === 429) {
    const dicho = fallo.details?.['limit'];
    const limite = typeof dicho === 'string' ? dicho : '';
    return {
      status: 429,
      code: 'CLAIM_LIMIT_REACHED',
      message: LIMITES[limite] ?? 'Hay demasiados avisos de pago en espera. Volver a intentar más tarde o escribir al equipo.',
      ...(limite ? { details: { limit: limite } } : {}),
    };
  }
  if (fallo.status === 422 && motivo === 'CLAIM_AMOUNT_MISMATCH') {
    return {
      status: 422,
      code: 'CLAIM_AMOUNT_MISMATCH',
      message: 'El plan y el periodo de este aviso no coinciden con el precio de lista. Recargar la página y elegir de nuevo.',
    };
  }
  if (fallo.status === 404) {
    return { status: 404, code: 'NOT_FOUND', message: 'No se encontró el pedido o la cuenta de ese código. Revisar el código de pedido.' };
  }
  if (fallo.status === 400) {
    // Si el núcleo rechazó el número de operación se dice por qué (qué cambiar), no el genérico.
    const causa = referenceCauseOfCore(fallo);
    if (causa) return { status: 400, code: causa, message: REFERENCE_CAUSE_MESSAGES[causa] };
    return { status: 400, code: 'VALIDATION_ERROR', message: 'No se aceptaron los datos del aviso. Revisar el código y el número de operación.' };
  }
  if (fallo.status === 401 || fallo.status === 403) {
    return { status: 503, code: 'CORE_REFUSED', message: 'No se pudo registrar el aviso en este momento. Volver a intentar en unos minutos.' };
  }
  return { status: 503, code: 'CORE_UNAVAILABLE', message: 'No se pudo registrar el aviso en este momento. Volver a intentar en unos minutos.' };
}

/**
 * El campo que el núcleo marcó en un 400 de validación (`details.issues[0].path[0]`), con el nombre
 * que usa el formulario del tablero; `null` si no se sabe cuál fue. Los campos que el cliente no
 * escribe (plan, origen, cuenta) no se señalan: no hay nada que corregir en pantalla.
 */
export function campoDelRechazo400(fallo: CoreFailure): string | null {
  const incidencias = fallo.details?.['issues'];
  const primera: unknown = Array.isArray(incidencias) ? incidencias[0] : null;
  const ruta = primera && typeof primera === 'object' ? (primera as { path?: unknown }).path : null;
  const campo = Array.isArray(ruta) ? ruta[0] : null;
  const delNucleo = new Map([['operationNumber', 'operationNumber'], ['paidAt', 'paidAt'], ['orderCode', 'codigo'], ['billingPeriod', 'billingPeriod']]);
  return typeof campo === 'string' ? (delNucleo.get(campo) ?? null) : null;
}

/* -------------------------------------------- rechazos del núcleo al operador */

/**
 * El rechazo del núcleo a verificar o rechazar un reclamo, con mensaje propio
 * para el operador. Los del pago que se propagan (referencia repetida 409, monto
 * distinto 422, vigencia 400) los explica `adminRefusal`; aquí van los propios
 * del reclamo: plan distinto, cuenta que falta, reclamo ya resuelto.
 */
export function verificacionRefusal(
  fallo: CoreFailure,
  opciones: { planName?: (codigo: string) => string } = {},
): Refusal {
  const motivo = reasonOf(fallo);
  const nombre = (codigo: unknown): string | null => {
    if (typeof codigo !== 'string' || codigo === '') return null;
    return opciones.planName?.(codigo) ?? codigo;
  };
  const periodo = (valor: unknown): string => (valor === 'ANNUAL' ? 'anual' : valor === 'MONTHLY' ? 'mensual' : '');

  if (fallo.status === 409 && motivo === 'CLAIM_PLAN_MISMATCH') {
    const pedido = nombre(fallo.details?.['claimPlanCode']);
    const cuenta = nombre(fallo.details?.['accountPlanCode']);
    const detalle =
      pedido && cuenta
        ? ` El pedido es de ${pedido} ${periodo(fallo.details?.['claimBillingPeriod'])} y la cuenta tiene ${cuenta} ${periodo(fallo.details?.['accountBillingPeriod'])}.`
        : '';
    return {
      status: 409,
      code: 'CLAIM_PLAN_MISMATCH',
      message: `El plan o el periodo de la cuenta no es el del pedido.${detalle} Cambiar primero el plan de la cuenta en «Plan y estado» y verificar de nuevo, o rechazar el reclamo con el motivo.`,
    };
  }
  if (fallo.status === 422 && motivo === 'CLAIM_ACCOUNT_REQUIRED') {
    return {
      status: 422,
      code: 'CLAIM_ACCOUNT_REQUIRED',
      message:
        'Este reclamo todavía no tiene cuenta: es de un pedido. Abrir la cuenta del cliente (botón «Abrir la cuenta de este pedido») y verificar de nuevo desde ella.',
    };
  }
  if (fallo.status === 409 && motivo === 'CLAIM_ACCOUNT_MISMATCH') {
    return {
      status: 409,
      code: 'CLAIM_ACCOUNT_MISMATCH',
      message: 'El reclamo ya pertenece a otra cuenta. Recargar la cola.',
    };
  }
  if (fallo.status === 409 && motivo === 'CLAIM_NOT_OPEN') {
    return {
      status: 409,
      code: 'CLAIM_NOT_OPEN',
      message: 'Este reclamo ya estaba resuelto (otro operador, u otra pestaña, lo verificó o lo rechazó). Recargar la cola.',
    };
  }
  if (fallo.status === 404) {
    return { status: 404, code: 'NOT_FOUND', message: 'El reclamo o su cuenta ya no existe. Recargar la cola.' };
  }
  const causaDeReferencia = referenceCauseOfCore(fallo);
  if (causaDeReferencia) {
    return { status: 400, code: causaDeReferencia, message: REFERENCE_CAUSE_MESSAGES[causaDeReferencia] };
  }
  if (fallo.status === 400 && motivo === null && fallo.details && 'issues' in fallo.details) {
    return { status: 400, code: 'VALIDATION_ERROR', message: 'El núcleo no aceptó los datos. Revisarlos y volver a intentar.' };
  }
  return adminRefusal(fallo, {
    ...(opciones.planName ? { planName: opciones.planName } : {}),
    conflict: 'La acción choca con el estado actual del reclamo. Recargar la cola.',
  });
}

/* ------------------------------------------ lo que el operador envía al núcleo */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const DIA = /^\d{4}-\d{2}-\d{2}$/u;
const MONTO_MAXIMO = 10_000_000;

export type VerificacionLeida =
  | { ok: true; cuerpo: Record<string, unknown> }
  | { ok: false; mensaje: string };

/**
 * El cuerpo de `POST claims/:id/verify` a partir de lo que envió el formulario
 * de pago precargado: monto, número de operación (que es la referencia), medio
 * Yape y, solo si el operador lo escribió, la vigencia corregida con su motivo
 * y la confirmación de un monto distinto del de lista. `subscriberAccountId` va
 * únicamente para un reclamo que todavía no nombra cuenta. Es el mismo cuerpo
 * que arma el registro de un pago (`buildPaymentBody`): el núcleo registra el
 * pago con la misma lógica y calcula `paid_until`.
 */
export function cuerpoDeVerificacion(crudo: unknown, ahoraMs: number): VerificacionLeida {
  const cuerpo = crudo && typeof crudo === 'object' ? (crudo as Record<string, unknown>) : null;
  if (!cuerpo) return { ok: false, mensaje: 'La petición llegó vacía.' };
  const monto = Number(cuerpo['amountBob']);
  if (!Number.isFinite(monto) || monto <= 0 || monto > MONTO_MAXIMO) return { ok: false, mensaje: 'Revisar el monto en bolivianos.' };
  const referencia = typeof cuerpo['reference'] === 'string' ? cuerpo['reference'] : '';
  const operacion = operationProblem(referencia);
  if (operacion) return { ok: false, mensaje: operacion };
  const motivo = typeof cuerpo['reason'] === 'string' ? cuerpo['reason'].replace(/\s+/gu, ' ').trim().slice(0, REASON_MAX) : '';
  const cubre = cuerpo['coversUntil'];
  if (cubre !== undefined && cubre !== null && cubre !== '') {
    if (typeof cubre !== 'string' || !DIA.test(cubre)) return { ok: false, mensaje: 'Revisar la fecha «Cubre hasta».' };
    const problema = coverageOverrideProblem(cubre, motivo, diaDeLaPaz(ahoraMs));
    if (problema) return { ok: false, mensaje: problema };
  }
  const cuenta = cuerpo['subscriberAccountId'];
  if (cuenta !== undefined && cuenta !== null && cuenta !== '' && !(typeof cuenta === 'string' && UUID.test(cuenta))) {
    return { ok: false, mensaje: 'La cuenta elegida no es válida.' };
  }
  return {
    ok: true,
    cuerpo: {
      ...buildPaymentBody({
        amountBob: Math.round(monto * 100) / 100,
        reference: referencia,
        coversUntil: typeof cubre === 'string' ? cubre : undefined,
        reason: motivo,
        confirmAmountMismatch: cuerpo['confirmAmountMismatch'] === true,
      }),
      ...(typeof cuenta === 'string' && cuenta !== '' ? { subscriberAccountId: cuenta } : {}),
    },
  };
}

export type RechazoLeido = { ok: true; motivo: string } | { ok: false; mensaje: string };

/** El motivo con que el operador rechaza un reclamo: de 5 a 300 caracteres; el cliente lo recibe por correo. */
export function motivoDeRechazo(crudo: unknown): RechazoLeido {
  const cuerpo = crudo && typeof crudo === 'object' ? (crudo as Record<string, unknown>) : null;
  const motivo = typeof cuerpo?.['reason'] === 'string' ? cuerpo['reason'].replace(/\s+/gu, ' ').trim() : '';
  if (motivo.length < REASON_MIN) {
    return { ok: false, mensaje: `Escribir el motivo del rechazo (al menos ${REASON_MIN} letras): el cliente lo recibe por correo.` };
  }
  return { ok: true, motivo: motivo.slice(0, REASON_MAX) };
}

/* ----------------------------------------- estado visible para el cliente */

/**
 * `previo` es el reclamo VERIFICADO desde el que se abrió el formulario («Avisar
 * otro pago», la renovación del mes siguiente): si el cliente cancela, vuelve a
 * ver «Pago verificado» y no un «Ya pagué» en blanco. Solo está cuando existe.
 */
export type EstadoDelAviso =
  | { tipo: 'cargando' }
  | { tipo: 'libre' }
  | { tipo: 'formulario'; previo?: ReclamoPublico }
  | { tipo: 'enviando'; previo?: ReclamoPublico }
  | { tipo: 'verificacion'; reclamo: ReclamoPublico }
  | { tipo: 'verificado'; reclamo: ReclamoPublico }
  | { tipo: 'rechazado'; reclamo: ReclamoPublico }
  | { tipo: 'error'; mensaje: string; campo: string | null; codigo: string | null; previo?: ReclamoPublico };

export type EventoDelAviso =
  | { tipo: 'consultado'; reclamo: ReclamoPublico | null }
  | { tipo: 'consulta-fallida' }
  | { tipo: 'abrir' }
  | { tipo: 'cancelar' }
  | { tipo: 'enviar' }
  | { tipo: 'creado'; reclamo: ReclamoPublico }
  | { tipo: 'ya-abierto'; reclamo: ReclamoPublico | null }
  | { tipo: 'fallo'; mensaje: string; campo: string | null; codigo: string | null };

/** El estado según el último reclamo del pedido: abierto es «Pago en verificación». */
export function estadoDelReclamo(reclamo: ReclamoPublico | null): EstadoDelAviso {
  if (reclamo === null) return { tipo: 'libre' };
  if (reclamo.status === 'OPEN') return { tipo: 'verificacion', reclamo };
  if (reclamo.status === 'VERIFIED') return { tipo: 'verificado', reclamo };
  return { tipo: 'rechazado', reclamo };
}

/** Lo que se pone en un estado que puede llevar el reclamo verificado de origen. */
const conPrevio = <T extends EstadoDelAviso>(estado: T, previo: ReclamoPublico | undefined): T => (previo ? { ...estado, previo } : estado);

/**
 * Las transiciones de la pantalla «Ya pagué», en un solo lugar para probarlas.
 * Reglas: nunca se activa nada desde aquí (ningún estado dice «plan activo» sin
 * que el núcleo lo haya verificado); un aviso ABIERTO no se puede abrir otra
 * vez (el formulario no aparece y el núcleo admite uno solo por pedido); un
 * rechazo y un pago verificado liberan el pedido, así que ambos permiten avisar
 * de nuevo (la renovación del mes siguiente usa el mismo código de la cuenta);
 * un 409 de «ya abierto» lleva a «Pago en verificación».
 */
export function siguienteEstado(estado: EstadoDelAviso, evento: EventoDelAviso): EstadoDelAviso {
  switch (evento.tipo) {
    case 'consultado':
      return estado.tipo === 'cargando' ? estadoDelReclamo(evento.reclamo) : estado;
    case 'consulta-fallida':
      // Sin saber si ya hay un aviso, se deja avisar: el núcleo rechaza un segundo abierto con 409.
      return estado.tipo === 'cargando' ? { tipo: 'libre' } : estado;
    case 'abrir':
      if (estado.tipo === 'verificado') return { tipo: 'formulario', previo: estado.reclamo };
      if (estado.tipo === 'error') return conPrevio({ tipo: 'formulario' }, estado.previo);
      return estado.tipo === 'libre' || estado.tipo === 'rechazado' ? { tipo: 'formulario' } : estado;
    case 'cancelar':
      if (estado.tipo !== 'formulario' && estado.tipo !== 'error') return estado;
      return estado.previo ? estadoDelReclamo(estado.previo) : { tipo: 'libre' };
    case 'enviar':
      return estado.tipo === 'formulario' || estado.tipo === 'error' ? conPrevio({ tipo: 'enviando' }, estado.previo) : estado;
    case 'creado':
      return estado.tipo === 'enviando' ? { tipo: 'verificacion', reclamo: evento.reclamo } : estado;
    case 'ya-abierto':
      if (estado.tipo !== 'enviando') return estado;
      return evento.reclamo && evento.reclamo.status === 'OPEN'
        ? { tipo: 'verificacion', reclamo: evento.reclamo }
        : conPrevio({ tipo: 'error', mensaje: MENSAJE_YA_ABIERTO, campo: null, codigo: 'CLAIM_ALREADY_OPEN' }, estado.previo);
    case 'fallo':
      return estado.tipo === 'enviando'
        ? conPrevio({ tipo: 'error', mensaje: evento.mensaje, campo: evento.campo, codigo: evento.codigo }, estado.previo)
        : estado;
    default:
      return estado;
  }
}

/**
 * Lo que dice la pantalla de un pago verificado. «Verificado» es que el equipo
 * vio el pago en su app Yape; que el plan quede habilitado depende de la cuenta,
 * y eso solo se afirma si se conoce su estado (en Mi cuenta): una cuenta
 * suspendida o cancelada no se reactiva sola al verificar el pago.
 */
export function textoDePagoVerificado(reclamo: Pick<ReclamoPublico, 'resolvedAt'>, estadoDeCuenta?: string | null): string {
  const cuando = reclamo.resolvedAt ? ` el ${fechaHoraLarga(reclamo.resolvedAt)}` : '';
  const base = `El equipo verificó el pago${cuando}.`;
  if (estadoDeCuenta === 'SUSPENDED' || estadoDeCuenta === 'CANCELLED') {
    return `${base} Pero la cuenta está ${estadoDeCuenta === 'SUSPENDED' ? 'suspendida' : 'cancelada'}: el plan todavía NO está habilitado. El equipo la revisa y te contacta; también puedes escribirnos.`;
  }
  if (estadoDeCuenta === 'ACTIVE' || estadoDeCuenta === 'TRIAL' || estadoDeCuenta === 'GRACE') return `${base} El plan queda habilitado en Mi cuenta.`;
  return `${base} El estado del plan se ve en Mi cuenta.`;
}

/** La etiqueta con que el cliente ve el estado de su aviso. */
export function etiquetaDelAviso(estado: EstadoReclamo): string {
  if (estado === 'OPEN') return 'Pago en verificación';
  if (estado === 'VERIFIED') return 'Pago verificado';
  return 'Aviso de pago rechazado';
}

/* --------------------------------------------------- cola del operador */

export interface MarcaDeReclamo {
  clave: 'duplicado' | 'plan-distinto' | 'sin-cuenta';
  etiqueta: string;
  detalle: string;
  tono: 'warn' | 'bad';
}

/**
 * Las marcas que el operador ve en un reclamo: número ya usado (duplicado), plan
 * distinto del de la cuenta y sin cuenta todavía. Salen de lo que el núcleo
 * marcó (`duplicate.*`, `account.planMatchesClaim`), no se recalculan.
 */
export function marcasDeReclamo(reclamo: ReclamoAdmin): MarcaDeReclamo[] {
  const marcas: MarcaDeReclamo[] = [];
  const dup = reclamo.duplicate;
  if (dup?.isDuplicate) {
    const donde: string[] = [];
    if (dup.ofPaymentId || dup.heldByPaymentId) donde.push('ya consta en un pago registrado');
    if (dup.ofClaimId || dup.sameOperationClaims > 0) donde.push('hay otro reclamo con el mismo número');
    marcas.push({
      clave: 'duplicado',
      etiqueta: 'Número repetido',
      detalle: `Ese número de operación ${donde.join(' y ') || 'ya se usó'}. Mirar en la app de Yape antes de verificar: registrarlo otra vez daría un 409.`,
      tono: 'bad',
    });
  }
  if (reclamo.account === null) {
    marcas.push({
      clave: 'sin-cuenta',
      etiqueta: 'Sin cuenta',
      detalle: 'Es un pedido que todavía no tiene cuenta: abrirla (con el mismo plan y periodo) y verificar desde ella.',
      tono: 'warn',
    });
  } else if (!reclamo.account.planMatchesClaim) {
    marcas.push({
      clave: 'plan-distinto',
      etiqueta: 'Plan distinto',
      detalle: `El pedido es de ${reclamo.planCode} ${reclamo.billingPeriod === 'ANNUAL' ? 'anual' : 'mensual'} y la cuenta tiene ${reclamo.account.planCode} ${reclamo.account.billingPeriod === 'ANNUAL' ? 'anual' : 'mensual'}: el núcleo no verifica hasta que coincidan.`,
      tono: 'warn',
    });
  }
  return marcas;
}

/** La cola: lo abierto primero y lo más antiguo antes (como lo da el núcleo, por si cambiara el orden). */
export function ordenarCola<T extends Pick<ReclamoPublico, 'status' | 'claimedAt'>>(items: readonly T[]): T[] {
  const orden: Record<EstadoReclamo, number> = { OPEN: 0, VERIFIED: 1, REJECTED: 1 };
  return [...items].sort((a, b) => {
    if (orden[a.status] !== orden[b.status]) return orden[a.status] - orden[b.status];
    const diferencia = Date.parse(a.claimedAt) - Date.parse(b.claimedAt);
    if (Number.isNaN(diferencia) || diferencia === 0) return 0;
    return a.status === 'OPEN' ? diferencia : -diferencia;
  });
}

/** Lo que abre ya lleno el formulario de pago de un reclamo. */
export interface PrecargaDePago {
  amount: string;
  reference: string;
}

/**
 * El enlace de «Abrir la cuenta de este pedido»: lleva el periodo (MONTHLY o ANNUAL) del reclamo
 * para que el formulario de cuenta nueva lo traiga elegido. Con el periodo fijo en MENSUAL, un
 * reclamo anual daba 409 CLAIM_PLAN_MISMATCH al verificar. Sin periodo válido no lo lleva.
 */
export function enlaceAbrirCuenta(serviceInquiryId: string, periodo: unknown): string {
  const sufijo = periodo === 'ANNUAL' || periodo === 'MONTHLY' ? `&periodo=${periodo}` : '';
  return `/admin/clientes?pedido=${encodeURIComponent(serviceInquiryId)}${sufijo}#nueva-cuenta`;
}

/** El periodo que trae el enlace de `enlaceAbrirCuenta`: solo MONTHLY o ANNUAL; lo demás, MONTHLY (el de siempre). */
export function periodoDelEnlace(valor: unknown): 'MONTHLY' | 'ANNUAL' {
  return valor === 'ANNUAL' ? 'ANNUAL' : 'MONTHLY';
}

/**
 * El formulario de pago de un reclamo, precargado: el monto de lista que guardó
 * el núcleo (el operador lo confirma contra su app de Yape) y el número de
 * operación como referencia. El plan, el periodo y la cuenta ya son los del
 * reclamo. `formatear` pone el monto en formato boliviano (`formatAmount`).
 */
export function precargaDePago(reclamo: Pick<ReclamoAdmin, 'listPriceBob' | 'operationNumber'>, formatear: (valor: number) => string): PrecargaDePago {
  const lista = Number(reclamo.listPriceBob);
  return { amount: Number.isFinite(lista) && lista > 0 ? formatear(lista) : '', reference: reclamo.operationNumber };
}

/* ------------------------------------------------------------- enlaces */

/** El entorno que decide a qué dirección apuntan los enlaces de los correos. */
export type EntornoDeEnlaces = OriginPolicyEnv & { ADMIN_PUBLIC_ORIGIN?: string | undefined };

/**
 * El enlace al PORTAL de operadores para el correo del operador: la dirección
 * pública del portal (`ADMIN_PUBLIC_ORIGIN` y, si no, `https://<ADMIN_HOST>`) y,
 * sin ninguna, el origen del sitio (`SITE_ORIGIN`…, el resolvedor único de
 * `origen.ts`). `null` si no hay un origen seguro: fuera de producción y sin
 * `SITE_ORIGIN` el enlace apuntaría a producción, y no se emite (el aviso sale
 * igual, sin enlace). Nunca sale de la petición.
 */
export function enlaceAlPortal(env: EntornoDeEnlaces, ruta: string): string | null {
  const portal = normalizeOrigin(env.ADMIN_PUBLIC_ORIGIN) ?? normalizeOrigin(env.ADMIN_HOST);
  if (portal) return `${portal}${ruta}`;
  return enlaceAlSitio(env, ruta);
}

/** El enlace al SITIO público para el correo del cliente, o `null` si el entorno no da un origen seguro. */
export function enlaceAlSitio(env: EntornoDeEnlaces, ruta: string): string | null {
  const resuelto = resolveSiteOrigin(env);
  if (linkOriginProblem(resuelto, env) !== null) return null;
  return `${resuelto.origin}${ruta}`;
}

/** El enlace directo a un reclamo en la cola del portal. */
export function enlaceDeReclamo(env: EntornoDeEnlaces, claimId: string): string | null {
  return enlaceAlPortal(env, `/admin/clientes?reclamo=${encodeURIComponent(claimId)}`);
}

/* ------------------------------------------------ correo: avisos al operador */

const MAXIMO_NOMBRE = 160;

export interface AvisoOperadorEntrada {
  codigo: string;
  /** El nombre del plan sale de la lista fija del sitio, nunca de lo que escribió el cliente. */
  planNombre: string;
  periodo: Periodo;
  listaBob: number | string;
  operacion: string;
  paidAt: string | null;
  claimedAt: string;
  /** Lo que se sabe del cliente: nombre y correo de la cuenta o del pedido. Texto del cliente: va escapado. */
  cliente: { nombre: string; correo: string; organizacion?: string | null } | null;
  /** La cuenta existe (el reclamo vino con sesión) o es un pedido sin cuenta. */
  conCuenta: boolean;
  /** `https://…/admin/clientes?reclamo=<id>`, o `null` si este entorno no puede dar un origen seguro. */
  enlace: string | null;
  /** Cuántos reclamos esperan ahora (`counts.OPEN`), si se supo. */
  abiertos: number | null;
}

const periodoPalabra = (p: Periodo): string => (p === 'ANNUAL' ? 'anual' : 'mensual');

const montoLista = (valor: number | string): string => {
  const n = Number(valor);
  return Number.isFinite(n) ? bs(n) : 'Bs ?';
};

/**
 * El aviso al operador de un «Ya pagué» nuevo. Lleva texto que escribió el
 * cliente (nombre, número de operación): el HTML sale ESCAPADO (`armar`) y cada
 * dato en una sola línea y con tope. Va a un buzón propio, no a terceros.
 */
export function avisoReclamoOperador(entrada: AvisoOperadorEntrada): Correo {
  const lineas = [
    `Código de pedido: ${entrada.codigo}`,
    `Plan: ${unaLinea(entrada.planNombre, 80)} (${periodoPalabra(entrada.periodo)}), precio de lista ${montoLista(entrada.listaBob)}`,
    `Número de operación de Yape: ${unaLinea(entrada.operacion, 64)}`,
    ...(entrada.paidAt ? [`Hora aproximada que dice el cliente: ${fechaHoraLarga(entrada.paidAt)}`] : []),
    `Avisado el ${fechaHoraLarga(entrada.claimedAt)}`,
  ];
  const cliente = entrada.cliente
    ? [
        `Cliente: ${unaLinea(entrada.cliente.nombre, MAXIMO_NOMBRE)} <${unaLinea(entrada.cliente.correo, 200)}>`,
        ...(entrada.cliente.organizacion ? [`Organización: ${unaLinea(entrada.cliente.organizacion, MAXIMO_NOMBRE)}`] : []),
        entrada.conCuenta ? 'Con cuenta (sesión iniciada al avisar).' : 'Todavía sin cuenta: es un pedido.',
      ]
    : [entrada.conCuenta ? 'Con cuenta.' : 'Todavía sin cuenta: es un pedido.'];
  const pasos = entrada.enlace
    ? `Abrir el reclamo en el portal: ${entrada.enlace}\nVerificar el pago en la app de Yape y, si coincide, pulsar «Verificar pago y activar plan». Nada se activa solo.`
    : 'Abrir el portal de operadores, sección Clientes, «Pagos por verificar». Verificar el pago en la app de Yape y, si coincide, pulsar «Verificar pago y activar plan». Nada se activa solo.';
  return armar(`Pago por verificar ${entrada.codigo}: ${unaLinea(entrada.planNombre, 40)}`, [
    'El cliente avisa que ya pagó por Yape. Es un aviso, no un pago.',
    lineas.join('\n'),
    cliente.join('\n'),
    ...(entrada.abiertos !== null ? [`Pagos por verificar ahora: ${entrada.abiertos}.`] : []),
    pasos,
  ]);
}

/**
 * Un solo correo que agrupa los avisos que pasaron del tope diario: cuántos
 * llegaron desde el último aviso (`newSince`) y cuántos esperan en total
 * (`counts.OPEN`). Sin texto del cliente.
 */
export function resumenReclamosOperador(entrada: { nuevos: number; abiertos: number | null; enlace: string | null }): Correo {
  const total = entrada.abiertos !== null ? ` y hay ${entrada.abiertos} por verificar en total` : '';
  const cuerpo = [
    `Llegaron ${entrada.nuevos} ${entrada.nuevos === 1 ? 'aviso de pago' : 'avisos de pago'} desde el último aviso individual${total}.`,
    'Se agrupan en este solo correo porque se pasó el tope diario de avisos individuales.',
    entrada.enlace
      ? `Abrir la cola: ${entrada.enlace}`
      : 'Abrir el portal de operadores, sección Clientes, «Pagos por verificar».',
  ];
  return armar(entrada.abiertos !== null ? `Pagos por verificar: ${entrada.abiertos} en la cola` : 'Pagos por verificar: avisos nuevos', cuerpo);
}

/* ---------------------------------------------- correo: respuesta al cliente */

export interface PagoRecibidoEntrada {
  codigo: string;
  planNombre: string;
  periodo: Periodo;
  /** `paidUntil` de la cuenta tras el pago. */
  vigenteHasta: string | null;
  /** `https://…/cuenta`, o `null` si este entorno no puede dar un origen seguro. */
  enlaceCuenta: string | null;
  /** `https://…/cuenta/recuperar`, o `null` si no hay origen seguro: para quien aún no fijó su contraseña. */
  enlaceRecuperar?: string | null;
}

/** El `notice` con que el núcleo avisa que el pago se registró pero la cuenta SUSPENDED/CANCELLED no se reactivó. */
export const AVISO_CUENTA_SIN_REACTIVAR = 'ACCOUNT_NOT_REACTIVATED';

export interface AvisoDeVerificacion {
  code?: string;
  status?: string;
}

/** ¿El pago quedó registrado sin que el plan se habilitara? Lo dice el núcleo, no se deduce aquí. */
export const cuentaSinReactivar = (aviso: AvisoDeVerificacion | null | undefined): boolean => aviso?.code === AVISO_CUENTA_SIN_REACTIVAR;

/** Cómo se dice al operador que el correo al cliente salió o no (y qué hacer). */
export const PALABRAS_DEL_CORREO: Record<string, string> = {
  enviado: 'Se mandó el correo de aviso al cliente.',
  'no-salio': 'El correo al cliente NO salió: avisarle a mano.',
  'sin-correo-configurado': 'Este despliegue no manda correos: avisar al cliente a mano.',
  'sin-destinatario': 'No hay un correo del cliente a quien avisar: avisarle a mano.',
};

/**
 * Lo que lee el operador al verificar. Con la cuenta SUSPENDED o CANCELLED el pago
 * queda registrado pero el plan NO se reactivó: no se dice «plan activado», se dice
 * qué hacer (reactivarla en «Plan y estado», como en el flujo de «Registrar pago»).
 */
export function mensajeDeVerificacion(entrada: {
  codigo: string;
  vigenteHasta: string | null;
  vigenteHastaTexto: string | null;
  aviso: AvisoDeVerificacion | null | undefined;
  correo: string | undefined;
}): string {
  const correo = PALABRAS_DEL_CORREO[entrada.correo ?? ''] ?? '';
  if (cuentaSinReactivar(entrada.aviso)) {
    const estado = entrada.aviso?.status ? ` (${entrada.aviso.status})` : '';
    return `Pago verificado (${entrada.codigo}), pero la cuenta sigue suspendida o cancelada${estado}: el plan NO se reactivó. Reactivarla en «Plan y estado» si corresponde. ${correo}`.trim();
  }
  const hasta = entrada.vigenteHastaTexto ? `La cuenta queda vigente hasta el ${entrada.vigenteHastaTexto}. ` : '';
  return `Pago verificado y plan activado (${entrada.codigo}). ${hasta}${correo}`.trim();
}

/**
 * «Pago recibido» SIN reactivación: el pago se verificó y consta, pero la cuenta
 * está suspendida o cancelada y el plan no se habilitó. Es el correo neutro que
 * sale en lugar de «Ya puedes entrar»: confirma que se recibió el pago y dice que
 * el equipo se comunicará. No promete acceso, vigencia ni enlace a Mi cuenta.
 */
export function pagoRecibidoSinPlanCorreo(entrada: { codigo: string; planNombre: string }): Correo {
  return armar(`DatosBolivia.com: pago recibido (${entrada.codigo})`, [
    `Recibimos y verificamos tu pago por Yape del pedido ${entrada.codigo} (plan ${unaLinea(entrada.planNombre, 80)}).`,
    'Tu cuenta necesita una revisión del equipo antes de volver a habilitarse: todavía no está activa. Nos comunicaremos contigo; también puedes responder a este correo.',
    'DatosBolivia.com',
  ]);
}

/**
 * «Pago recibido»: el correo al cliente cuando el operador verifica su pago
 * (cierra COB-04). Texto fijo y datos del propio reclamo; nada de lo que escribió
 * el cliente (ni su nombre) entra al cuerpo. Va al correo de la cuenta.
 */
export function pagoRecibidoCorreo(entrada: PagoRecibidoEntrada): Correo {
  const vigencia = entrada.vigenteHasta ? `El plan está vigente hasta el ${fechaLarga(entrada.vigenteHasta)}.` : 'El plan ya está vigente.';
  return armar(`DatosBolivia.com: pago recibido (${entrada.codigo})`, [
    `Recibimos y verificamos tu pago por Yape del pedido ${entrada.codigo}.`,
    `Plan ${unaLinea(entrada.planNombre, 80)}, pago ${periodoPalabra(entrada.periodo)}. ${vigencia}`,
    entrada.enlaceCuenta
      ? `Ya puedes entrar a Mi cuenta (${entrada.enlaceCuenta}) para ver el plan, las llaves y el consumo.`
      : 'Ya puedes entrar a Mi cuenta en DatosBolivia.com para ver el plan, las llaves y el consumo.',
    // Una cuenta abierta por el equipo nace sin contraseña: quien aún no la fijó no puede «entrar» sin esto.
    entrada.enlaceRecuperar
      ? `Si todavía no fijaste tu contraseña, usa el enlace de activación que recibiste al abrirse tu cuenta (vence a los 7 días). Si ya venció o lo perdiste, pide uno nuevo en ${entrada.enlaceRecuperar}.`
      : 'Si todavía no fijaste tu contraseña, usa el enlace de activación que recibiste al abrirse tu cuenta (vence a los 7 días). Si ya venció o lo perdiste, pide uno nuevo en «Recuperar contraseña» de Mi cuenta (/cuenta/recuperar).',
    'DatosBolivia.com',
  ]);
}

export interface PagoRechazadoEntrada {
  codigo: string;
  planNombre: string;
  /** El motivo lo escribe el operador; sale escapado. */
  motivo: string;
  enlaceServicios: string | null;
}

/**
 * El correo al cliente cuando el operador no puede confirmar su aviso de pago.
 * Dice el motivo que escribió el operador (escapado), que el plan no se activó y
 * qué hacer; el código del pedido es el del propio reclamo.
 */
export function pagoRechazadoCorreo(entrada: PagoRechazadoEntrada): Correo {
  return armar(`DatosBolivia.com: no pudimos confirmar tu pago (${entrada.codigo})`, [
    `No pudimos confirmar el pago por Yape del pedido ${entrada.codigo} (plan ${unaLinea(entrada.planNombre, 80)}). El plan todavía no está activo.`,
    `Motivo: ${unaLinea(entrada.motivo, 300)}`,
    entrada.enlaceServicios
      ? `Si el pago ya se hizo, puedes avisar de nuevo con el número de operación correcto desde ${entrada.enlaceServicios}, o responder a este correo.`
      : 'Si el pago ya se hizo, puedes avisar de nuevo con el número de operación correcto, o responder a este correo.',
    'DatosBolivia.com',
  ]);
}

/* ------------------------------------------------------- tope de avisos */

export interface EstadoDeAvisos {
  /** Avisos individuales de este origen en el día. */
  delOrigen: number;
  /** Avisos individuales de todos los orígenes en el día. */
  totales: number;
}

export const AVISOS_POR_ORIGEN_POR_DIA = 3;
export const AVISOS_TOTALES_POR_DIA = 20;

/**
 * Qué hacer con el aviso de un reclamo nuevo: mandarlo solo, o dejarlo para el
 * resumen agrupado porque ese origen o el día pasaron su tope. El reclamo está
 * en la cola del portal de todos modos; esto solo cuida la bandeja del operador.
 */
export function decidirAviso(
  estado: EstadoDeAvisos,
  topes: { porOrigen?: number; totales?: number } = {},
): 'individual' | 'resumen' {
  const porOrigen = topes.porOrigen ?? AVISOS_POR_ORIGEN_POR_DIA;
  const totales = topes.totales ?? AVISOS_TOTALES_POR_DIA;
  return estado.delOrigen < porOrigen && estado.totales < totales ? 'individual' : 'resumen';
}
