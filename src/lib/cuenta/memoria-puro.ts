/**
 * La memoria de corta vida con que el sitio no le pregunta al núcleo por la
 * cuenta en cada pedido: sin red y sin reloj propio, para probarla con
 * `node --test`.
 *
 * Lo que guarda decide permisos (la versión de sesión, si la cuenta está
 * vigente, si un miembro sigue activo), así que vive pocos segundos y se olvida
 * a mano tras cada cambio que el propio sitio o el portal hacen. Con varias
 * instancias el olvido local no alcanza a las demás: por eso el tiempo de vida
 * es corto, y no el olvido, lo que acota cuánto puede seguir aceptándose una
 * sesión cerrada o un plan viejo.
 */

/** Cuánto vive una lectura de la cuenta: lo máximo que una sesión cerrada en OTRA instancia sigue aceptándose. */
export const ACCOUNT_FRESH_MS = 5_000;

/** Cuántas lecturas caben antes de limpiar las vencidas. */
export const ACCOUNT_CACHE_MAX = 5_000;

export type Read<T> = { ok: true; value: T; cached: boolean } | { ok: false; status: number };

export interface FreshMemory<T> {
  /** La lectura guardada si es reciente; si no, la pide y guarda solo una respuesta buena y con forma. */
  through(
    key: string,
    read: () => Promise<{ ok: true; value: T | null } | { ok: false; status: number }>,
    now?: number,
  ): Promise<Read<T>>;
  forget(key: string): void;
  /** Olvida todas las claves que empiezan por `prefix` (los miembros de una cuenta). */
  forgetPrefix(prefix: string): void;
  size(): number;
}

export function createFreshMemory<T>(ttlMs: number = ACCOUNT_FRESH_MS, max: number = ACCOUNT_CACHE_MAX): FreshMemory<T> {
  const entries = new Map<string, { at: number; value: T }>();
  /**
   * Generación de la memoria: sube con cada `forget`/`forgetPrefix`. Una lectura
   * que empezó antes de un olvido pudo traer la cuenta de ANTES del cambio (el
   * pago, la revocación…); si el olvido llegó mientras esperaba la red, su
   * resultado se entrega pero NO se guarda, para no reinstalar durante 5 s la
   * cuenta vieja que el olvido acababa de quitar. Es global y no por clave: de
   * más solo evita guardar una lectura que habría sido buena, y el costo es una
   * consulta de más.
   */
  let generation = 0;
  return {
    async through(key, read, now = Date.now()) {
      const kept = entries.get(key);
      if (kept && now - kept.at < ttlMs) return { ok: true, value: kept.value, cached: true };
      const started = generation;
      const result = await read();
      if (!result.ok || result.value === null) {
        entries.delete(key);
        // Un 200 sin la forma pactada es un núcleo que no se puede leer, no una sesión cerrada.
        return { ok: false, status: result.ok ? 503 : result.status };
      }
      if (generation !== started) return { ok: true, value: result.value, cached: false };
      entries.set(key, { at: now, value: result.value });
      if (entries.size > max) {
        for (const [other, entry] of entries) if (now - entry.at >= ttlMs) entries.delete(other);
      }
      return { ok: true, value: result.value, cached: false };
    },
    forget(key) {
      generation += 1;
      entries.delete(key);
    },
    forgetPrefix(prefix) {
      generation += 1;
      for (const key of [...entries.keys()]) if (key.startsWith(prefix)) entries.delete(key);
    },
    size: () => entries.size,
  };
}
