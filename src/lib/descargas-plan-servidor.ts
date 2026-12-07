import 'server-only';
import { entitledPlan, recordUsage } from '@/lib/cuenta/servidor';
import { politicaDeDescarga, type PoliticaDeDescarga } from '@/lib/descargas-plan';

/**
 * El plan vigente de quien pidió un archivo, con el mismo patrón en todas las
 * rutas de descarga: la cookie de `/cuenta` confirmada con el núcleo
 * (`entitledPlan`). Sin cookie, con la sesión vencida o con el núcleo caído la
 * respuesta es la política gratuita: ante la duda se recorta, nunca se regala.
 *
 * La llave de `/api/v1` no cuenta aquí: las rutas del tablero solo reconocen
 * la sesión de `/cuenta`.
 */
export interface DescargaDelPedido {
  politica: PoliticaDeDescarga;
  /** La cuenta que pagó, o `null` si quien pide no tiene plan. */
  cuenta: string | null;
  /** Anota el consumo, sin esperar ni fallar; no hace nada sin plan. */
  anotar: (tipo?: 'DOWNLOAD' | 'MAP') => void;
}

/** Lo que devuelve `entitledPlan`: la cuenta y el plan vigentes, o `null`. */
export type AbonoDelPedido = Awaited<ReturnType<typeof entitledPlan>>;

/**
 * La misma política cuando la ruta ya preguntó por el plan (`/api/export` lo
 * pregunta para la puerta de `rodeo.ts`): no hay que llamar dos veces al núcleo.
 */
export function descargaDeAbono(abono: AbonoDelPedido): DescargaDelPedido {
  const cuenta = abono?.customer.accountId ?? null;
  return {
    politica: politicaDeDescarga(abono?.plan ?? null),
    cuenta,
    anotar: (tipo = 'DOWNLOAD') => {
      if (cuenta) recordUsage(cuenta, tipo);
    },
  };
}

export async function descargaDelPedido(request: Request): Promise<DescargaDelPedido> {
  return descargaDeAbono(await entitledPlan(request));
}
