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
 */

/** Lo que `admit` de `ip-limit.ts` devuelve. */
export interface Admision {
  ok: boolean;
  retryAfter: number;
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
  /** Multiplica los topes (para la dirección común `sin-ip`). */
  factor?: number;
  /** Reintento sugerido, en segundos, cuando se agota un presupuesto de filas. */
  reintentoFilasHoraS?: number;
  reintentoFilasDiaS?: number;
}

export type Entrada =
  | { ok: true; saldar: (filasServidas: number) => void }
  | { ok: false; motivo: MotivoRodeo; retryAfter: number };

export const HORA_MS = 60 * 60 * 1000;
export const DIA_MS = 24 * HORA_MS;

/** Un tope multiplicado, siempre entero y de al menos uno. */
function escalado(maximo: number, factor: number): number {
  return Math.max(1, Math.floor(maximo * factor));
}

/**
 * Admite o rechaza un pedido de `ip` bajo `politica`.
 *
 * Un pedido rechazado por un tope no gasta los de después de él, pero sí los
 * anteriores ya anotados (un pedido que pasó la hora y cayó en la página pesa
 * una vez en el contador de pedidos). Es el costo de no deshacer escrituras y no
 * cambia lo que importa: quien insiste ve su espera, no la alarga.
 */
export function entrar(
  politica: PoliticaLeida,
  ip: string,
  cupos: Cupos,
  opciones: OpcionesEntrada = {},
): Entrada {
  const factor = opciones.factor ?? 1;
  const { id } = politica;

  const ventanas: Array<[sufijo: string, maximo: number | undefined, ms: number]> = [
    ['h', politica.pedidosPorHora, HORA_MS],
    ['d', politica.pedidosPorDia, DIA_MS],
  ];
  for (const [sufijo, maximo, ms] of ventanas) {
    if (maximo === undefined) continue;
    const admision = cupos.admit(`${id}:pedidos-${sufijo}`, ip, escalado(maximo, factor), ms);
    if (!admision.ok) return { ok: false, motivo: 'pedidos', retryAfter: admision.retryAfter };
  }

  if (opciones.profunda) {
    const paginas: Array<[sufijo: string, maximo: number | undefined, ms: number]> = [
      ['h', politica.paginasProfundasPorHora, HORA_MS],
      ['d', politica.paginasProfundasPorDia, DIA_MS],
    ];
    for (const [sufijo, maximo, ms] of paginas) {
      if (maximo === undefined) continue;
      const admision = cupos.admit(`${id}:paginas-${sufijo}`, ip, escalado(maximo, factor), ms);
      if (!admision.ok) return { ok: false, motivo: 'paginas', retryAfter: admision.retryAfter };
    }
  }

  const esperadas = Math.max(0, Math.floor(opciones.filasEsperadas ?? 0));
  const presupuestos: Array<{ nombre: string; maximo: number; ms: number; reintento: number }> = [];
  if (politica.filasPorHora !== undefined) {
    presupuestos.push({
      nombre: `${id}:filas-h`,
      maximo: escalado(politica.filasPorHora, factor),
      ms: HORA_MS,
      reintento: opciones.reintentoFilasHoraS ?? 900,
    });
  }
  if (politica.filasPorDia !== undefined) {
    presupuestos.push({
      nombre: `${id}:filas-d`,
      maximo: escalado(politica.filasPorDia, factor),
      ms: DIA_MS,
      reintento: opciones.reintentoFilasDiaS ?? 3_600,
    });
  }
  // Se consultan todos antes de reservar en alguno: un rechazo no deja reservas colgadas.
  for (const presupuesto of presupuestos) {
    const queda = cupos.remaining(presupuesto.nombre, ip, presupuesto.maximo, presupuesto.ms);
    if (queda <= 0 || queda < esperadas) {
      return { ok: false, motivo: 'filas', retryAfter: presupuesto.reintento };
    }
  }
  const reservas = presupuestos.map((presupuesto) =>
    cupos.reserve(presupuesto.nombre, ip, esperadas, presupuesto.ms),
  );
  return {
    ok: true,
    saldar: (filasServidas) => {
      for (const reserva of reservas) reserva.saldar(filasServidas);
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

/** El texto del 429 según lo que se agotó; siempre en español. */
export function mensajeRodeo(motivo: MotivoRodeo): string {
  const cierre =
    'Con un plan de DatosBolivia.com, y con la API con llave (/api/v1), estos datos no tienen este tope.';
  switch (motivo) {
    case 'pedidos':
      return `Demasiadas consultas a estos datos desde esta dirección. El uso normal del tablero no llega a este límite; vuelva a intentar en unos minutos. ${cierre}`;
    case 'paginas':
      return `Demasiadas páginas seguidas del mismo listado desde esta dirección. Ojear un listado no llega a este límite; recorrerlo entero sí. ${cierre}`;
    case 'filas':
      return `Se alcanzó el volumen de datos que se sirve a una misma dirección sin plan. El uso normal del tablero no llega a este límite; vuelva a intentar más tarde. ${cierre}`;
  }
}
