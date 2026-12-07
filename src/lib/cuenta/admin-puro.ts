/**
 * Lo que el portal y la cuenta de cliente hacen con lo que contesta el núcleo,
 * sin red y sin navegador: el mensaje propio de cada rechazo, la forma del
 * cuerpo de un pago, el libro de pagos con sus reversos y la respuesta neutra
 * de una invitación.
 *
 * Puro, para usarlo en el servidor, en el navegador y con `node --test`: no
 * importa otros módulos del sitio (un `import` de valor sin extensión no corre
 * bajo `node --test`), así que lo poco que repite de `cobro-puro` lo ata una
 * prueba (`tests/unit/admin-contratos.test.mjs`).
 *
 * Regla de esta capa: el núcleo decide, el tablero explica. Un rechazo se
 * traduce por `details.reason` —que es el contrato del núcleo—, nunca por el
 * texto en inglés de su mensaje, que no se reenvía: puede describir el esquema
 * o repetir un dato de la cuenta.
 */

/** Un rechazo del núcleo tal como lo deja `callCore`. */
export interface CoreFailure {
  readonly status: number;
  readonly code: string;
  readonly message?: string;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}

/** La respuesta del tablero a un rechazo: estado HTTP, código propio, mensaje en español y datos útiles. */
export interface Refusal {
  readonly status: number;
  readonly code: string;
  readonly message: string;
  readonly details?: Readonly<Record<string, string | number>>;
}

/** El único medio de pago que acepta el núcleo en `method`. */
export const PAYMENT_METHOD = 'YAPE';

/** Cuántos caracteres (letras y dígitos) debe tener, como mínimo, un número de operación de Yape. */
export const OPERATION_MIN = 6;

/** El tope de caracteres de la referencia en el esquema del núcleo. */
export const REFERENCE_MAX = 200;

/** El motivo en el esquema del núcleo: de 5 a 300 caracteres. */
export const REASON_MIN = 5;
export const REASON_MAX = 300;

/* --------------------------------------------------------------- lectura */

/**
 * `details.reason` del núcleo, o `null`. El núcleo de #153 además da a «cuenta
 * sin plan vigente» su propio `code` (`ACCOUNT_NOT_ENTITLED`); si el motivo no
 * llegara, ese código dice lo mismo.
 */
export function reasonOf(failure: CoreFailure): string | null {
  const reason = failure.details?.['reason'];
  if (typeof reason === 'string') return reason;
  return failure.code === 'ACCOUNT_NOT_ENTITLED' ? 'ACCOUNT_NOT_ENTITLED' : null;
}

/* ---------------------------------------------- núcleo anterior al tablero */

/*
 * DEPENDENCIA DE DESPLIEGUE. Este tablero habla el contrato nuevo del núcleo
 * (`purpose` al activar; `method`, `reason` y un pago SIN `coversUntil` al
 * registrar). Un núcleo anterior valida con `.strict()` y contesta 400
 * `VALIDATION_ERROR` con `details.issues` (`unrecognized_keys`, o `invalid_type`
 * en `coversUntil`). Quien llama sabe qué mandó; estas funciones reconocen ese
 * 400 para degradar con un mensaje que diga la causa y no «revisar los datos».
 * El orden de despliegue es NÚCLEO primero y TABLERO después
 * (docs/operacion-cuentas-y-avisos.md, §8).
 */

interface CoreIssue {
  readonly code: string;
  readonly path: readonly string[];
  readonly message: string;
}

/** Las incidencias de validación del núcleo (`details.issues`), tal como las proyecta su filtro de errores. */
function validationIssues(failure: CoreFailure): CoreIssue[] {
  const issues = failure.details?.['issues'];
  if (!Array.isArray(issues)) return [];
  return issues.flatMap((raw): CoreIssue[] => {
    if (!raw || typeof raw !== 'object') return [];
    const issue = raw as Record<string, unknown>;
    return [
      {
        code: typeof issue['code'] === 'string' ? issue['code'] : '',
        path: Array.isArray(issue['path']) ? issue['path'].map(String) : [],
        message: typeof issue['message'] === 'string' ? issue['message'] : '',
      },
    ];
  });
}

/**
 * Los campos que el núcleo rechazó por desconocidos (`unrecognized_keys`), o
 * `null` si el rechazo no es de esa clase. Un 400 que no los nombra (un núcleo
 * que no repite los campos) devuelve una lista vacía: es de esa clase, pero no
 * se sabe cuál.
 */
export function unknownFieldsOf(failure: CoreFailure): string[] | null {
  if (failure.status !== 400 && failure.status !== 422) return null;
  const unknown = validationIssues(failure).filter((issue) => issue.code === 'unrecognized_keys');
  if (unknown.length === 0) return null;
  const names = new Set<string>();
  for (const issue of unknown) {
    for (const match of issue.message.matchAll(/["']([A-Za-z_][A-Za-z0-9_]*)["']/gu)) names.add(match[1] as string);
  }
  return [...names];
}

/** Si un 400 dice que el núcleo no conoce el campo `field` (no si lo rechazó por otro motivo). */
export function refusesUnknownField(failure: CoreFailure, field: string): boolean {
  const fields = unknownFieldsOf(failure);
  return fields !== null && (fields.length === 0 || fields.includes(field));
}

/** Si un 400 dice que el núcleo exige `coversUntil` (un núcleo anterior: el pago nuevo no lo manda). */
function requiresCoversUntil(failure: CoreFailure): boolean {
  return (
    (failure.status === 400 || failure.status === 422) &&
    validationIssues(failure).some((issue) => issue.code === 'invalid_type' && issue.path[0] === 'coversUntil')
  );
}

/** El rechazo de un núcleo anterior al tablero, con el orden de despliegue que lo arregla; `null` si no lo es. */
export function outdatedCoreRefusal(failure: CoreFailure): Refusal | null {
  const unknown = unknownFieldsOf(failure);
  let what: string | null = null;
  if (unknown !== null) {
    what = unknown.length > 0 ? `los campos ${unknown.map((name) => `«${name}»`).join(', ')}` : 'los campos que este tablero manda';
  } else if (requiresCoversUntil(failure)) {
    what = 'registrar un pago sin «Cubre hasta» (el cálculo de la vigencia)';
  }
  if (what === null) return null;
  return {
    status: 502,
    code: 'CORE_OUTDATED',
    message: `El núcleo aún no soporta ${what}: desplegar el núcleo primero (el orden es núcleo y después tablero) y volver a intentar.`,
  };
}

const text = (value: unknown, max = 80): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim().slice(0, max) : null;

const numeric = (value: unknown): number | null => {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : null;
};

/** «1.250,00»: el formato boliviano. Repite `formatAmount` de `cobro-puro`; una prueba las ata. */
export function amountText(value: number): string {
  const [whole = '0', cents = '00'] = value.toFixed(2).split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/gu, '.')},${cents}`;
}

const PERIOD_WORDS: Record<string, string> = { MONTHLY: 'mensual', ANNUAL: 'anual' };

const STATUS_WORDS: Record<string, string> = {
  PENDING: 'Pendiente',
  TRIAL: 'Prueba',
  ACTIVE: 'Activa',
  GRACE: 'En gracia',
  EXPIRED: 'Vencida',
  SUSPENDED: 'Suspendida',
  CANCELLED: 'Cancelada',
};

/* ------------------------------------------------- rechazos del operador */

const CONFLICT_DEFAULT = 'La acción choca con el estado actual de la cuenta. Recargar la página.';

/**
 * El rechazo del núcleo a una acción del operador, con un mensaje que dice qué
 * hacer. `planName` pone el nombre del plan donde el núcleo manda su código.
 * Lo que no se reconoce cae en el mensaje genérico de su estado HTTP.
 */
export function adminRefusal(
  failure: CoreFailure,
  options: { conflict?: string; planName?: (code: string) => string } = {},
): Refusal {
  const reason = reasonOf(failure);
  const { details } = failure;

  const outdated = outdatedCoreRefusal(failure);
  if (outdated) return outdated;

  if (failure.status === 409 && reason === 'PAYMENT_REFERENCE_DUPLICATE') {
    const existing: Record<string, string> = {};
    const paymentId = text(details?.['existingPaymentId'], 64);
    const accountId = text(details?.['existingSubscriberAccountId'], 64);
    if (paymentId) existing['existingPaymentId'] = paymentId;
    if (accountId) existing['existingSubscriberAccountId'] = accountId;
    return {
      status: 409,
      code: 'PAYMENT_REFERENCE_DUPLICATE',
      message:
        'Ese número de operación de Yape ya está registrado en otro pago. Un mismo pago no se registra dos veces: revisar el número en el comprobante o abrir la cuenta que ya lo tiene.',
      details: existing,
    };
  }

  if (failure.status === 422 && reason === 'PAYMENT_AMOUNT_MISMATCH') {
    const list = numeric(details?.['listPriceBob']);
    const amount = numeric(details?.['amountBob']);
    const plan = text(details?.['planCode']);
    const period = text(details?.['billingPeriod']);
    const planWord = plan ? (options.planName?.(plan) ?? plan) : null;
    const whose = planWord ? ` de ${planWord}${period && PERIOD_WORDS[period] ? ` ${PERIOD_WORDS[period]}` : ''}` : '';
    const extra: Record<string, string | number> = {};
    if (list !== null) extra['listPriceBob'] = list;
    if (amount !== null) extra['amountBob'] = amount;
    if (plan) extra['planCode'] = plan;
    if (period) extra['billingPeriod'] = period;
    return {
      status: 422,
      code: 'PAYMENT_AMOUNT_MISMATCH',
      message:
        `${amount !== null ? `El monto (Bs ${amountText(amount)}) ` : 'El monto '}no es el precio de lista${whose}` +
        `${list !== null ? ` (Bs ${amountText(list)})` : ''}. Si es correcto, confirmar la diferencia y registrar el pago de nuevo.`,
      details: extra,
    };
  }

  const referenceFault = referenceCauseOfCore(failure);
  if (referenceFault) {
    return { status: 400, code: referenceFault, message: REFERENCE_CAUSE_MESSAGES[referenceFault] };
  }

  if (failure.status === 400 && details && 'coversUntil' in details) {
    return {
      status: 400,
      code: 'COVERS_UNTIL_REJECTED',
      message:
        'El núcleo no aceptó la fecha «Cubre hasta»: debe ser de hoy en adelante y no pasar de 13 meses. Lo normal es dejarla vacía y que el núcleo calcule la vigencia.',
    };
  }

  if (failure.status === 409 && reason === 'PAYMENT_REQUIRED') {
    return {
      status: 409,
      code: 'PAYMENT_REQUIRED',
      message:
        'La cuenta no puede quedar Activa sin un pago registrado. Registrar el pago en «Registrar pago»: eso la activa con su vigencia.',
    };
  }

  if (failure.status === 409 && reason === 'INVALID_STATUS_TRANSITION') {
    const from = text(details?.['from'], 20);
    const to = text(details?.['to'], 20);
    const route = from && to ? ` de «${STATUS_WORDS[from] ?? from}» a «${STATUS_WORDS[to] ?? to}»` : '';
    return {
      status: 409,
      code: 'INVALID_STATUS_TRANSITION',
      message: `El núcleo no permite ese cambio de estado${route}. Una cuenta no vuelve a Prueba ni a Pendiente; para dar acceso se registra un pago.`,
    };
  }

  if (failure.status === 409 && reason === 'PAYMENT_NOT_LATEST') {
    const latest = text(details?.['latestPaymentId'], 64);
    return {
      status: 409,
      code: 'PAYMENT_NOT_LATEST',
      message:
        'Solo se anula el pago que cubre el último día vigente de la cuenta. Anular primero ese, o recargar la lista.',
      ...(latest ? { details: { latestPaymentId: latest } } : {}),
    };
  }

  if (failure.status === 409 && reason === 'PAYMENT_PREDATES_SNAPSHOT') {
    return {
      status: 409,
      code: 'PAYMENT_PREDATES_SNAPSHOT',
      message:
        'Este pago es anterior al registro de estados de la cuenta: anularlo no puede devolverla a como estaba. Corregir el plan o el estado a mano en «Plan y estado», con su motivo.',
    };
  }

  if (failure.status === 409 && reason === 'PAYMENT_ALREADY_VOIDED') {
    return { status: 409, code: 'PAYMENT_ALREADY_VOIDED', message: 'Ese pago ya estaba anulado. Recargar la lista.' };
  }

  if (failure.status === 409 && reason === 'NOT_A_PAYMENT') {
    return { status: 409, code: 'NOT_A_PAYMENT', message: 'Solo se anula un pago, no un reverso.' };
  }

  switch (failure.status) {
    case 400:
    case 422:
      return { status: 400, code: 'VALIDATION_ERROR', message: 'El núcleo no aceptó los datos. Revisarlos y volver a intentar.' };
    case 401:
    case 403:
      return { status: 403, code: 'FORBIDDEN', message: 'El operador no tiene permiso para esta acción.' };
    case 404:
      return { status: 404, code: 'NOT_FOUND', message: 'La cuenta no existe o ya no está disponible.' };
    case 409:
      return { status: 409, code: 'CONFLICT', message: options.conflict ?? CONFLICT_DEFAULT };
    case 503:
      return { status: 503, code: 'CORE_UNAVAILABLE', message: 'El núcleo no respondió. Volver a intentar en unos minutos.' };
    default:
      return { status: 502, code: 'CORE_ERROR', message: 'No se pudo completar la acción. Volver a intentar en unos minutos.' };
  }
}

/* ------------------------------------------------ rechazos de la cuenta */

/** Crear una llave: la cuenta sin plan vigente (422) es otro caso que el tope de llaves (409). */
export function keyRefusal(failure: CoreFailure): Refusal {
  if (failure.status === 422 && reasonOf(failure) === 'ACCOUNT_NOT_ENTITLED') {
    return {
      status: 403,
      code: 'NOT_ENTITLED',
      message: 'La cuenta no tiene un plan vigente, así que no puede crear llaves. Renovar el plan para volver a crearlas.',
    };
  }
  if (failure.status === 409) {
    return {
      status: 409,
      code: 'KEY_LIMIT',
      message: 'Se alcanzó el número de llaves del plan. Revocar una para crear otra.',
    };
  }
  return { status: 503, code: 'CORE_REFUSED', message: 'No se pudo crear la llave. Intentar de nuevo en unos minutos.' };
}

/**
 * Lo único que dice la pantalla de una invitación. Es neutro: no afirma que el
 * correo sea nuevo ni que ya tuviera cuenta. NO promete que eso no se pueda
 * inferir: la lista del equipo, que se refresca tras invitar, muestra la fila
 * «Sin activar» solo si el núcleo creó al miembro (riesgo residual aceptado,
 * `docs/operacion-cuentas-y-avisos.md`, §10).
 */
export const INVITATION_NEUTRAL =
  'Si ese correo puede invitarse, le llegará la invitación con el enlace para fijar su contraseña.';

/** El cuerpo de la respuesta a una invitación aceptada: el mismo para un correo nuevo y para uno que ya era cliente. */
export function invitationAnswer(): { aceptado: true; mensaje: string } {
  return { aceptado: true, mensaje: INVITATION_NEUTRAL };
}

/**
 * El token y su vencimiento de lo que contestó el núcleo a una invitación: el
 * núcleo nuevo manda `inviteToken` (real o señuelo, 202); uno anterior mandaba
 * `activationToken` (201). Con ninguno de los dos, `null`.
 */
export function invitationToken(
  data: Readonly<Record<string, unknown>> | null | undefined,
): { token: string; expiresAt: string | null } | null {
  const token = data?.['inviteToken'] ?? data?.['activationToken'];
  if (typeof token !== 'string' || token === '') return null;
  const expires = data?.['inviteExpiresAt'] ?? data?.['activationExpiresAt'];
  return { token, expiresAt: typeof expires === 'string' ? expires : null };
}

/** Sin correo configurado no se puede entregar ninguna invitación: se dice antes de pedir nada al núcleo. */
export const INVITATION_NO_MAIL =
  'Este despliegue no manda correos, así que no puede entregar la invitación. Pedirla al equipo de DatosBolivia.com.';

/**
 * Sumar a una persona al equipo. Un 409 con motivo `LIMIT_REACHED` es el tope
 * de usuarios del plan; sin motivo (un núcleo anterior) puede ser también «el
 * correo ya está en uso», y se contesta con un solo mensaje para los dos.
 */
export function inviteRefusal(failure: CoreFailure): Refusal {
  const reason = reasonOf(failure);
  if (failure.status === 422 && reason === 'ACCOUNT_NOT_ENTITLED') {
    return { status: 403, code: 'NOT_ENTITLED', message: 'La cuenta no tiene un plan vigente: no se puede invitar a nadie.' };
  }
  if (failure.status === 429 && reason === 'INVITE_RATE_LIMIT') {
    return {
      status: 429,
      code: 'INVITE_RATE_LIMIT',
      message: 'Esta cuenta ya mandó muchas invitaciones en las últimas 24 horas. Intentar de nuevo mañana.',
    };
  }
  if (failure.status === 409 && reason === 'LIMIT_REACHED') {
    return {
      status: 409,
      code: 'MEMBER_LIMIT',
      message: 'El plan ya tiene todos sus usuarios. Quitar a una persona para invitar a otra.',
    };
  }
  if (failure.status === 409) {
    return {
      status: 409,
      code: 'MEMBER_CONFLICT',
      // Solo un núcleo anterior contesta así (sin `reason`); el nuevo distingue LIMIT_REACHED y
      // contesta 202 a todo correo. El texto es de la transición: sobra cuando el núcleo nuevo esté desplegado.
      message: 'No se pudo sumar a esa persona: el plan ya tiene todos sus usuarios o el correo ya está en uso.',
    };
  }
  return { status: 503, code: 'CORE_REFUSED', message: 'No se pudo sumar a la persona. Intentar de nuevo en unos minutos.' };
}

/* ---------------------------------------------------- enlaces y propósito */

export type TokenPurpose = 'ACTIVATE' | 'RESET';

/**
 * El enlace de un solo uso con su propósito: `…/cuenta/activar?token=…&uso=reset`.
 * La página lo lee y lo manda con la contraseña, y el núcleo rechaza un token de
 * otro propósito. Un enlace sin `uso` (los emitidos antes de este cambio) se
 * sigue aceptando: no manda propósito y el núcleo acepta cualquiera.
 */
export function linkWithPurpose(link: string, purpose: TokenPurpose): string {
  return `${link}${link.includes('?') ? '&' : '?'}uso=${purpose === 'RESET' ? 'reset' : 'activar'}`;
}

/** El propósito que dice el enlace (`uso`), o `null` si no lo dice o no se entiende. */
export function purposeFromParam(value: unknown): TokenPurpose | null {
  if (value === 'reset') return 'RESET';
  if (value === 'activar') return 'ACTIVATE';
  return null;
}

/** El propósito que llega en el cuerpo de `/api/cuenta/activar`, ya validado; cualquier otra cosa es `null`. */
export function purposeFromBody(value: unknown): TokenPurpose | null {
  return value === 'RESET' || value === 'ACTIVATE' ? value : null;
}

/* ------------------------------------------------------------------ pago */

/** La referencia como la guarda el núcleo: espacios colapsados y recortada. */
export function cleanReference(raw: string): string {
  return raw.replace(/\s+/gu, ' ').trim().slice(0, REFERENCE_MAX);
}

/**
 * La clave con que el núcleo compara referencias (`referenceKey`): NFKC,
 * minúsculas, solo letras y dígitos ASCII. Repite `claveReferencia` de
 * `cobro-puro`; una prueba las ata.
 */
export function referenceKey(raw: string): string {
  return raw.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/gu, '');
}

/** Las cuatro causas con que el núcleo rechaza una referencia (`referenceProblem`, `subscription-reference.ts`). */
export type ReferenceCause =
  | 'REFERENCE_INVALID'
  | 'PAYMENT_REFERENCE_TOO_SHORT'
  | 'PAYMENT_REFERENCE_LOW_ENTROPY'
  | 'PAYMENT_REFERENCE_NO_DIGIT';

/** Pocos caracteres distintos (000000, aaaaaa) no es un número de operación: el mismo mínimo del núcleo. */
export const OPERATION_DISTINCT_MIN = 3;

/**
 * Lo que una referencia puede llevar tras NFKC y minúsculas: letras a-z y cifras 0-9 y los
 * separadores explícitos (espacio - . / _ #) y los caracteres de ancho cero U+200B-U+200D y
 * U+FEFF que trae un pegado. Cualquier otro (tilde, cirílico, símbolo, control) lo rechaza el
 * núcleo: la clave lo descartaría y dos referencias parecidas podrían ser distintas.
 */
const REFERENCE_ALLOWED = /^[a-z0-9 ._/#\-\u200b-\u200d\ufeff]*$/u;

/**
 * Por qué una referencia no sirve, con la causa del núcleo, o `null`. Es la MISMA regla, en el
 * mismo orden, que `referenceProblem` del núcleo (la de un número de operación que se avisa y la
 * de un pago que se registra): solo a-z, 0-9 y separadores; al menos 6 letras o cifras en la
 * clave; al menos 3 distintas; al menos 1 cifra. Una sola función para el cliente y el operador.
 */
export function referenceCause(raw: string): ReferenceCause | null {
  if (!REFERENCE_ALLOWED.test(raw.normalize('NFKC').toLowerCase())) return 'REFERENCE_INVALID';
  const key = referenceKey(raw);
  if (key.length < OPERATION_MIN) return 'PAYMENT_REFERENCE_TOO_SHORT';
  if (new Set(key).size < OPERATION_DISTINCT_MIN) return 'PAYMENT_REFERENCE_LOW_ENTROPY';
  if (!/[0-9]/u.test(key)) return 'PAYMENT_REFERENCE_NO_DIGIT';
  return null;
}

/** El mensaje, en español y con qué hacer, de cada causa; el mismo para el operador y el cliente. */
export const REFERENCE_CAUSE_MESSAGES: Readonly<Record<ReferenceCause, string>> = {
  REFERENCE_INVALID:
    'El número de operación lleva solo letras de la a a la z (sin tildes ni letras de otro alfabeto), cifras y los separadores espacio - . / _ #. Copiarlo del comprobante tal como sale.',
  PAYMENT_REFERENCE_TOO_SHORT: `Falta el número de operación de Yape (al menos ${OPERATION_MIN} letras o cifras): está en el comprobante del cliente y en la app de Yape.`,
  PAYMENT_REFERENCE_LOW_ENTROPY:
    'Ese no parece un número de operación de Yape (repite casi las mismas cifras): revisar el comprobante.',
  PAYMENT_REFERENCE_NO_DIGIT:
    'Un número de operación de Yape lleva al menos una cifra: una palabra sola no es un comprobante. Revisar el comprobante.',
};

/** Por qué un número de operación no sirve, o `null`. Avisa al operador antes de enviar; el núcleo vuelve a decidir. */
export function operationProblem(raw: string): string | null {
  const cause = referenceCause(cleanReference(raw));
  return cause === null ? null : REFERENCE_CAUSE_MESSAGES[cause];
}

const REFERENCE_CAUSES = new Set<string>(Object.keys(REFERENCE_CAUSE_MESSAGES));

/** Las frases en inglés del núcleo (`referenceProblem`, `operationNumberError`) que dicen cada causa. */
const CORE_PHRASES: ReadonlyArray<readonly [RegExp, ReferenceCause]> = [
  [/may only hold/iu, 'REFERENCE_INVALID'],
  [/needs at least \d+ letters or digits/iu, 'PAYMENT_REFERENCE_TOO_SHORT'],
  [/too few different/iu, 'PAYMENT_REFERENCE_LOW_ENTROPY'],
  [/at least one digit/iu, 'PAYMENT_REFERENCE_NO_DIGIT'],
];

/**
 * La causa con que el núcleo rechazó una referencia en un 400, o `null` si el 400 no es por eso.
 * Un pago registrado la trae en `details.reason`; la validación del cuerpo (reclamo y verificación)
 * la trae en el texto de la primera incidencia de `reference` u `operationNumber`: con el código
 * delante («PAYMENT_REFERENCE_NO_DIGIT: …») al verificar y solo la frase en inglés al avisar.
 */
export function referenceCauseOfCore(failure: CoreFailure): ReferenceCause | null {
  if (failure.status !== 400) return null;
  const reason = failure.details?.['reason'];
  if (typeof reason === 'string' && REFERENCE_CAUSES.has(reason)) return reason as ReferenceCause;
  const issues = failure.details?.['issues'];
  if (!Array.isArray(issues)) return null;
  for (const issue of issues as unknown[]) {
    if (!issue || typeof issue !== 'object') continue;
    const { path, message } = issue as { path?: unknown; message?: unknown };
    const field = Array.isArray(path) ? path[0] : null;
    if ((field !== 'reference' && field !== 'operationNumber') || typeof message !== 'string') continue;
    const coded = /^([A-Z_]+):/u.exec(message)?.[1];
    if (coded && REFERENCE_CAUSES.has(coded)) return coded as ReferenceCause;
    const phrase = CORE_PHRASES.find(([pattern]) => pattern.test(message));
    if (phrase) return phrase[1];
  }
  return null;
}

export interface PaymentInput {
  readonly amountBob: number;
  readonly reference: string;
  /** Solo si el operador corrige la vigencia a mano; vacío o ausente la calcula el núcleo. */
  readonly coversUntil?: string | undefined;
  /** El motivo de la corrección de la vigencia. Solo viaja con `coversUntil`: el formulario no tiene otra nota de pago. */
  readonly reason?: string | undefined;
  readonly confirmAmountMismatch?: boolean | undefined;
}

/**
 * El cuerpo de un pago para el tablero y para el núcleo. `coversUntil` NO viaja
 * salvo que el operador lo haya escrito (con motivo): mandarlo siempre marcaría
 * toda vigencia como corregida a mano y haría fallar la renovación anual
 * anticipada. `method` viaja siempre: Yape es el único medio. `reason` viaja solo
 * con `coversUntil` (es el motivo de esa corrección y ahí se valida de 5 a 300
 * letras en `coverageOverrideProblem`): un motivo suelto de 1 a 4 letras haría
 * fallar al núcleo (exige 5 a 300) con un 400 genérico y sin fecha que lo explique.
 */
export function buildPaymentBody(input: PaymentInput): Record<string, unknown> {
  const coversUntil = input.coversUntil?.trim() ?? '';
  const reason = input.reason?.replace(/\s+/gu, ' ').trim() ?? '';
  return {
    amountBob: input.amountBob,
    reference: cleanReference(input.reference),
    method: PAYMENT_METHOD,
    ...(coversUntil ? { coversUntil } : {}),
    ...(coversUntil && reason ? { reason: reason.slice(0, REASON_MAX) } : {}),
    ...(input.confirmAmountMismatch === true ? { confirmAmountMismatch: true } : {}),
  };
}

/** Por qué la vigencia escrita a mano no puede enviarse, o `null` (vacía vale: la calcula el núcleo). */
export function coverageOverrideProblem(coversUntil: string, reason: string, today: string): string | null {
  if (coversUntil.trim() === '') return null;
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(coversUntil) || coversUntil < today) {
    return '«Cubre hasta» debe ser una fecha de hoy en adelante.';
  }
  if (reason.replace(/\s+/gu, ' ').trim().length < REASON_MIN) {
    return `Para corregir la vigencia hay que escribir el motivo (al menos ${REASON_MIN} letras): queda en el historial de la cuenta.`;
  }
  return null;
}

/* -------------------------------------------------------- libro de pagos */

/** Una fila del libro de pagos tal como la devuelve el núcleo; `kind` y lo demás llegan con la migración 0110. */
export interface LedgerItem {
  readonly subscriberPaymentId: string;
  readonly amountBob: string | number;
  readonly coversUntil: string;
  readonly reference: string | null;
  readonly recordedBy: string;
  readonly recordedAt: string;
  readonly kind?: string | null;
  readonly reversesPaymentId?: string | null;
  readonly reversedByPaymentId?: string | null;
  readonly reason?: string | null;
}

export interface LedgerLine {
  readonly item: LedgerItem;
  readonly kind: 'PAYMENT' | 'REVERSAL';
  /** Un pago que ya tiene su reverso. */
  readonly voided: boolean;
  /** El monto en valor absoluto, en centavos: un reverso no se muestra como «Bs -350». */
  readonly cents: number;
  /** El texto «Bs 150,00». */
  readonly amountLabel: string;
  /** Este pago se puede anular ahora: es el que cubre el último día entre los pagos en pie. */
  readonly canVoid: boolean;
}

export interface Ledger {
  readonly lines: readonly LedgerLine[];
  /** Lo cobrado menos lo anulado, en centavos. */
  readonly netCents: number;
  readonly netLabel: string;
  readonly hasReversals: boolean;
}

const toCents = (value: string | number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed * 100) : 0;
};

/**
 * El libro de pagos de una cuenta, listo para pintar: del más reciente al más
 * antiguo, con cada reverso como «Reverso» (monto sin signo), cada pago
 * anulado marcado, la suma neta (pagos menos reversos) y la marca de cuál es el
 * único pago que se puede anular ahora.
 *
 * Un pago está anulado si su propia fila lo dice (`reversedByPaymentId`) o si
 * algún reverso lo nombra (`reversesPaymentId`). El pago que se puede anular es
 * el que cubre el último día entre los que siguen en pie (a igual día, el
 * registrado después), igual que en el núcleo; el núcleo es quien decide de
 * verdad (409 `PAYMENT_NOT_LATEST`), esto solo evita ofrecer un botón que
 * seguro fallaría.
 */
export function buildLedger(items: readonly LedgerItem[]): Ledger {
  const reversed = new Set<string>();
  for (const item of items) {
    if (item.kind === 'REVERSAL' && item.reversesPaymentId) reversed.add(item.reversesPaymentId);
    if (item.reversedByPaymentId) reversed.add(item.subscriberPaymentId);
  }
  const ordered = [...items].sort((a, b) => {
    const diff = Date.parse(b.recordedAt) - Date.parse(a.recordedAt);
    return Number.isNaN(diff) || diff === 0 ? 0 : diff;
  });
  // Como lo decide el núcleo: entre los pagos que siguen en pie, el que cubre el último día; a igual día, el registrado después.
  let latest: LedgerItem | undefined;
  for (const item of [...ordered].reverse()) {
    if (item.kind === 'REVERSAL' || reversed.has(item.subscriberPaymentId)) continue;
    if (latest === undefined || item.coversUntil >= latest.coversUntil) latest = item;
  }

  let net = 0;
  const lines = ordered.map((item): LedgerLine => {
    const kind = item.kind === 'REVERSAL' ? 'REVERSAL' : 'PAYMENT';
    const signed = toCents(item.amountBob);
    // Un reverso del núcleo es negativo; si llegara positivo se resta igual: es la anulación de un pago.
    net += kind === 'REVERSAL' ? -Math.abs(signed) : signed;
    const cents = Math.abs(signed);
    return {
      item,
      kind,
      voided: kind === 'PAYMENT' && reversed.has(item.subscriberPaymentId),
      cents,
      amountLabel: `Bs ${amountText(cents / 100)}`,
      canVoid: latest !== undefined && item.subscriberPaymentId === latest.subscriberPaymentId,
    };
  });
  return {
    lines,
    netCents: net,
    netLabel: `Bs ${amountText(net / 100)}`,
    hasReversals: lines.some((line) => line.kind === 'REVERSAL'),
  };
}

/* ------------------------------------------------------------- historial */

export interface EventItem {
  readonly subscriberAccountEventId: string;
  readonly kind: string;
  readonly oldValue?: Readonly<Record<string, unknown>> | null;
  readonly newValue?: Readonly<Record<string, unknown>> | null;
  readonly actor: string;
  readonly reason?: string | null;
  readonly occurredAt: string;
}

const EVENT_WORDS: Record<string, string> = {
  PLAN_CHANGED: 'Cambio de plan',
  STATUS_CHANGED: 'Cambio de estado',
  PAYMENT_RECORDED: 'Pago registrado',
  PAYMENT_REVERSED: 'Pago anulado',
};

/** «Cambio de estado: Activa → Suspendida» para una entrada del historial; lo que no se reconoce se nombra sin inventar. */
export function eventLine(event: EventItem): string {
  const title = EVENT_WORDS[event.kind] ?? 'Cambio en la cuenta';
  const before = event.oldValue ?? {};
  const after = event.newValue ?? {};
  const key = event.kind === 'PLAN_CHANGED' ? 'planCode' : event.kind === 'STATUS_CHANGED' ? 'status' : null;
  if (!key) return title;
  const from = text(before[key], 40);
  const to = text(after[key], 40);
  if (!to) return title;
  const word = (value: string): string => (key === 'status' ? (STATUS_WORDS[value] ?? value) : value);
  return from ? `${title}: ${word(from)} → ${word(to)}` : `${title}: ${word(to)}`;
}

/* ---------------------------------------------------------- estado de pago */

/**
 * Qué decir cuando faltan datos del cobro en la aplicación del portal. Si lo
 * que falta es el archivo del QR (una ruta propia del sitio que no está en
 * `public/`), se nombra el archivo: «variable inválida» mandaría a revisar una
 * variable que está bien.
 */
export function paymentSetupProblems(
  missing: readonly string[],
  qrUrl: string,
): { variables: readonly string[]; missingFile: string | null } {
  const qrMissing = missing.includes('SERVICIOS_QR_URL');
  const localFile = qrUrl.startsWith('/') && !qrUrl.startsWith('//') ? qrUrl.split(/[?#]/u)[0] ?? null : null;
  if (qrMissing && localFile) {
    return { variables: missing.filter((name) => name !== 'SERVICIOS_QR_URL'), missingFile: localFile };
  }
  return { variables: missing, missingFile: null };
}
