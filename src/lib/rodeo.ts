import 'server-only';
import { entitledPlan } from '@/lib/cuenta/servidor';
import { HOUR_MS, admit, clientIp, remaining, reserve, waitFor } from '@/lib/ip-limit';
import { FREE_MAP_PLACES_PER_HOUR, FREE_ROW_CAP, SERVICES_PATH } from '@/lib/plans';
import {
  REINTENTO_FILAS_DIA_S,
  REINTENTO_FILAS_HORA_S,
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
  /** Si la ruta ya consultó el plan, se pasa aquí para no repetirlo. */
  suscriptor?: Suscriptor;
}

export type Puerta =
  | {
      ok: true;
      suscriptor: Suscriptor;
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
): Response {
  const mensaje = mensajeRodeo(motivo, retryAfter, limite);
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
    return { ok: true, suscriptor, saldar: () => undefined, anular: () => undefined };
  }

  const ip = clientIp(request);
  const entrada = entrar(
    politica,
    ip,
    { admit, remaining, reserve, waitFor },
    {
      profunda: opciones.profunda ?? false,
      filasEsperadas: opciones.filasEsperadas ?? 0,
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
  return { ok: true, suscriptor: null, saldar: entrada.saldar, anular: entrada.anular };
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
):
  | { ok: true; saldar: (filasServidas: number) => void }
  | { ok: false; response: Response } {
  const ip = clientIp(request);
  if (remaining('lugares-filas', ip, FREE_MAP_PLACES_PER_HOUR, HOUR_MS) < FREE_ROW_CAP) {
    gate.anular();
    return {
      ok: false,
      response: respuestaRodeo(
        'filas',
        waitFor('lugares-filas', ip, FREE_MAP_PLACES_PER_HOUR, HOUR_MS, FREE_ROW_CAP),
        { maximo: FREE_MAP_PLACES_PER_HOUR, ventana: 'hora' },
        request,
      ),
    };
  }
  return { ok: true, saldar: reserve('lugares-filas', ip, FREE_ROW_CAP, HOUR_MS).saldar };
}
