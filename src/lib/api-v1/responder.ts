import 'server-only';
import { QuerySlots, runInScope, ScopeAborted, ScopeBusy, SharedReadFailed } from '@/lib/db-scope';
import { jsonResponse } from '@/lib/respond';
import { CORS_HEADERS, apiError, authorize, type ApiCaller } from './auth';
import {
  csvFileName,
  missingParam,
  paramError,
  parseCursorParam,
  parseFormat,
  parsePageSize,
  toCsv,
  usageLogLine,
  type CsvValue,
  type Parsed,
} from './contrato';
import { API_V1_LIMITS, RequestDeadline, withDeadline } from './limites';

/**
 * El recorrido común de toda ruta de `/api/v1`: leer y validar los parámetros,
 * autorizar, pedirle las filas a la ruta y servirlas en JSON o CSV con los
 * encabezados de cupo.
 *
 * Los parámetros se validan ANTES de autorizar (y por tanto de contar cupo):
 * un pedido mal escrito da 400 —y un código de serie sin forma válida, 404—
 * sin gastar una consulta del plan. Lo que la ruta valida sin necesitar el plan
 * ni la base va en su `validate` (que lanza `BadParam` o `NotFound`); lo que
 * necesita leer la base (una serie con forma válida que no existe, un 400 que
 * solo la base puede juzgar) sigue siendo un error de `produce`, y ESE sí
 * cuenta: el núcleo suma la consulta al verificar la llave, antes de leer
 * (DIN-07, abierto en el núcleo). Por la misma razón cuentan el 503 (base
 * ocupada o plazo agotado) y el 499 (el cliente cortó). Solo no cuentan los
 * rechazos anteriores a la verificación: llave, `validate`, ritmo y, para una
 * llave recordada, concurrencia.
 *
 * La ruta solo dice qué filas son y de dónde salen; el contrato —la forma
 * `{data, siguiente, fuente, actualizado}`, los errores, el registro— se
 * escribe una vez.
 */

export type ApiRow = Record<string, CsvValue>;

export interface PageRequest<Q = undefined> {
  caller: ApiCaller;
  params: URLSearchParams;
  offset: number;
  pageSize: number;
  /** Lo que devolvió el `validate` de la ruta (`undefined` si no tiene). */
  query: Q;
}

export interface ApiPage {
  data: ApiRow[];
  siguiente: string | null;
  fuente: string;
  /**
   * Hasta cuándo está al día la fuente que respondió: el instante en que llegó
   * su último dato (ISO 8601) o la fecha o el periodo de ese dato; `null`
   * cuando la fuente no lo registra.
   */
  actualizado: string | null;
  /** Encabezados propios de la ruta (p. ej. `X-Tope-Lugares`). */
  headers?: Record<string, string>;
}

/**
 * Un parámetro que la ruta no acepta: se contesta 400 con el nombre del
 * parámetro y la frase, escrita siempre con `paramError` o `missingParam`.
 */
export class BadParam extends Error {
  readonly param: string;

  constructor(param: string, message: string) {
    super(message);
    this.name = 'BadParam';
    this.param = param;
  }

  /** «El parámetro «x» no es válido: …». */
  static invalid(param: string, rule: string): BadParam {
    return new BadParam(param, paramError(param, rule));
  }

  /** «Falta el parámetro «x»: …». */
  static missing(param: string, rule: string): BadParam {
    return new BadParam(param, missingParam(param, rule));
  }
}

/**
 * Un recurso que la ruta no tiene (un código de serie que no existe): se
 * contesta 404. A diferencia de `BadParam`, el parámetro estaba bien escrito.
 */
export class NotFound extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFound';
  }
}

/** El valor de un parámetro ya leído, o el 400 que corresponde. */
export function accept<T>(parsed: Parsed<T>): T {
  if (!parsed.ok) throw new BadParam(parsed.param, parsed.error);
  return parsed.value;
}

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

function badRequest(error: BadParam, headers: Record<string, string>): Response {
  return apiError(400, error.message, headers, { parametro: error.param });
}

/** Lo que la base contestó fuera de plazo (`statement_timeout`), según PostgreSQL. */
const QUERY_CANCELED = '57014';

/**
 * Cuántas consultas con ámbito corren a la vez en todo el proceso (las
 * conexiones del pool que la API puede tener ocupadas). En `globalThis` por lo
 * mismo que el tope de pedidos: Next puede cargar este módulo más de una vez.
 */
const slotHolder = globalThis as unknown as { __apiV1Slots?: QuerySlots };
const querySlots = (slotHolder.__apiV1Slots ??= new QuerySlots(API_V1_LIMITS.concurrentQueries));

/** Una función que se ejecuta una sola vez. */
function once(fn: () => void): () => void {
  let called = false;
  return () => {
    if (called) return;
    called = true;
    fn();
  };
}

/** Lo que `validate` de una ruta recibe: los parámetros de la consulta. */
export type Validate<Q> = (query: URLSearchParams) => Q;

export async function serve<Q = undefined>(
  request: Request,
  route: string,
  produce: (page: PageRequest<Q>) => Promise<ApiPage>,
  validate?: Validate<Q>,
): Promise<Response> {
  const params = new URL(request.url).searchParams;
  // Lo que se rechaza antes de autorizar: gratis, y lleva el cupo de la última consulta, si se conoce.
  let refused: BadParam | NotFound | null = null;
  let format: 'json' | 'csv' = 'json';
  let pageSize = 0;
  let offset = 0;
  let query = undefined as Q;
  try {
    format = accept(parseFormat(params.get('formato')));
    pageSize = accept(parsePageSize(params.get('pageSize')));
    offset = accept(parseCursorParam(params.get('cursor')));
    if (validate) query = validate(params);
  } catch (error) {
    if (error instanceof BadParam || error instanceof NotFound) refused = error;
    else {
      // Un `validate` que revienta es un defecto de la ruta, no del pedido: JSON, no el 500 vacío de Next.
      console.error(`[observatorio] api-v1 ${route}: la validación falló`, error);
      return apiError(500, 'Error interno al validar el pedido.', {});
    }
  }

  const auth = await authorize(request, {
    heavy: true,
    precheck: (quota) => {
      if (!refused) return null;
      return refused instanceof NotFound
        ? apiError(404, refused.message, quota)
        : badRequest(refused, quota);
    },
  });
  if (!auth.ok) return auth.response;
  const { caller } = auth;

  let page: ApiPage;
  // La lectura en curso, para no devolver el lugar mientras siga usando el pool.
  const live: { work?: Promise<ApiPage>; settled: boolean } = { settled: false };
  try {
    // El pedido ya se cortó (el cliente se fue mientras esperaba): no se lee nada.
    if (request.signal.aborted) throw new ScopeAborted();
    // Con tope de tiempo de punta a punta: si `produce` no termina, el pedido
    // responde 503 igual; el lugar de concurrencia vuelve en el `finally`, pero
    // no antes de que la lectura que quedó viva se asiente.
    page = await withDeadline({ ms: API_V1_LIMITS.requestTimeoutMs, signal: request.signal }, (signal) => {
      const work = runInScope(
        {
          timeoutMs: API_V1_LIMITS.queryTimeoutMs,
          acquireMs: API_V1_LIMITS.poolAcquireMs,
          signal,
          slots: querySlots,
          owner: caller.account.subscriberAccountId,
        },
        () => produce({ caller, params, offset, pageSize, query }),
      );
      live.work = work;
      const mark = () => {
        live.settled = true;
      };
      work.then(mark, mark);
      return work;
    });
  } catch (error) {
    if (error instanceof BadParam) return badRequest(error, caller.headers);
    if (error instanceof NotFound) return apiError(404, error.message, caller.headers);
    if (error instanceof RequestDeadline) {
      console.warn(`[observatorio] api-v1 ${route}: el pedido pasó del tiempo máximo`);
      return apiError(
        503,
        `La consulta pasó de ${API_V1_LIMITS.requestTimeoutMs / 1000} segundos. Conviene acotarla con filtros o pedir páginas más chicas.`,
        { ...caller.headers, 'Retry-After': '30' },
      );
    }
    if (error instanceof ScopeAborted) {
      return apiError(
        499,
        'La consulta se canceló porque el cliente cortó la conexión.',
        caller.headers,
      );
    }
    // `SharedReadFailed`: la lectura compartida, ya admitida, no consiguió conexión (db-scope.ts).
    if (error instanceof ScopeBusy || error instanceof SharedReadFailed) {
      console.warn(`[observatorio] api-v1 ${route}: sin conexión libre a la base`);
      return apiError(503, 'El servicio está ocupado. Conviene reintentar en unos segundos.', {
        ...caller.headers,
        'Retry-After': String(API_V1_LIMITS.retryAfterGlobalS),
      });
    }
    if ((error as { code?: unknown } | null)?.code === QUERY_CANCELED) {
      console.warn(`[observatorio] api-v1 ${route}: la consulta pasó del plazo de la API`);
      return apiError(
        503,
        `La consulta pasó de ${API_V1_LIMITS.queryTimeoutMs / 1000} segundos. Conviene acotarla con filtros o pedir páginas más chicas.`,
        { ...caller.headers, 'Retry-After': '30' },
      );
    }
    // El detalle va al registro: un mensaje de conexión puede llevar el host.
    console.error(`[observatorio] api-v1 ${route}: lectura fallida`, error);
    return apiError(503, 'No fue posible leer los datos. Conviene reintentar en unos minutos.', {
      ...caller.headers,
      'Retry-After': '60',
    });
  } finally {
    const { work } = live;
    if (work && !live.settled) {
      /*
       * El pedido terminó (503 por tiempo) pero `produce` no: la lectura sigue
       * usando el pool, y la señal cortada solo la detiene si respeta la señal.
       * El lugar de la llave y el global se devuelven cuando el trabajo se
       * asienta, o pasado `orphanGraceMs` por si no se asienta nunca.
       */
      const give = once(caller.release);
      const timer = setTimeout(() => {
        console.warn(`[observatorio] api-v1 ${route}: la lectura sigue viva pasado el plazo; se devuelve el lugar`);
        give();
      }, API_V1_LIMITS.orphanGraceMs);
      timer.unref?.();
      const done = () => {
        clearTimeout(timer);
        give();
      };
      work.then(done, done);
    } else {
      caller.release();
    }
  }

  console.info(usageLogLine(route, caller.account.subscriberAccountId, page.data.length));

  const { headers: own = {}, ...body } = page;
  const headers = { ...CORS_HEADERS, ...caller.headers, ...own, 'Cache-Control': 'no-store' };
  if (format === 'csv') {
    return new Response(toCsv(body.data), {
      headers: {
        ...headers,
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${csvFileName(route)}"`,
        ...(body.siguiente ? { 'X-Siguiente': body.siguiente } : {}),
      },
    });
  }
  return jsonResponse(request, body, { headers });
}

/** Una respuesta de un solo objeto (`/uso`): sin página ni CSV. */
export async function serveObject(
  request: Request,
  route: string,
  produce: (caller: ApiCaller) => Record<string, unknown>,
): Promise<Response> {
  const auth = await authorize(request);
  if (!auth.ok) return auth.response;
  auth.caller.release();
  const body = produce(auth.caller);
  console.info(usageLogLine(route, auth.caller.account.subscriberAccountId, 1));
  return Response.json(body, {
    headers: { ...CORS_HEADERS, ...auth.caller.headers, 'Cache-Control': 'no-store' },
  });
}
