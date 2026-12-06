import 'server-only';
import { entitledPlan } from '@/lib/cuenta/servidor';
import { admit, clientIp, remaining, reserve } from '@/lib/ip-limit';
import { SERVICES_PATH } from '@/lib/plans';
import {
  REINTENTO_FILAS_DIA_S,
  REINTENTO_FILAS_HORA_S,
  SIN_IP,
  SIN_IP_FACTOR,
  type PoliticaRodeo,
} from '@/lib/rodeo-constantes';
import { entrar, mensajeRodeo, type MotivoRodeo } from '@/lib/rodeo-politicas';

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
  | { ok: true; suscriptor: Suscriptor; saldar: (filasServidas: number) => void }
  | { ok: false; response: Response };

/** El 429 en JSON, en español, con la espera en el encabezado y en el cuerpo. */
export function respuestaRodeo(motivo: MotivoRodeo, retryAfter: number): Response {
  return Response.json(
    {
      error: mensajeRodeo(motivo),
      motivo,
      reintentarEnSegundos: retryAfter,
      servicios: SERVICES_PATH,
    },
    { status: 429, headers: { 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store' } },
  );
}

export async function puerta(
  request: Request,
  politica: PoliticaRodeo,
  opciones: OpcionesPuerta = {},
): Promise<Puerta> {
  const suscriptor =
    opciones.suscriptor !== undefined ? opciones.suscriptor : await entitledPlan(request);
  if (suscriptor) return { ok: true, suscriptor, saldar: () => undefined };

  const ip = clientIp(request);
  const entrada = entrar(
    politica,
    ip,
    { admit, remaining, reserve },
    {
      profunda: opciones.profunda ?? false,
      filasEsperadas: opciones.filasEsperadas ?? 0,
      factor: ip === SIN_IP ? SIN_IP_FACTOR : 1,
      reintentoFilasHoraS: REINTENTO_FILAS_HORA_S,
      reintentoFilasDiaS: REINTENTO_FILAS_DIA_S,
    },
  );
  if (!entrada.ok)
    return { ok: false, response: respuestaRodeo(entrada.motivo, entrada.retryAfter) };
  return { ok: true, suscriptor: null, saldar: entrada.saldar };
}
