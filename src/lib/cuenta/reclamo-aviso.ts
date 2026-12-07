import 'server-only';
import { diaDeLaPaz } from '../cobro-puro';
import {
  AVISOS_POR_ORIGEN_POR_DIA,
  AVISOS_TOTALES_POR_DIA,
  avisoReclamoOperador,
  decidirAviso,
  resumenReclamosOperador,
} from './reclamo-puro';
import type { ReclamoNuevo } from './reclamo-servicio';

/**
 * El correo al operador por cada «Ya pagué» nuevo, sin que pueda inundar su
 * bandeja. Hasta el tope diario (por origen y en total) cada reclamo manda su
 * aviso; pasado el tope, los demás se juntan y sale UN solo resumen con lo que
 * llegó desde el último aviso (`newSince`) y lo que espera en total
 * (`counts.OPEN`), que el núcleo cuenta.
 *
 * Dos límites que hay que conocer. Los contadores viven en la memoria de este
 * proceso (un reinicio los pone en cero: a lo sumo se repite un día de topes).
 * Y el resumen lo manda un temporizador del proceso: si el proceso se reinicia
 * antes de que dispare, ese resumen no sale; el reclamo sigue en la cola del
 * portal, que es la fuente de verdad, y el siguiente reclamo vuelve a avisar.
 */

/** Cuánto se espera para juntar los avisos que pasaron del tope antes de mandar el resumen. */
export const RESUMEN_DEMORA_MS = 15 * 60_000;

export interface AvisadorDeps {
  ahora(): number;
  /** `SERVICIOS_CORREO_OPERADOR`, o `null`: sin buzón no sale ningún correo (la cola del portal sigue). */
  buzon(): string | null;
  enviar(correo: { to: string; subject: string; text: string; html: string }): Promise<{ sent: boolean }>;
  /** El nombre del plan sale de la lista fija del sitio. */
  planNombre(codigo: string): string;
  /** Enlace al portal (`/admin/clientes?reclamo=…`), o `null` si el entorno no da un origen seguro. */
  enlace(claimId: string): string | null;
  /** Enlace a la cola entera (`/admin/clientes`), para el resumen. */
  enlaceCola(): string | null;
  /** Nombre y correo del pedido (sin cuenta), para el aviso; `null` si no se pudo leer. */
  datosDelPedido(serviceInquiryId: string): Promise<{ nombre: string; correo: string; organizacion: string | null } | null>;
  /** `newSince` y `counts.OPEN` del núcleo desde un instante, o `null` si no se pudo preguntar. */
  conteo(desdeIso: string): Promise<{ nuevos: number; abiertos: number } | null>;
  programar(accion: () => void, ms: number): void;
  topes?: { porOrigen?: number; totales?: number; demoraMs?: number };
}

interface Estado {
  dia: string;
  porOrigen: Map<string, number>;
  totales: number;
  /** Reclamos que pasaron del tope desde el último correo (aviso o resumen). */
  sinAvisar: number;
  /** Cuándo salió el último correo, para preguntar por lo nuevo desde ahí. */
  ultimoMs: number | null;
  pendiente: boolean;
}

export type ResultadoDelAviso = 'individual' | 'resumen-pendiente' | 'sin-buzon' | 'fallo';

export function crearAvisador(deps: AvisadorDeps) {
  const estado: Estado = { dia: '', porOrigen: new Map(), totales: 0, sinAvisar: 0, ultimoMs: null, pendiente: false };

  const alDia = (ms: number): void => {
    const hoy = diaDeLaPaz(ms);
    if (estado.dia !== hoy) {
      estado.dia = hoy;
      estado.porOrigen = new Map();
      estado.totales = 0;
    }
  };

  async function enviarResumen(): Promise<boolean> {
    estado.pendiente = false;
    const buzon = deps.buzon();
    if (!buzon || estado.sinAvisar === 0) return false;
    const ahora = deps.ahora();
    const desde = new Date(estado.ultimoMs ?? ahora - 24 * 3_600_000).toISOString();
    const contado = await deps.conteo(desde).catch(() => null);
    const correo = resumenReclamosOperador({
      nuevos: contado?.nuevos ?? estado.sinAvisar,
      abiertos: contado?.abiertos ?? null,
      enlace: deps.enlaceCola(),
    });
    const { sent } = await deps.enviar({ to: buzon, ...correo });
    if (sent) {
      estado.sinAvisar = 0;
      estado.ultimoMs = deps.ahora();
    }
    return sent;
  }

  async function avisar(nuevo: ReclamoNuevo): Promise<ResultadoDelAviso> {
    const buzon = deps.buzon();
    if (!buzon) return 'sin-buzon';
    const ahora = deps.ahora();
    alDia(ahora);
    const decision = decidirAviso(
      { delOrigen: estado.porOrigen.get(nuevo.origen) ?? 0, totales: estado.totales },
      {
        porOrigen: deps.topes?.porOrigen ?? AVISOS_POR_ORIGEN_POR_DIA,
        totales: deps.topes?.totales ?? AVISOS_TOTALES_POR_DIA,
      },
    );
    if (decision === 'resumen') {
      estado.sinAvisar += 1;
      if (!estado.pendiente) {
        estado.pendiente = true;
        deps.programar(() => void enviarResumen().catch(() => undefined), deps.topes?.demoraMs ?? RESUMEN_DEMORA_MS);
      }
      return 'resumen-pendiente';
    }

    estado.porOrigen.set(nuevo.origen, (estado.porOrigen.get(nuevo.origen) ?? 0) + 1);
    estado.totales += 1;
    const cliente = nuevo.cliente
      ? { nombre: nuevo.cliente.fullName, correo: nuevo.cliente.email, organizacion: nuevo.cliente.organization }
      : nuevo.serviceInquiryId
        ? await deps.datosDelPedido(nuevo.serviceInquiryId).catch(() => null)
        : null;
    const correo = avisoReclamoOperador({
      codigo: nuevo.claim.orderCode,
      planNombre: deps.planNombre(nuevo.claim.planCode),
      periodo: nuevo.claim.billingPeriod,
      listaBob: nuevo.claim.listPriceBob,
      operacion: nuevo.operacion,
      paidAt: nuevo.claim.paidAt,
      claimedAt: nuevo.claim.claimedAt,
      cliente,
      conCuenta: nuevo.accountId !== null,
      enlace: deps.enlace(nuevo.claim.claimId),
      abiertos: null,
    });
    const { sent } = await deps.enviar({ to: buzon, ...correo });
    estado.ultimoMs = deps.ahora();
    return sent ? 'individual' : 'fallo';
  }

  return { avisar, enviarResumen, estado: (): Readonly<Estado> => estado };
}
