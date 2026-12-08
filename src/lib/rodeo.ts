import 'server-only';
import { entitledPlan } from '@/lib/cuenta/servidor';
import { HOUR_MS, admit, clientIp, remaining, reserve, waitFor } from '@/lib/ip-limit';
import { FREE_MAP_PLACES_PER_HOUR, FREE_ROW_CAP, SERVICES_PATH } from '@/lib/plans';
import {
  REINTENTO_FILAS_DIA_S,
  REINTENTO_FILAS_HORA_S,
  RODEO,
  SIN_IP,
  SIN_IP_FACTOR,
  type PoliticaRodeo,
} from '@/lib/rodeo-constantes';
import {
  entrar,
  mensajeRodeo,
  type LimiteAgotado,
  type MotivoRodeo,
} from '@/lib/rodeo-politicas';

/**
 * La puerta de las rutas internas que sirven datos de la API de pago.
 *
 * Una sola función para todas: quien tiene un plan vigente (la cookie de
 * /cuenta, confirmada con el núcleo) pasa sin contar; los demás se admiten por
 * dirección según la política de la ruta (`rodeo-constantes.ts`) o reciben un
 * 429 en JSON con `Retry-After`. Las cifras y su razonamiento no están aquí.
 *
 * Quien no tiene cookie no cuesta ni una llamada al núcleo: la cookie se
 * verifica en el proceso y solo una sesión firmada pregunta (con memoria de un
 * minuto, en `entitledPlan`).
 */

export type Suscriptor = Awaited<ReturnType<typeof entitledPlan>>;

export interface OpcionesPuerta {
  profunda?: boolean;
  filasEsperadas?: number;
  /** Con el presupuesto corto reservar lo que queda en vez de rechazar (ver `entrar`). */
  reservaParcial?: boolean;
  /** Si la ruta ya consultó el plan, se pasa aquí para no repetirlo. */
  suscriptor?: Suscriptor;
}

export type Puerta =
  | {
      ok: true;
      suscriptor: Suscriptor;
      /** Filas reservadas antes de leer (cota de lo que se puede servir); 0 con un plan vigente. */
      reservadas: number;
      saldar: (filasServidas: number) => void;
      /** Deshace lo anotado, para el pedido que la ruta rechaza después de la puerta. */
      anular: () => void;
    }
  | { ok: false; response: Response };

/** El pedido es una navegación del navegador (un enlace de descarga), no un `fetch`. */
function esNavegacion(request: Request): boolean {
  if (request.headers.get('sec-fetch-dest') === 'document') return true;
  return (request.headers.get('accept') ?? '').includes('text/html');
}

/**
 * El 429, en español, con la espera en el encabezado y en el cuerpo.
 *
 * En JSON para quien llama con `fetch`; en texto plano para quien abrió la
 * dirección como enlace (la descarga de un panel): un navegador que recibe JSON
 * donde esperaba un archivo muestra un objeto, no una explicación.
 */
export function respuestaRodeo(
  motivo: MotivoRodeo,
  retryAfter: number,
  limite?: LimiteAgotado,
  request?: Request,
  /** El texto propio de una ruta cuando el genérico del motivo se queda corto (el mapa de lugares). */
  mensajePropio?: string,
): Response {
  const mensaje = mensajePropio ?? mensajeRodeo(motivo, retryAfter, limite);
  const cabeceras = { 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store' };
  if (request && esNavegacion(request)) {
    return new Response([mensaje, '', `Planes: ${SERVICES_PATH}`, ''].join('\n'), {
      status: 429,
      headers: { ...cabeceras, 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }
  return Response.json(
    {
      error: mensaje,
      motivo,
      reintentarEnSegundos: retryAfter,
      ...(limite ? { limite } : {}),
      servicios: SERVICES_PATH,
    },
    { status: 429, headers: cabeceras },
  );
}

export async function puerta(
  request: Request,
  politica: PoliticaRodeo,
  opciones: OpcionesPuerta = {},
): Promise<Puerta> {
  const suscriptor =
    opciones.suscriptor !== undefined ? opciones.suscriptor : await entitledPlan(request);
  if (suscriptor) {
    return { ok: true, suscriptor, reservadas: 0, saldar: () => undefined, anular: () => undefined };
  }

  const ip = clientIp(request);
  const entrada = entrar(
    politica,
    ip,
    { admit, remaining, reserve, waitFor },
    {
      profunda: opciones.profunda ?? false,
      filasEsperadas: opciones.filasEsperadas ?? 0,
      reservaParcial: opciones.reservaParcial ?? false,
      factor: ip === SIN_IP ? SIN_IP_FACTOR : 1,
      reintentoFilasHoraS: REINTENTO_FILAS_HORA_S,
      reintentoFilasDiaS: REINTENTO_FILAS_DIA_S,
    },
  );
  if (!entrada.ok) {
    return {
      ok: false,
      response: respuestaRodeo(entrada.motivo, entrada.retryAfter, entrada.limite, request),
    };
  }
  return {
    ok: true,
    suscriptor: null,
    reservadas: entrada.reservadas,
    saldar: entrada.saldar,
    anular: entrada.anular,
  };
}

/**
 * El presupuesto de lugares por hora que comparten el mapa y la descarga de
 * `/api/export?dataset=lugares`: son dos puertas a los mismos lugares, y usar
 * una no debe regalar otro tanto por la otra. Reserva `FREE_ROW_CAP` filas del
 * contador `lugares-filas` (el del mapa); si no alcanzan, anula lo que la puerta
 * de la ruta ya anotó (un rechazo no cuenta) y responde el 429 con la espera
 * real. `saldar(servidas)` deja anotado solo lo servido.
 */
export function reservarPresupuestoDelMapa(
  request: Request,
  gate: { anular: () => void },
  maximo: number = FREE_ROW_CAP,
):
  | { ok: true; reservadas: number; saldar: (filasServidas: number) => void }
  | { ok: false; response: Response } {
  const ip = clientIp(request);
  const queda = remaining('lugares-filas', ip, FREE_MAP_PLACES_PER_HOUR, HOUR_MS);
  if (queda <= 0) {
    gate.anular();
    return {
      ok: false,
      response: respuestaRodeo(
        'filas',
        // Basta con que quede UNA fila: con menos de `FREE_ROW_CAP` la ruta sirve lo que hay.
        waitFor('lugares-filas', ip, FREE_MAP_PLACES_PER_HOUR, HOUR_MS, 1),
        { maximo: FREE_MAP_PLACES_PER_HOUR, ventana: 'hora' },
        request,
      ),
    };
  }
  // Con menos presupuesto que el máximo no se rechaza: se reserva lo que queda.
  const reservadas = Math.min(maximo, Math.floor(queda));
  return {
    ok: true,
    reservadas,
    saldar: reserve('lugares-filas', ip, reservadas, HOUR_MS).saldar,
  };
}

export type PuertaExport =
  | {
      ok: true;
      /** Filas que puede llevar el archivo de quien no tiene plan; `null` con un plan vigente. */
      tope: number | null;
      /** El tope quedó por debajo de `FREE_ROW_CAP` porque al presupuesto de la hora le queda poco. */
      reducido: boolean;
      /** Anota lo servido, recortado a lo reservado. */
      saldar: (filasServidas: number) => void;
    }
  | { ok: false; response: Response };

/**
 * La puerta de `/api/export`: la de la ruta y, para los lugares, la del mapa.
 *
 * Quien no tiene plan reserva ANTES de leer una cota superior de filas para
 * cualquier conjunto —`FREE_ROW_CAP`, o lo que le quede del presupuesto si es
 * menos—, y el archivo no puede llevar más que esa cota; al terminar se anota lo
 * servido, nunca más que lo reservado. Ningún conjunto reserva cero: una
 * descarga repetida de uno chico también gasta presupuesto. Con el presupuesto
 * corto no hay 429 mientras quede algo: el archivo sale más chico y lo dice
 * (`reducido`); solo cuando no queda nada se responde 429 con la espera real.
 */
export async function puertaDeExport(
  request: Request,
  suscriptor: Suscriptor,
  dataset: string,
): Promise<PuertaExport> {
  const gate = await puerta(request, RODEO.export, {
    suscriptor,
    filasEsperadas: FREE_ROW_CAP,
    reservaParcial: true,
  });
  if (!gate.ok) return gate;
  if (gate.suscriptor) {
    return { ok: true, tope: null, reducido: false, saldar: gate.saldar };
  }
  let tope = Math.min(FREE_ROW_CAP, gate.reservadas);
  let mapa: { saldar: (filasServidas: number) => void } | null = null;
  if (dataset === 'lugares') {
    const reservaMapa = reservarPresupuestoDelMapa(request, gate, tope);
    if (!reservaMapa.ok) return reservaMapa;
    mapa = reservaMapa;
    tope = Math.min(tope, reservaMapa.reservadas);
  }
  const cota = tope;
  return {
    ok: true,
    tope: cota,
    reducido: cota < FREE_ROW_CAP,
    saldar: (filasServidas) => {
      const anotadas = Math.min(Math.max(0, filasServidas), cota);
      gate.saldar(anotadas);
      mapa?.saldar(anotadas);
    },
  };
}

export type PuertaDeDescarga =
  | {
      ok: true;
      /** El plan vigente; `null` es quien no tiene ninguno. */
      suscriptor: Suscriptor;
      /** Filas que puede llevar el archivo de quien no tiene plan; `null` con un plan vigente. */
      tope: number | null;
      /** El tope quedó por debajo de `FREE_ROW_CAP` porque al presupuesto de la hora le queda poco. */
      reducido: boolean;
      /** Anota lo servido, recortado a lo reservado; sin efecto con un plan vigente. */
      saldar: (filasServidas: number) => void;
    }
  | { ok: false; response: Response };

/**
 * La puerta de una descarga de tabla (las cinco rutas de `RODEO.tejidoExcel` a
 * `RODEO.transportePrecios`): la de `puertaDeExport` sin lo del mapa.
 *
 * Quien no tiene plan reserva ANTES de leer una cota de `FREE_ROW_CAP` filas (o
 * lo que le quede del presupuesto de la hora) y el archivo no puede llevar más;
 * al terminar se anota lo servido. Quien tiene un plan vigente pasa sin contar
 * y su tope lo dicta la política de descargas, no esta puerta. Sin nada que
 * servir, 429 con la espera real.
 */
export async function puertaDeDescarga(
  request: Request,
  politica: PoliticaRodeo,
): Promise<PuertaDeDescarga> {
  const gate = await puerta(request, politica, {
    filasEsperadas: FREE_ROW_CAP,
    reservaParcial: true,
  });
  if (!gate.ok) return gate;
  if (gate.suscriptor) {
    return { ok: true, suscriptor: gate.suscriptor, tope: null, reducido: false, saldar: gate.saldar };
  }
  const cota = Math.min(FREE_ROW_CAP, gate.reservadas);
  return {
    ok: true,
    suscriptor: null,
    tope: cota,
    reducido: cota < FREE_ROW_CAP,
    saldar: (filasServidas) => gate.saldar(Math.min(Math.max(0, filasServidas), cota)),
  };
}
