import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Un tope propio para las consultas de un pedido, sin tocar a quien consulta.
 *
 * El pool del sitio (`db.ts`) tiene un `statement_timeout` de treinta segundos
 * y una cola de espera larga, pensados para el tablero. `/api/v1` corre en el
 * mismo proceso y no debe heredarlos: un cliente de pago pagina una y otra vez
 * y cada página es una lectura. Este módulo deja que `serve` (la entrada común
 * de la API) abra un «ámbito» —tope de tiempo de la consulta, espera máxima de
 * conexión y la señal del pedido— y que la fachada del pool lo aplique a toda
 * consulta que se haga dentro de él, aunque la haga una función de `src/lib`
 * que no sabe nada de la API.
 *
 * Fuera de un ámbito el pool se comporta exactamente como siempre.
 *
 * Puro respecto de `pg` (recibe el pool como argumento) y sin `server-only`,
 * para probarlo con `node --test` con un pool de mentira.
 */

export interface QueryScope {
  /** `statement_timeout` de cada consulta del ámbito, en milisegundos. */
  timeoutMs: number;
  /** Cuánto espera el ámbito una conexión libre antes de rendirse. */
  acquireMs: number;
  /** El pedido que originó las consultas: si se corta, se cancelan. */
  signal?: AbortSignal;
  /** Verdadero cuando el ámbito terminó: lo que quede corriendo ya no lo usa. */
  closed: boolean;
}

const storage = new AsyncLocalStorage<QueryScope>();

/**
 * Corre `work` dentro de un ámbito y lo cierra al terminar.
 *
 * Cerrarlo importa: el contexto viaja con toda promesa y todo temporizador que
 * nace dentro (`held` arranca su reloj de renovación desde el primer pedido
 * que lo pide), y esos no deben heredar el tope ni la señal de un pedido que
 * ya respondió.
 */
export function runInScope<T>(
  options: { timeoutMs: number; acquireMs: number; signal?: AbortSignal | undefined },
  work: () => Promise<T>,
): Promise<T> {
  const scope: QueryScope = {
    timeoutMs: options.timeoutMs,
    acquireMs: options.acquireMs,
    closed: false,
    ...(options.signal ? { signal: options.signal } : {}),
  };
  return storage.run(scope, async () => {
    try {
      return await work();
    } finally {
      scope.closed = true;
    }
  });
}

/** El ámbito vigente, o `undefined` si no hay uno o ya se cerró. */
export function currentScope(): QueryScope | undefined {
  const scope = storage.getStore();
  return scope && !scope.closed ? scope : undefined;
}

/** Lo que este módulo necesita de una conexión del pool. */
export interface ScopedClient {
  query(...args: unknown[]): Promise<unknown>;
  release(destroy?: boolean | Error): void;
  processID?: number | null;
}

/** Lo que este módulo necesita del pool. */
export interface ScopedPool {
  connect(): Promise<ScopedClient>;
  query(...args: unknown[]): Promise<unknown>;
}

/** El error de una consulta que no llegó a correr porque el pedido ya se había cortado. */
export class ScopeAborted extends Error {
  constructor() {
    super('El pedido se cortó antes de terminar la consulta.');
    this.name = 'ScopeAborted';
  }
}

/** El error de una consulta que no consiguió conexión a tiempo. */
export class ScopeBusy extends Error {
  constructor() {
    super('No hubo una conexión libre a la base a tiempo.');
    this.name = 'ScopeBusy';
  }
}

/** Una conexión del pool, o `ScopeBusy` si no llega en `acquireMs`. */
async function acquire(pool: ScopedPool, acquireMs: number): Promise<ScopedClient> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let late = false;
  const connecting = pool.connect();
  try {
    return await Promise.race([
      connecting,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          late = true;
          reject(new ScopeBusy());
        }, acquireMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
    // La conexión que llegó después de rendirse se devuelve: nadie la espera.
    if (late)
      void connecting.then(
        (client) => client.release(),
        () => undefined,
      );
  }
}

/**
 * Corre una consulta con el tope del ámbito: en una transacción con
 * `SET LOCAL statement_timeout`, que vale solo para esa transacción y no deja
 * rastro en la conexión que vuelve al pool.
 *
 * Si el pedido se corta mientras la consulta corre, se pide a PostgreSQL que
 * la cancele (`pg_cancel_backend`) y la conexión se destruye en vez de volver
 * al pool: una cancelación que llegara tarde no puede alcanzar la consulta de
 * otro pedido. Lo que `held` comparta entre pedidos corre con el ámbito del
 * primero que lo pidió, así que la cancelación de un pedido de la API puede
 * cortar una lectura compartida en curso; falla ese pedido y se rehace en el
 * siguiente, no se sirve nada a medias.
 */
export async function scopedQuery(
  pool: ScopedPool,
  scope: QueryScope,
  args: unknown[],
): Promise<unknown> {
  if (scope.signal?.aborted) throw new ScopeAborted();
  const client = await acquire(pool, scope.acquireMs);
  if (scope.signal?.aborted) {
    client.release();
    throw new ScopeAborted();
  }
  const ms = Math.max(1, Math.trunc(scope.timeoutMs));
  let aborted = false;
  const onAbort = () => {
    aborted = true;
    const pid = client.processID;
    if (typeof pid === 'number')
      void pool.query('SELECT pg_cancel_backend($1)', [pid]).catch(() => undefined);
  };
  scope.signal?.addEventListener('abort', onAbort, { once: true });
  let broken = false;
  try {
    // Una sola ida y vuelta: sin parámetros, el protocolo simple admite dos sentencias.
    await client.query(`BEGIN; SET LOCAL statement_timeout = ${ms}`);
    const result = await client.query(...args);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      broken = true;
    }
    throw aborted ? new ScopeAborted() : error;
  } finally {
    scope.signal?.removeEventListener('abort', onAbort);
    client.release(broken || aborted);
  }
}
