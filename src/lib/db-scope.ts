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
 *    …). Desde el sitio (sin ámbito) corre como siempre. (`pressPage:*` NO es una
 *    clave escogida: el límite del cliente se redondea a `PRESS_PAGE_SIZES`.)
 *
 * 3. Las construcciones compartidas que arranca la API tienen tope propio,
 *    separado del de los pedidos (`SHARED_READ_LIMITS`), y de DOS clases según
 *    quién escoge la clave:
 *      - Claves ESCOGIDAS por el cliente (`views:*`, `search:*`;
 *        `sharedRead` sin opciones): 2 a la vez en el proceso y UNA por cuenta
 *        (`owners`): una llave no puede lanzar construcciones sin fin ni
 *        ocupar los lugares de todas.
 *      - Claves FIJAS, que fija el código y no el cliente (`observatory`,
 *        `sources`, `macroAnnual`, `boliviaPanel`, `codes`…; todo `held` y la
 *        clave `codes` de aduana; opción `fixed`): su propio conjunto de
 *        lugares (`fixedBuilds`: 8), SIN tope por cuenta. Son un número finito
 *        y cada una se construye una sola vez (una promesa compartida), así que
 *        una cuenta no las multiplica; y una petición legítima necesita varias
 *        a la vez (`GET /api/v1/series` sin `fuente` lee cuatro en paralelo, y
 *        `readObservatory` + `readSources` van juntas en cada serie diaria):
 *        el tope por cuenta las rechazaba entre sí (503 cobrado, reproducido
 *        por la revisión V2-25).
 *    En ambas: 3 conexiones entre todas las construcciones y el
 *    `statement_timeout` del sitio (30 s). SIN COLA: sin lugar se rechaza al
 *    instante con `ScopeBusy`.
 *    Invariantes (cada una tiene su prueba en `api-v1-limites.test.mjs`):
 *      a. El lugar se pide ANTES de publicar la entrada de `held`/`remembered`
 *         (`sharedReadNow` lanza `ScopeBusy` de forma sincrónica): un visitante
 *         del sitio o de otra cuenta nunca llega a ver un rechazo ajeno, ni
 *         siquiera reanudado entre dos microtareas. Un `ScopeBusy` que sale de
 *         una lectura compartida significa SIEMPRE «rechazada antes de
 *         publicar».
 *      b. Lo que falle DESPUÉS de admitida (la base saturada: `acquireMs` de
 *         30 s, como el pool del sitio) se entrega como `SharedReadFailed`, no
 *         como `ScopeBusy`: la promesa compartida no guarda un rechazo que
 *         parezca de otra cuenta. `serve` lo contesta igual (503).
 *      c. Una lectura compartida que arranca dentro de otra (`views:*` →
 *         `codes`) no pide lugar: ya corre en el ámbito compartido (`shared`)
 *         y hereda sus topes. Sin esto una sola petición fría de aduana
 *         ocupaba los dos lugares, y dos cuentas se rechazaban entre sí.
 *      d. Quien se une a una construcción ya en curso no gasta lugar. Los
 *         visitantes del sitio no usan estos lugares.
 *    Límites conocidos (no los cierra este módulo):
 *      - Dos cuentas con `views:*`/`search:*` distintas ocupan
 *        los dos lugares y la tercera cuenta recibe un 503 contado hasta que
 *        terminen (≤ 30 s). Las claves fijas (`codes`, las series…) tienen sus
 *        lugares aparte y no lo sufren; las claves escogidas por el cliente, sí.
 *      - CAUSA «servicio ocupado» (503, `Retry-After`) que NO es culpa de la
 *        cuenta que la recibe: (a) el cupo de lecturas compartidas escogidas
 *        está tomado por OTROS clientes; (b) una misma cuenta, con una o con
 *        varias llaves, pidió dos consultas frías DISTINTAS de aduana/prensa
 *        (claves escogidas) a la vez: `owners` solo deja una construcción por
 *        cuenta, y la segunda se rechaza aunque el gate de pedidos
 *        (`concurrentPerAccount`) la admitiera. Los dos casos se cobran como un
 *        503 más; reintentar tras `Retry-After` funciona (la primera ya dejó su
 *        lectura guardada). Está dicho también en `/api/v1/openapi.json`.
 *      - Una cuenta con varias llaves ocupa a lo sumo un lugar de construcción
 *        escogida aquí y, en `ConcurrencyGate`, `concurrentPerAccount` pedidos
 *        pesados.
 *      - La RENOVACIÓN en segundo plano de una clave caliente vencida
 *        (`hold.ts`, `renew`) corre fuera de todo ámbito, como la del reloj: no
 *        toma el lugar de la cuenta cuyo pedido la disparó.
 *      - El peor caso de conexiones de la API es 4 (consultas de pedidos) + 3
 *        (construcciones compartidas) = 7 de las 10 del pool; el sitio
 *        conserva tres como mínimo. Esta cuenta NO incluye la renovación en
 *        segundo plano: una clave sostenida (`held`) vencida se rehace FUERA de
 *        todo ámbito, con el pool del sitio (una consulta por entrada, y a lo
 *        más una a la vez la renovación disparada por el reloj), y no toma
 *        lugar de la API. Las entradas sostenidas son un conjunto finito fijado
 *        por el código (las páginas de prensa de entrada se redondean a
 *        `PRESS_PAGE_SIZES`: 2 páginas × 3 tamaños), de modo que ninguna llave
 *        puede ampliar ese trabajo en segundo plano.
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
  /**
   * Verdadero en el ámbito de una lectura compartida (`sharedRead`): una lectura
   * compartida que arranca dentro de otra corre aquí mismo, sin pedir otro lugar.
   */
  shared?: boolean;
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

/*
 * El almacén del ámbito cuelga de `globalThis`, igual que los topes
 * (`__sharedReadState`, `__apiV1Slots`): si Next cargara este módulo dos veces
 * (un paquete para `serve` y otro para la fachada del pool de `db.ts`),
 * cada copia tendría su propio `AsyncLocalStorage` y el ámbito no se aplicaría a
 * ninguna consulta, sin error. Con uno solo compartido, las dos copias ven el mismo.
 */
const scopeHolder = globalThis as unknown as { __apiV1ScopeStorage?: AsyncLocalStorage<QueryScope> };
const storage = (scopeHolder.__apiV1ScopeStorage ??= new AsyncLocalStorage<QueryScope>());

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
    shared?: boolean | undefined;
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
    ...(options.shared ? { shared: true } : {}),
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
 *    los visitantes del sitio y les propagaría el error. Rechazada al instante
 *    (y de forma sincrónica, ver `sharedReadNow`), la entrada de
 *    `held`/`remembered` ni llega a publicarse.
 *  - `fixedBuilds`: lugares aparte para claves FIJAS (`fixed`: todo `held` y
 *    `codes`), sin tope por cuenta: dos cuentas con claves escogidas no pueden
 *    dejarlas sin lugar, y una petición que lee varias claves fijas a la vez
 *    (series) no se rechaza a sí misma.
 *  - Una por cuenta, SOLO para claves escogidas por el cliente: una llave no
 *    puede ocupar los lugares de todas.
 *  - `queries`: conexiones que esas construcciones tienen ocupadas a la vez
 *    (cada una puede abrir varias consultas). Solo compiten entre ellas.
 *  - `timeoutMs`: el del sitio (30 s, `DASHBOARD_DATABASE_STATEMENT_MS`): quien
 *    comparta la promesa no debe fallar antes de lo que fallaría sin la API.
 */
export const SHARED_READ_LIMITS = {
  builds: 2,
  fixedBuilds: 8,
  queries: 3,
  timeoutMs: 30_000,
  acquireMs: 30_000,
} as const;

interface SharedReadState {
  builds: QuerySlots;
  fixed: QuerySlots;
  queries: QuerySlots;
  owners: Set<string>;
}

const sharedHolder = globalThis as unknown as { __sharedReadState?: SharedReadState };

/** Lo que falla en una lectura compartida YA admitida (no es un rechazo de admisión). */
export class SharedReadFailed extends Error {
  constructor(options?: { cause?: unknown }) {
    super('La lectura compartida no consiguió conexión a la base a tiempo.', options);
    this.name = 'SharedReadFailed';
  }
}

/** Un `ScopeBusy` tardío (dentro de la lectura) no se publica como rechazo de admisión. */
function notAdmissionBusy(error: unknown): never {
  throw error instanceof ScopeBusy ? new SharedReadFailed({ cause: error }) : error;
}

export interface SharedReadOptions {
  /**
   * Clave fija (la fija el código, no el cliente): usa los lugares de claves
   * fijas y no cuenta contra el tope por cuenta. Sin esto la clave se
   * considera escogida por el cliente (`views:*`, `search:*`…).
   */
  fixed?: boolean;
}

/**
 * Construye una lectura que comparten varios pedidos (`held`, `remembered`),
 * pidiendo el lugar de forma SINCRÓNICA: sin lugar lanza `ScopeBusy` aquí
 * mismo, antes de que quien llama publique nada.
 *
 * - Desde el sitio (sin ámbito): corre sin ámbito, con el pool de siempre.
 * - Dentro de otra lectura compartida (ámbito `shared`): corre ahí mismo, sin
 *   pedir otro lugar (`views:*` lee `codes` mientras se construye).
 * - Desde un pedido de la API: NO hereda el ámbito del pedido (ni su tope de
 *   diez segundos ni su señal: el visitante que espere la misma promesa no debe
 *   recibir el `ScopeAborted` de un pedido ajeno), pero tampoco se libra de
 *   todo límite: cuenta contra `SHARED_READ_LIMITS` (ver arriba) y corre en un
 *   ámbito propio. Si no, una llave podría lanzar construcciones pesadas sin
 *   freno con claves que ella escoge (`views:*`, `search:*`), o
 *   saturar los lugares y hacer fallar a las demás y al sitio. Las claves
 *   fijas (`options.fixed`) usan sus propios lugares y no cuentan por cuenta.
 */
export function sharedReadNow<T>(build: () => Promise<T>, options: SharedReadOptions = {}): Promise<T> {
  const caller = currentScope();
  if (!caller) return outsideScope(build);
  if (caller.shared) return build().catch(notAdmissionBusy);
  const state = (sharedHolder.__sharedReadState ??= {
    builds: new QuerySlots(SHARED_READ_LIMITS.builds),
    fixed: new QuerySlots(SHARED_READ_LIMITS.fixedBuilds),
    queries: new QuerySlots(SHARED_READ_LIMITS.queries),
    owners: new Set<string>(),
  });
  // Una clave fija no cuenta contra la cuenta: son pocas, cada una se construye una vez y una
  // misma petición puede leer varias a la vez. Solo la que escoge el cliente se limita por cuenta.
  const owner = options.fixed ? undefined : caller.owner;
  if (owner && state.owners.has(owner)) throw new ScopeBusy();
  const give = options.fixed ? state.fixed.tryTake() : state.builds.tryTake();
  if (!give) throw new ScopeBusy();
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
        shared: true,
      },
      build,
    ),
  )
    .catch(notAdmissionBusy)
    .finally(done);
}

/** Como `sharedReadNow`, pero el rechazo de admisión llega como promesa rechazada. */
export function sharedRead<T>(build: () => Promise<T>, options: SharedReadOptions = {}): Promise<T> {
  try {
    return sharedReadNow(build, options);
  } catch (error) {
    return Promise.reject(error);
  }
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
    // El pedido se cortó entre el BEGIN y el envío de la consulta: `pg_cancel_backend`
    // ya se pidió sobre un backend ocioso y no la alcanzaría; no se envía.
    if (scope.signal?.aborted) throw new ScopeAborted();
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
