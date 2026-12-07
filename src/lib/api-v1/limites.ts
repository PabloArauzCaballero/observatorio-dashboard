/**
 * Los límites con que `/api/v1` protege la base que comparte con el tablero.
 *
 * Puro —sin `server-only`, sin importar nada— para probarlo con `node --test`.
 * Todo número de protección de la API vive en este archivo; quien lo cambie
 * debe poder leer aquí qué protege cada uno y qué cuesta subirlo.
 *
 * El problema: la API y el tablero público comparten proceso y un pool de diez
 * conexiones (`src/lib/db.ts`). Una página de `/api/v1/lugares` o `/empresas`
 * relee el conjunto entero y lo corta en memoria, así que una llave con un
 * bucle —o un cliente que reintenta mal— puede dejar al sitio esperando
 * conexión. Los ritmos por minuto del plan (60 / 300 / 1.000) no lo evitan:
 * miden pedidos, no cuántos corren a la vez.
 */

export const API_V1_LIMITS = {
  /**
   * Pedidos pesados simultáneos de una misma llave. Uno: un cliente que
   * pagina en serie nunca lo nota; uno que dispara diez a la vez recibe 429.
   */
  concurrentPerKey: 1,
  /**
   * Pedidos pesados simultáneos de una misma CUENTA, con todas sus llaves. Sin
   * él, una cuenta con tres llaves ocupaba los tres lugares globales y dejaba
   * sin servicio a las demás. Dos de tres: una cuenta nunca agota el global.
   */
  concurrentPerAccount: 2,
  /**
   * Pedidos pesados simultáneos de toda la API, en este proceso. Es un tope de
   * PEDIDOS, no de conexiones: una ruta puede abrir varias consultas a la vez
   * (prensa, aduana y series hacen un `Promise.all` de 2; un pedido llega a
   * 3), así que tres pedidos podían tener de 6 a 9 conexiones. Las conexiones
   * las acota `concurrentQueries`.
   */
  concurrentGlobal: 3,
  /**
   * Consultas con ámbito de la API que corren a la vez en todo el proceso, esto
   * es, conexiones del pool de diez que la API tiene ocupadas como máximo. Con
   * cuatro de pedidos y tres de lecturas compartidas (4 + 3 = 7), el sitio
   * conserva al menos tres aun con la API al tope (la renovación en segundo plano de
   * lo sostenido no entra en la cuenta: corre con el pool del sitio, ver db-scope.ts). Una consulta que no
   * encuentra lugar espera hasta `poolAcquireMs` y, si no lo consigue, el
   * pedido es un 503 (`ScopeBusy`). Cubre las lecturas que corren dentro del
   * ámbito del pedido; las lecturas compartidas (`held`, `remembered`) se
   * construyen fuera de él, con sus propios topes (`SHARED_READ_LIMITS`, en
   * db-scope.ts: hasta 3 conexiones más), y no cuentan aquí.
   */
  concurrentQueries: 4,
  /**
   * Cuánto puede tardar un pedido de la API de punta a punta (ms), desde que
   * `produce` empieza hasta que responde. El `statement_timeout` acota cada
   * sentencia, no el pedido: varias sentencias en serie, o una función que no
   * termina, no lo respetan. A los 25 s el pedido se corta con 503, se cancela
   * lo que corría; el lugar de concurrencia vuelve al asentarse la lectura (`orphanGraceMs`).
   */
  requestTimeoutMs: 25_000,
  /**
   * Cuánto se sigue reteniendo el lugar de concurrencia de un pedido que pasó
   * del tope de tiempo (ms) mientras su `produce` sigue corriendo. El 503 sale a
   * tiempo, pero la lectura que quedó viva sigue usando el pool: devolver el
   * lugar de inmediato dejaría a la llave lanzar otra encima y saltarse el tope.
   * El lugar vuelve cuando el trabajo se asienta (lo normal: la señal cortada
   * cancela las consultas) o, como último recurso, tras este plazo, para que un
   * `produce` colgado para siempre no agote los tres lugares hasta un reinicio.
   */
  orphanGraceMs: 60_000,
  /** `Retry-After` (s) del 429 por llave: lo que tarda en terminar una lectura corriente. */
  retryAfterPerKeyS: 2,
  /** `Retry-After` (s) del 503 global: el servidor está ocupado, no la llave. */
  retryAfterGlobalS: 5,
  /**
   * `statement_timeout` (ms) de toda consulta que corre dentro de un pedido de
   * la API. Más bajo que los 30 s del pool del sitio (`DASHBOARD_DATABASE_STATEMENT_MS`):
   * una lectura que no cabe en diez segundos no debe repetirse en cada página
   * de un cliente de pago. Se aplica con `SET LOCAL`, solo a esa transacción.
   */
  queryTimeoutMs: 10_000,
  /**
   * Cuánto espera un pedido de la API una conexión libre (ms) antes de rendirse
   * con 503. El pool del sitio espera 30 s; la API no hace cola tan larga.
   */
  poolAcquireMs: 5_000,
  /**
   * Cuánto se recuerda que el núcleo aceptó una llave (ms). Solo sirve para que
   * esa llave no cuente ni se bloquee por la cuenta de llaves rechazadas de su
   * dirección (una oficina con un programa mal configurado no deja sin
   * servicio a la llave buena). El núcleo sigue verificando CADA pedido: una
   * llave revocada se olvida en el primer 401.
   */
  trustedKeyMs: 24 * 60 * 60_000,
  /**
   * Cuánto se recuerda que una llave agotó su cupo mensual (ms). Mientras
   * dura, el pedido se rechaza sin preguntar al núcleo: cada pregunta sumaría
   * una unidad más al contador del mes (B3) y haría trabajar al núcleo. Es el
   * retraso máximo con que se nota un cambio de plan pagado a mitad de mes.
   */
  exhaustedKeyMs: 30_000,
} as const;

export type GateScope = 'key' | 'account' | 'global';

export type GateAdmission =
  { ok: true; release: () => void } | { ok: false; scope: GateScope; retryAfter: number };

/**
 * Cuántos pedidos pesados corren a la vez, por llave y en total.
 *
 * Un pedido rechazado no deja nada anotado, y `release` es idempotente: se
 * puede llamar desde un `finally` y desde un camino de error sin contar doble.
 * Vive en la memoria del proceso, como los demás frenos de la API.
 */
export class ConcurrencyGate {
  private readonly perKey: number;
  private readonly perAccount: number;
  private readonly global: number;
  private readonly retryAfterKey: number;
  private readonly retryAfterGlobal: number;
  private readonly byKey = new Map<string, number>();
  private readonly byAccount = new Map<string, number>();
  private running = 0;

  constructor(
    perKey: number = API_V1_LIMITS.concurrentPerKey,
    global: number = API_V1_LIMITS.concurrentGlobal,
    retryAfterKey: number = API_V1_LIMITS.retryAfterPerKeyS,
    retryAfterGlobal: number = API_V1_LIMITS.retryAfterGlobalS,
    perAccount: number = API_V1_LIMITS.concurrentPerAccount,
  ) {
    this.perKey = perKey;
    this.perAccount = perAccount;
    this.global = global;
    this.retryAfterKey = retryAfterKey;
    this.retryAfterGlobal = retryAfterGlobal;
  }

  /** `account`: la cuenta de la llave, si se conoce; sin ella solo cuentan la llave y el total. */
  tryAcquire(key: string, account?: string): GateAdmission {
    // Primero la llave y la cuenta: si ellas mismas están al tope, no es culpa del servidor.
    if ((this.byKey.get(key) ?? 0) >= this.perKey) {
      return { ok: false, scope: 'key', retryAfter: this.retryAfterKey };
    }
    if (account !== undefined && (this.byAccount.get(account) ?? 0) >= this.perAccount) {
      return { ok: false, scope: 'account', retryAfter: this.retryAfterKey };
    }
    if (this.running >= this.global) {
      return { ok: false, scope: 'global', retryAfter: this.retryAfterGlobal };
    }
    this.byKey.set(key, (this.byKey.get(key) ?? 0) + 1);
    if (account !== undefined) this.byAccount.set(account, (this.byAccount.get(account) ?? 0) + 1);
    this.running += 1;
    let released = false;
    return {
      ok: true,
      release: () => {
        if (released) return;
        released = true;
        this.running -= 1;
        const left = (this.byKey.get(key) ?? 1) - 1;
        if (left > 0) this.byKey.set(key, left);
        else this.byKey.delete(key);
        if (account !== undefined) {
          const rest = (this.byAccount.get(account) ?? 1) - 1;
          if (rest > 0) this.byAccount.set(account, rest);
          else this.byAccount.delete(account);
        }
      },
    };
  }

  /** Pedidos corriendo ahora mismo. */
  get inFlight(): number {
    return this.running;
  }

  /** Pedidos corriendo ahora mismo con esta llave. */
  inFlightFor(key: string): number {
    return this.byKey.get(key) ?? 0;
  }

  /** Pedidos corriendo ahora mismo con todas las llaves de esta cuenta. */
  inFlightForAccount(account: string): number {
    return this.byAccount.get(account) ?? 0;
  }
}

/**
 * El texto del rechazo por concurrencia, con la causa que le corresponde.
 *
 * `counted` es verdadero cuando el rechazo llegó DESPUÉS de que el núcleo
 * verificó la llave —la primera consulta de una llave que no se recordaba—: ahí
 * el núcleo ya sumó una consulta al mes y decir «no se contó» sería falso.
 */
export function gateRefusal(
  scope: GateScope,
  counted = false,
): { status: 429 | 503; error: string } {
  const tail = counted
    ? 'esta primera consulta de la llave sí se contó, porque el núcleo la sumó al verificarla.'
    : 'esta no se contó.';
  if (scope === 'account') {
    return {
      status: 429,
      error: `Esta cuenta ya tiene ${API_V1_LIMITS.concurrentPerAccount} consultas en curso entre todas sus llaves. Conviene esperar a que termine una antes de pedir otra; ${tail}`,
    };
  }
  return scope === 'key'
    ? {
        status: 429,
        error: `Ya hay una consulta de esta llave en curso. Conviene esperar a que termine antes de pedir la siguiente; ${tail}`,
      }
    : {
        status: 503,
        error: `El servicio está atendiendo otras consultas pesadas. Conviene reintentar en unos segundos; ${tail}`,
      };
}

/** El pedido pasó de `requestTimeoutMs` sin terminar. */
export class RequestDeadline extends Error {
  constructor() {
    super('El pedido pasó del tiempo máximo de la API.');
    this.name = 'RequestDeadline';
  }
}

/**
 * Corre `work` con un tope de tiempo y una señal propia que se corta si el
 * pedido (`signal`) se corta o si el tiempo se acaba.
 *
 * Si el tiempo se acaba, rechaza con `RequestDeadline` aunque `work` siga
 * colgado: quien llama puede devolver su lugar de concurrencia y responder. Lo
 * que `work` deje corriendo recibe la señal cortada (las consultas con ámbito
 * se cancelan) y su resultado se descarta. Siempre limpia su temporizador.
 */
export async function withDeadline<T>(
  options: { ms: number; signal?: AbortSignal | undefined },
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const cut = () => controller.abort();
  if (options.signal?.aborted) controller.abort();
  else options.signal?.addEventListener('abort', cut, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new RequestDeadline());
      controller.abort();
    }, options.ms);
  });
  try {
    return await Promise.race([work(controller.signal), expired]);
  } finally {
    if (timer) clearTimeout(timer);
    options.signal?.removeEventListener('abort', cut);
  }
}
