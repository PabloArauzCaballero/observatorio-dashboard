import { orderCode } from '../cobro-puro';
import { normalizarCodigo } from './reclamo-puro';
import type { Busqueda, PedidoHallado } from './reclamo-servicio';

/**
 * El índice código → pedido del «Ya pagué», sin red y sin base propia.
 *
 * El código de un pedido (`orderCode`) sale de una función fija del
 * identificador y no se puede invertir: para saber qué pedido tiene un código
 * hay que calcular el código de los pedidos recientes. Hacerlo por cada consulta
 * (hasta 50.000 filas y 50.000 hashes en el hilo principal) es una palanca de
 * CPU y de base para quien consulte códigos distintos. Aquí se hace UNA vez y
 * después solo se agregan los pedidos nuevos:
 *
 *  - carga completa (la primera vez y cada `RECONSTRUIR_MS`, para soltar lo que
 *    la base ya no tenga): una sola lectura compartida por todos los que
 *    esperan;
 *  - un código que no está en el índice NO va a la base mientras la última
 *    lectura sea de hace menos de `REFRESCO_MS`; pasado ese tiempo se leen solo
 *    los pedidos posteriores a la última lectura (con un pequeño solape por
 *    transacciones que confirman fuera de orden), así que un pedido recién
 *    hecho aparece en segundos y mil códigos inventados cuestan una lectura
 *    pequeña cada `REFRESCO_MS`, no mil lecturas de la tabla;
 *  - el índice tiene un tope de tamaño (`TOPE`): al pasarlo se sueltan los más
 *    viejos.
 *
 * Falla cerrado: si la base no contesta y el código no está en el índice, la
 * respuesta es `ok: false` («no se pudo mirar»), nunca «no existe».
 */

/** Una fila de pedido tal como la lee la base: lo mínimo, ningún dato personal. */
export interface FilaDePedido {
  id: string;
  planCode: string;
  /** Cuándo se creó, para leer después solo lo posterior. */
  creadoEn: Date;
}

export interface LecturaDePedidos {
  /**
   * Sin `desde`: la ventana completa, de lo más nuevo a lo más viejo, hasta `limite`.
   * Con `desde`: los pedidos creados desde ese instante, de lo más viejo a lo más nuevo.
   */
  (opciones: { desde: Date | null; limite: number }): Promise<FilaDePedido[]>;
}

export interface OpcionesDelIndice {
  leer: LecturaDePedidos;
  ahora(): number;
  /** Cuántos pedidos como máximo guarda (y lee en la carga completa). */
  tope?: number;
  /** Cada cuánto, como mucho, un código desconocido provoca una lectura de los pedidos nuevos. */
  refrescoMs?: number;
  /** Cada cuánto se vuelve a cargar todo. */
  reconstruirMs?: number;
}

export const TOPE_DE_PEDIDOS = 50_000;
export const REFRESCO_MS = 5_000;
export const RECONSTRUIR_MS = 600_000;
/** Los pedidos nuevos por lectura incremental: más que eso en 5 s ya no es tráfico de personas. */
const LIMITE_INCREMENTAL = 20_000;
/** Una transacción lenta puede confirmar un pedido con `created_at` anterior al último leído. */
const SOLAPE_MS = 5_000;

export interface IndiceDePedidos {
  buscar(codigo: string): Promise<Busqueda<PedidoHallado | null>>;
  /** Para las pruebas y el registro: cuántos pedidos hay y cuántas lecturas se hicieron. */
  estado(): { pedidos: number; lecturasCompletas: number; lecturasIncrementales: number };
}

export function crearIndiceDePedidos(opciones: OpcionesDelIndice): IndiceDePedidos {
  const tope = opciones.tope ?? TOPE_DE_PEDIDOS;
  const refrescoMs = opciones.refrescoMs ?? REFRESCO_MS;
  const reconstruirMs = opciones.reconstruirMs ?? RECONSTRUIR_MS;
  const incrementalMax = Math.min(LIMITE_INCREMENTAL, tope);

  let porCodigo = new Map<string, PedidoHallado>();
  let ultimoCreado: Date | null = null;
  let cargadoEn: number | null = null;
  let leidoEn = 0;
  /** Si el último intento de lectura falló: con la base caída hay que esperar `refrescoMs` entre intentos. */
  let falloUltimo = false;
  let enVuelo: Promise<boolean> | null = null;
  let completas = 0;
  let incrementales = 0;

  const agregar = (filas: readonly FilaDePedido[]): void => {
    for (const fila of filas) {
      // Del más viejo al más nuevo: si dos pedidos comparten código, queda el más reciente.
      // El código se calcula UNA vez por fila (es un hash de 64 bits en BigInt: cuesta).
      const codigo = orderCode(fila.id);
      porCodigo.delete(codigo);
      porCodigo.set(codigo, { serviceInquiryId: fila.id, planCode: fila.planCode });
      if (ultimoCreado === null || fila.creadoEn > ultimoCreado) ultimoCreado = fila.creadoEn;
    }
    // Tope de tamaño: el `Map` conserva el orden de inserción, así que lo primero es lo más viejo.
    while (porCodigo.size > tope) {
      const masViejo = porCodigo.keys().next();
      if (masViejo.done) break;
      porCodigo.delete(masViejo.value);
    }
  };

  const cargar = async (): Promise<boolean> => {
    const ahora = opciones.ahora();
    // Sin ningún pedido leído no hay desde dónde seguir: se vuelve a cargar todo (barato, la tabla está vacía).
    const completa = cargadoEn === null || ultimoCreado === null || ahora - cargadoEn >= reconstruirMs;
    try {
      if (completa) {
        const filas = await opciones.leer({ desde: null, limite: tope });
        porCodigo = new Map();
        ultimoCreado = null;
        agregar([...filas].reverse());
        cargadoEn = ahora;
        completas += 1;
      } else {
        const desde = ultimoCreado === null ? null : new Date(ultimoCreado.getTime() - SOLAPE_MS);
        agregar(await opciones.leer({ desde, limite: incrementalMax }));
        incrementales += 1;
      }
      leidoEn = ahora;
      falloUltimo = false;
      return true;
    } catch {
      // Una lectura fallida también cuenta como intento: con la base caída, un código desconocido
      // espera `refrescoMs` antes de provocar otra lectura (si no, cada consulta reintentaría sin espera).
      leidoEn = ahora;
      falloUltimo = true;
      return false;
    }
  };

  /** Una sola lectura a la vez: quienes llegan mientras tanto esperan la misma. */
  const refrescar = (): Promise<boolean> => {
    if (!enVuelo) {
      enVuelo = cargar().finally(() => {
        enVuelo = null;
      });
    }
    return enVuelo;
  };

  return {
    async buscar(codigo) {
      const buscado = normalizarCodigo(codigo);
      if (buscado === null) return { ok: true, valor: null };
      const vencido = cargadoEn !== null && opciones.ahora() - cargadoEn >= reconstruirMs;
      // Tras un intento fallido no se vuelve a leer hasta pasado `refrescoMs`; mientras tanto, sin carga no hay respuesta.
      const enEspera = falloUltimo && opciones.ahora() - leidoEn < refrescoMs;
      if ((cargadoEn === null || vencido) && !enEspera) {
        const hecho = await refrescar();
        // Sin carga y sin nada que mostrar no se puede decir «no existe».
        if (!hecho && cargadoEn === null) return { ok: false };
      } else if (cargadoEn === null) {
        return { ok: false };
      }
      const hallado = porCodigo.get(buscado);
      if (hallado) return { ok: true, valor: hallado };
      // Desconocido: puede ser un pedido de hace unos segundos. Se mira solo lo nuevo, y no más de una vez cada `refrescoMs`.
      if (opciones.ahora() - leidoEn >= refrescoMs) {
        if (!(await refrescar())) return { ok: false };
        const ahoraHallado = porCodigo.get(buscado);
        if (ahoraHallado) return { ok: true, valor: ahoraHallado };
      } else if (falloUltimo) {
        // La última lectura falló hace poco: no se sabe si el pedido existe, no se dice que no (falla cerrado).
        return { ok: false };
      }
      return { ok: true, valor: null };
    },
    estado: () => ({ pedidos: porCodigo.size, lecturasCompletas: completas, lecturasIncrementales: incrementales }),
  };
}
