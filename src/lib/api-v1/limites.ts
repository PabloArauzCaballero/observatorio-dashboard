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
   * Pedidos pesados simultáneos de toda la API, en este proceso. Tres de las
   * diez conexiones del pool como máximo: cada pedido abre hasta tres
   * consultas en paralelo, de modo que el sitio conserva sitio aun con la API
   * al tope. Subirlo es prestarle conexiones al sitio a la API.
   */
  concurrentGlobal: 3,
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

export type GateScope = 'key' | 'global';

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
  private readonly global: number;
  private readonly retryAfterKey: number;
  private readonly retryAfterGlobal: number;
  private readonly byKey = new Map<string, number>();
  private running = 0;

  constructor(
    perKey: number = API_V1_LIMITS.concurrentPerKey,
    global: number = API_V1_LIMITS.concurrentGlobal,
    retryAfterKey: number = API_V1_LIMITS.retryAfterPerKeyS,
    retryAfterGlobal: number = API_V1_LIMITS.retryAfterGlobalS,
  ) {
    this.perKey = perKey;
    this.global = global;
    this.retryAfterKey = retryAfterKey;
    this.retryAfterGlobal = retryAfterGlobal;
  }

  tryAcquire(key: string): GateAdmission {
    // Primero la llave: si ella misma está al tope, no es culpa del servidor.
    if ((this.byKey.get(key) ?? 0) >= this.perKey) {
      return { ok: false, scope: 'key', retryAfter: this.retryAfterKey };
    }
    if (this.running >= this.global) {
      return { ok: false, scope: 'global', retryAfter: this.retryAfterGlobal };
    }
    this.byKey.set(key, (this.byKey.get(key) ?? 0) + 1);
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
}

/** El texto del rechazo por concurrencia, con la causa que le corresponde. */
export function gateRefusal(scope: GateScope): { status: 429 | 503; error: string } {
  return scope === 'key'
    ? {
        status: 429,
        error:
          'Ya hay una consulta de esta llave en curso. Conviene esperar a que termine antes de pedir la siguiente; esta no se contó.',
      }
    : {
        status: 503,
        error:
          'El servicio está atendiendo otras consultas pesadas. Conviene reintentar en unos segundos; esta no se contó.',
      };
}
