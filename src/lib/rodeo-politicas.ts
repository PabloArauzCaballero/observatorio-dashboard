/**
 * La decisión de un tope por dirección, sin estado propio ni servidor.
 *
 * Recibe los contadores por parámetro (`Cupos`): en el servidor son los de
 * `ip-limit.ts`; en las pruebas, los mismos de verdad o uno de mentira. Así la
 * política se prueba con `node --test` sin levantar nada.
 *
 * Las cifras viven en `rodeo-constantes.ts`. Aquí solo se decide, en este orden y
 * parando en lo primero que falle:
 *   1. pedidos por hora y por día;
 *   2. páginas profundas por hora y por día (solo si el pedido es de una);
 *   3. filas servidas por hora y por día (se reservan antes de leer).
 *
 * Un pedido rechazado no cuenta en ningún contador: si pasó los primeros topes
 * y cayó en uno posterior, se deshace lo que ya había anotado.
 */

/** Lo que `admit` de `ip-limit.ts` devuelve. */
export interface Admision {
  ok: boolean;
  retryAfter: number;
  /** Quita el pedido que esta admisión anotó (ver `ip-limit.ts`). */
  deshacer?: (() => void) | undefined;
}

/** Los contadores que la política necesita; la forma de `admit`, `remaining` y `reserve`. */
export interface Cupos {
  admit: (nombre: string, ip: string, maximo: number, ventanaMs: number) => Admision;
  remaining: (nombre: string, ip: string, maximo: number, ventanaMs: number) => number;
  reserve: (
    nombre: string,
    ip: string,
    cantidad: number,
    ventanaMs: number,
  ) => { saldar: (usadas: number) => void };
  /**
   * Segundos hasta que al presupuesto le queden `necesita` unidades, contados
   * desde el primer gasto de la ventana. Sin ella se usa el reintento fijo.
   */
  waitFor?: (
    nombre: string,
    ip: string,
    maximo: number,
    ventanaMs: number,
    necesita: number,
  ) => number;
}

/** La parte de `PoliticaRodeo` (ver `rodeo-constantes.ts`) que esta función lee. */
export interface PoliticaLeida {
  id: string;
  pedidosPorHora: number;
  pedidosPorDia?: number | undefined;
  filasPorHora?: number | undefined;
  filasPorDia?: number | undefined;
  paginasProfundasPorHora?: number | undefined;
  paginasProfundasPorDia?: number | undefined;
}

export type MotivoRodeo = 'pedidos' | 'paginas' | 'filas';

export interface OpcionesEntrada {
  /** El pedido es de una página que no es la primera. */
  profunda?: boolean;
  /** Filas que se reservan antes de leer; lo servido se salda con `saldar`. */
  filasEsperadas?: number;
  /**
   * Con el presupuesto corto no rechazar: reservar lo que queda (como mucho
   * `filasEsperadas`) y decir cuánto fue en `reservadas`. Solo se rechaza si no
   * queda nada. Para quien puede servir un archivo más chico en vez de un 429.
   */
  reservaParcial?: boolean;
  /** Multiplica los topes (para la dirección común `sin-ip`). */
  factor?: number;
  /** Reintento sugerido, en segundos, cuando se agota un presupuesto de filas. */
  reintentoFilasHoraS?: number;
  reintentoFilasDiaS?: number;
}

/** Qué tope se agotó: cuánto vale y de qué ventana, para decirlo en el 429. */
export interface LimiteAgotado {
  maximo: number;
  ventana: 'hora' | 'dia';
}

export type Entrada =
  | {
      ok: true;
      /** Las filas que quedaron reservadas: una cota superior de lo que la ruta puede servir. */
      reservadas: number;
      saldar: (filasServidas: number) => void;
      /** Deshace todo lo anotado (pedidos, páginas y filas reservadas): para un rechazo posterior. */
      anular: () => void;
    }
  | { ok: false; motivo: MotivoRodeo; retryAfter: number; limite: LimiteAgotado };

export const HORA_MS = 60 * 60 * 1000;
export const DIA_MS = 24 * HORA_MS;

/** Un tope multiplicado, siempre entero y de al menos uno. */
function escalado(maximo: number, factor: number): number {
  return Math.max(1, Math.floor(maximo * factor));
}

/**
 * Admite o rechaza un pedido de `ip` bajo `politica`.
 *
 * Un pedido rechazado no cuenta: quien insiste no alarga su propia espera, y lo
 * que ya se había anotado en los topes anteriores se deshace.
 */
export function entrar(
  politica: PoliticaLeida,
  ip: string,
  cupos: Cupos,
  opciones: OpcionesEntrada = {},
): Entrada {
  const factor = opciones.factor ?? 1;
  const { id } = politica;
  const anotados: Array<() => void> = [];
  const deshacerAnotados = (): void => {
    for (const deshacer of anotados) deshacer();
  };

  const ventanas: Array<[sufijo: 'h' | 'd', maximo: number | undefined, ms: number]> = [
    ['h', politica.pedidosPorHora, HORA_MS],
    ['d', politica.pedidosPorDia, DIA_MS],
  ];
  for (const [sufijo, maximo, ms] of ventanas) {
    if (maximo === undefined) continue;
    const tope = escalado(maximo, factor);
    const admision = cupos.admit(`${id}:pedidos-${sufijo}`, ip, tope, ms);
    if (!admision.ok) {
      deshacerAnotados();
      return {
        ok: false,
        motivo: 'pedidos',
        retryAfter: admision.retryAfter,
        limite: { maximo: tope, ventana: sufijo === 'h' ? 'hora' : 'dia' },
      };
    }
    if (admision.deshacer) anotados.push(admision.deshacer);
  }

  if (opciones.profunda) {
    const paginas: Array<[sufijo: 'h' | 'd', maximo: number | undefined, ms: number]> = [
      ['h', politica.paginasProfundasPorHora, HORA_MS],
      ['d', politica.paginasProfundasPorDia, DIA_MS],
    ];
    for (const [sufijo, maximo, ms] of paginas) {
      if (maximo === undefined) continue;
      const tope = escalado(maximo, factor);
      const admision = cupos.admit(`${id}:paginas-${sufijo}`, ip, tope, ms);
      if (!admision.ok) {
        deshacerAnotados();
        return {
          ok: false,
          motivo: 'paginas',
          retryAfter: admision.retryAfter,
          limite: { maximo: tope, ventana: sufijo === 'h' ? 'hora' : 'dia' },
        };
      }
      if (admision.deshacer) anotados.push(admision.deshacer);
    }
  }

  const esperadas = Math.max(0, Math.floor(opciones.filasEsperadas ?? 0));
  const presupuestos: Array<{
    nombre: string;
    maximo: number;
    ms: number;
    reintento: number;
    ventana: 'hora' | 'dia';
  }> = [];
  if (politica.filasPorHora !== undefined) {
    presupuestos.push({
      nombre: `${id}:filas-h`,
      maximo: escalado(politica.filasPorHora, factor),
      ms: HORA_MS,
      reintento: opciones.reintentoFilasHoraS ?? 900,
      ventana: 'hora',
    });
  }
  if (politica.filasPorDia !== undefined) {
    presupuestos.push({
      nombre: `${id}:filas-d`,
      maximo: escalado(politica.filasPorDia, factor),
      ms: DIA_MS,
      reintento: opciones.reintentoFilasDiaS ?? 3_600,
      ventana: 'dia',
    });
  }
  // Se consultan todos antes de reservar en alguno: un rechazo no deja reservas colgadas.
  // Si varios están agotados, la espera es la del que tarda más: volver antes sería otro 429.
  let rechazo: { retryAfter: number; limite: LimiteAgotado } | null = null;
  let aReservar = esperadas;
  for (const presupuesto of presupuestos) {
    const queda = cupos.remaining(presupuesto.nombre, ip, presupuesto.maximo, presupuesto.ms);
    if (opciones.reservaParcial && queda > 0) {
      aReservar = Math.min(aReservar, Math.floor(queda));
      continue;
    }
    if (queda > 0 && queda >= esperadas) continue;
    const espera = cupos.waitFor
      ? cupos.waitFor(
          presupuesto.nombre,
          ip,
          presupuesto.maximo,
          presupuesto.ms,
          opciones.reservaParcial ? 1 : Math.max(1, esperadas),
        )
      : presupuesto.reintento;
    if (!rechazo || espera > rechazo.retryAfter) {
      rechazo = {
        retryAfter: espera,
        limite: { maximo: presupuesto.maximo, ventana: presupuesto.ventana },
      };
    }
  }
  if (rechazo) {
    deshacerAnotados();
    return { ok: false, motivo: 'filas', ...rechazo };
  }
  const reservas = presupuestos.map((presupuesto) =>
    cupos.reserve(presupuesto.nombre, ip, aReservar, presupuesto.ms),
  );
  return {
    ok: true,
    reservadas: aReservar,
    saldar: (filasServidas) => {
      // Nunca se anota más de lo reservado: la reserva es la cota que se verificó antes de leer.
      const anotadas = Math.min(Math.max(0, filasServidas), aReservar);
      for (const reserva of reservas) reserva.saldar(anotadas);
    },
    anular: () => {
      deshacerAnotados();
      for (const reserva of reservas) reserva.saldar(0);
    },
  };
}

/**
 * La nota del archivo recortado cuando la lectura se cortó en el tope y no se
 * sabe cuántas filas tiene la selección. `servicios` es la ruta de los planes.
 */
export function notaRecorteAbierto(tope: string, servicios: string): string {
  return `Archivo recortado: primeras ${tope} filas de una selección mayor. La descarga completa es parte de los planes de DatosBolivia.com: datosbolivia.com${servicios}`;
}

/** Una espera dicha como se lee: «un minuto», «12 minutos», «3 horas». */
export function esperaLegible(segundos: number): string {
  const s = Math.max(1, Math.ceil(segundos));
  if (s < 60) return 'menos de un minuto';
  const minutos = Math.ceil(s / 60);
  if (minutos === 1) return 'un minuto';
  if (minutos < 120) return `${minutos} minutos`;
  const horas = Math.ceil(s / 3_600);
  return horas === 1 ? 'una hora' : `${horas} horas`;
}

/**
 * El texto del 429 según lo que se agotó; siempre en español. Con `retryAfter`
 * dice cuánto esperar de verdad (la espera hasta que venza lo gastado, que va
 * de minutos a un día); con `limite`, de cuánto era el tope.
 */
export function mensajeRodeo(
  motivo: MotivoRodeo,
  retryAfter?: number,
  limite?: LimiteAgotado,
): string {
  const cierre =
    'Con un plan de DatosBolivia.com estos datos no tienen este tope; la API con llave (/api/v1) tiene el cupo de su plan.';
  const espera = retryAfter === undefined ? 'más tarde' : `en ${esperaLegible(retryAfter)}`;
  const por = limite ? (limite.ventana === 'hora' ? ' por hora' : ' por día') : '';
  switch (motivo) {
    case 'pedidos':
      return `Demasiadas consultas a estos datos desde esta dirección${limite ? ` (el tope es de ${limite.maximo.toLocaleString('es-BO')}${por})` : ''}. El uso normal del tablero no llega a este límite; vuelva a intentar ${espera}. ${cierre}`;
    case 'paginas':
      return `Demasiadas páginas seguidas del mismo listado desde esta dirección${limite ? ` (el tope es de ${limite.maximo.toLocaleString('es-BO')}${por})` : ''}. Ojear un listado no llega a este límite; recorrerlo entero sí. Vuelva a intentar ${espera}. ${cierre}`;
    case 'filas':
      return `Se alcanzó el volumen de datos que se sirve a una misma dirección sin plan${limite ? ` (${limite.maximo.toLocaleString('es-BO')} filas${por})` : ''}. El uso normal del tablero no llega a este límite; vuelva a intentar ${espera}. ${cierre}`;
  }
}
