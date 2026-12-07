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
 * ── DISEÑO FIJADO (R2-25 y revisiones de seguridad; no reabrir sin un fallo trazado) ──
 *
 * Tres piezas, pensadas juntas porque cada una tapa el hueco de la otra:
 *
 * 1. El lugar de concurrencia de un pedido NO vuelve mientras su lectura siga
 *    viva (`serve`, responder.ts). El 503 por plazo sale a los 25 s, pero el
 *    lugar (por llave y global) se devuelve cuando `produce` se asienta; la
 *    señal cortada cancela las consultas con ámbito. Una lectura que ignora la
 *    señal y no termina nunca devuelve el lugar a los `orphanGraceMs` (60 s)
 *    para no agotar los tres lugares hasta un reinicio. Límite conocido: en esa
 *    ventana de hasta 60 s la lectura huérfana sigue usando el pool.
 *
 * 2. Una lectura COMPARTIDA (`held`, su renovación, `remembered`) nunca hereda
 *    el ámbito del pedido que la arrancó: ni su señal ni su tope de 10 s, o el
 *    visitante que espera la misma promesa recibiría el `ScopeAborted`/57014 de
 *    un pedido ajeno. Pero tampoco corre sin límite cuando la arranca la API
 *    (`sharedRead`): sus claves las escoge quien llama (`views:*`, `search:*`,
 *    `pressPage:*`). Desde el sitio (sin ámbito) corre como siempre.
 *
 * 3. Las construcciones compartidas que arranca la API tienen tope propio,
 *    separado del de los pedidos (`SHARED_READ_LIMITS`): 2 a la vez en el
 *    proceso, una por cuenta, 3 conexiones entre todas, y el `statement_timeout`
 *    del sitio (30 s). SIN COLA: sin lugar se rechaza al instante con
 *    `ScopeBusy`. Eso es lo que impide que la saturación de una cuenta se
 *    propague: una espera que acabara en `ScopeBusy` quedaría en la promesa
 *    que comparten los visitantes del sitio, mientras que un rechazo inmediato
 *    ocurre antes de publicar la entrada (`held` y `remembered` descartan lo
 *    que falla). Quien se une a una construcción ya en curso no gasta lugar.
 *    Los visitantes del sitio no usan estos lugares.
 *    Límites conocidos: una cuenta con la clave fija (`codes`, tableros) puede
 *    verse rechazada si los dos lugares están tomados por otras cuentas (503
 *    contado); el peor caso de conexiones de la API es 4 (consultas de
 *    pedidos) + 3 (construcciones compartidas) de las 10 del pool.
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
  /**
   * Cuántas consultas del proceso pueden correr a la vez: las conexiones del
   * pool que el ámbito puede tener ocupadas. Sin él, sin tope propio.
   */
  slots?: QuerySlots;
  /** Quién origina el pedido (la cuenta de la llave), para limitar lo que cada una arranca de lecturas compartidas. */
  owner?: string;
  /** Verdadero cuando el ámbito terminó: lo que quede corriendo ya no lo usa. */
  closed: boolean;
}

/**
 * Un número de lugares que se piden y se devuelven, con espera acotada.
 *
 * Es el tope de CONEXIONES de las consultas con ámbito: el tope de pedidos
 * (`ConcurrencyGate`) no lo es, porque un pedido abre varias consultas a la vez.
 * Los que esperan se atienden por orden de llegada.
 */
export class QuerySlots {
  private readonly size: number;
  private free: number;
  private readonly waiting: Array<() => void> = [];

  constructor(size: number) {
    this.size = size;
    this.free = size;
  }

  /** Un lugar si hay uno libre ahora mismo, sin esperar; `null` si no. */
  tryTake(): (() => void) | null {
    if (this.free <= 0) return null;
    this.free -= 1;
    return this.giver();
  }

  /** Un lugar, o `ScopeBusy` si no queda ninguno en `waitMs`. Devuelve cómo soltarlo. */
  async take(waitMs: number): Promise<() => void> {
    if (this.free > 0) {
      this.free -= 1;
      return this.giver();
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    let wake: (() => void) | undefined;
    const turn = new Promise<void>((resolve) => {
      wake = resolve;
      this.waiting.push(resolve);
    });
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new ScopeBusy()), waitMs);
    });
    try {
      // `release` le pasa el lugar directo a quien espera: `free` no sube.
      await Promise.race([turn, expired]);
    } catch (error) {
      const at = wake ? this.waiting.indexOf(wake) : -1;
      if (at >= 0) this.waiting.splice(at, 1);
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
    return this.giver();
  }

  private giver(): () => void {
    let given = false;
    return () => {
      if (given) return;
      given = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.free = Math.min(this.size, this.free + 1);
    };
  }

  /** Lugares ocupados ahora mismo. */
  get busy(): number {
    return this.size - this.free;
  }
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
  options: {
    timeoutMs: number;
    acquireMs: number;
    signal?: AbortSignal | undefined;
    slots?: QuerySlots | undefined;
    owner?: string | undefined;
  },
  work: () => Promise<T>,
): Promise<T> {
  const scope: QueryScope = {
    timeoutMs: options.timeoutMs,
    acquireMs: options.acquireMs,
    closed: false,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.slots ? { slots: options.slots } : {}),
    ...(options.owner ? { owner: options.owner } : {}),
  };
  return storage.run(scope, async () => {
    try {
      return await work();
    } finally {
      scope.closed = true;
    }
  });
}

/**
 * Corre `build` FUERA de cualquier ámbito, también en todo lo que arranque
 * (promesas, temporizadores).
 *
 * Para lo que se comparte entre pedidos: la lectura sostenida de `held`, su
 * renovación y el reloj que la renueva, y la memoria de `trade-records`. Una
 * lectura así se construye una vez y la esperan visitantes del sitio y de la
 * API por igual. Si naciera dentro del ámbito del primer pedido —uno de la API—
 * heredaría su tope de diez segundos, su espera de conexión y su señal, y el
 * visitante que espera la misma promesa recibiría el `ScopeAborted` o el 57014
 * de un pedido que no era suyo. Fuera del ámbito corre con el pool del sitio,
 * como si la hubiera pedido el sitio.
 */
export function outsideScope<T>(build: () => T): T {
  return storage.exit(build);
}

/**
 * Los topes de las lecturas compartidas que arranca un pedido de la API.
 *
 *  - `builds`: construcciones simultáneas en todo el proceso. No hacen cola:
 *    sin lugar libre se rechaza AL INSTANTE (`ScopeBusy`), porque una espera
 *    que termina en `ScopeBusy` quedaría guardada en la promesa que comparten
 *    los visitantes del sitio y les propagaría el error. Rechazada al instante,
 *    la entrada de `held`/`remembered` ni llega a publicarse.
 *  - Una por cuenta: una llave no puede ocupar los lugares de todas.
 *  - `queries`: conexiones que esas construcciones tienen ocupadas a la vez
 *    (cada una puede abrir varias consultas). Solo compiten entre ellas.
 *  - `timeoutMs`: el del sitio (30 s, `DASHBOARD_DATABASE_STATEMENT_MS`): quien
 *    comparta la promesa no debe fallar antes de lo que fallaría sin la API.
 */
export const SHARED_READ_LIMITS = {
  builds: 2,
  queries: 3,
  timeoutMs: 30_000,
  acquireMs: 30_000,
} as const;

interface SharedReadState {
  builds: QuerySlots;
  queries: QuerySlots;
  owners: Set<string>;
}

const sharedHolder = globalThis as unknown as { __sharedReadState?: SharedReadState };

/**
 * Construye una lectura que comparten varios pedidos (`held`, `remembered`).
 *
 * - Desde el sitio (sin ámbito): corre sin ámbito, con el pool de siempre.
 * - Desde un pedido de la API: NO hereda el ámbito del pedido (ni su tope de
 *   diez segundos ni su señal: el visitante que espere la misma promesa no debe
 *   recibir el `ScopeAborted` de un pedido ajeno), pero tampoco se libra de
 *   todo límite: cuenta contra `SHARED_READ_LIMITS` (ver arriba) y corre en un
 *   ámbito propio. Si no, una llave podría lanzar construcciones pesadas sin
 *   freno con claves que ella escoge (`views:*`, `search:*`, `pressPage:*`), o
 *   saturar los lugares y hacer fallar a las demás y al sitio.
 */
export function sharedRead<T>(build: () => Promise<T>): Promise<T> {
  const caller = currentScope();
  if (!caller) return outsideScope(build);
  const state = (sharedHolder.__sharedReadState ??= {
    builds: new QuerySlots(SHARED_READ_LIMITS.builds),
    queries: new QuerySlots(SHARED_READ_LIMITS.queries),
    owners: new Set<string>(),
  });
  const owner = caller.owner;
  if (owner && state.owners.has(owner)) return Promise.reject(new ScopeBusy());
  const give = state.builds.tryTake();
  if (!give) return Promise.reject(new ScopeBusy());
  if (owner) state.owners.add(owner);
  const done = () => {
    give();
    if (owner) state.owners.delete(owner);
  };
  return outsideScope(() =>
    runInScope(
      {
        timeoutMs: SHARED_READ_LIMITS.timeoutMs,
        acquireMs: SHARED_READ_LIMITS.acquireMs,
        slots: state.queries,
      },
      build,
    ),
  ).finally(done);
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
 * otro pedido. Lo que se comparte entre pedidos (`held`, `remembered`) NO corre
 * aquí: se construye con `outsideScope`, y la cancelación de un pedido de la
 * API no la toca.
 *
 * Límites que esto no cierra:
 *  - `pg_cancel_backend` se pide por el mismo pool: si el sitio lo tiene
 *    lleno, la cancelación espera conexión. El `statement_timeout` local sigue
 *    siendo el techo de la consulta.
 *  - `pool.connect()` no se puede cancelar: un pedido que se rinde por
 *    `acquireMs` deja su petición en la cola de `pg` hasta que haya conexión
 *    (la conexión que llega se devuelve al instante). El lugar de
 *    `QuerySlots` sí se suelta al rendirse.
 */
export async function scopedQuery(
  pool: ScopedPool,
  scope: QueryScope,
  args: unknown[],
): Promise<unknown> {
  if (scope.signal?.aborted) throw new ScopeAborted();
  // Primero el lugar del proceso (cuántas conexiones puede tener la API), luego la conexión.
  const giveSlot = scope.slots ? await scope.slots.take(scope.acquireMs) : () => undefined;
  let client: ScopedClient;
  try {
    client = await acquire(pool, scope.acquireMs);
  } catch (error) {
    giveSlot();
    throw error;
  }
  if (scope.signal?.aborted) {
    client.release();
    giveSlot();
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
    giveSlot();
  }
}
