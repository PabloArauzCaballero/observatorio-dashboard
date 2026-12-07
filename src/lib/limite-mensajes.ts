import { esperaLegible } from '@/lib/rodeo-politicas';

/**
 * Qué decirle a quien se topa con el tope por dirección o con la puerta de los
 * planes en una ruta del tablero.
 *
 * Un 429 no es una caída: la consulta funciona y el servidor está frenando a
 * esa dirección. Tratarlo como «no se pudo leer» y ofrecer «Reintentar» invita a
 * repetir el pedido que volverá a dar 429. Esta función es la única que convierte
 * (estado, cuerpo, `Retry-After`) en el aviso que muestran los paneles —prensa,
 * Banco Central, aduana, directorio, mapa de lugares, familias—, para que todos
 * digan lo mismo y ninguno ofrezca reintentar de inmediato.
 *
 * Pura (sin React ni servidor), para probarla con `node --test`.
 */

export const RUTA_DE_PLANES = '/servicios';

export interface AvisoDeLimite {
  /** `tope`: el freno por dirección (429). `planes`: la puerta de los planes (402). */
  tipo: 'tope' | 'planes';
  /** El texto para el lector, en español. */
  mensaje: string;
  /** Segundos que pide esperar el servidor, si los dijo. */
  esperaSegundos: number | null;
  /** A dónde ir para ver los planes. */
  planes: string;
}

interface CuerpoDeLimite {
  error?: unknown;
  servicios?: unknown;
  reintentarEnSegundos?: unknown;
}

const comoCuerpo = (cuerpo: unknown): CuerpoDeLimite =>
  cuerpo !== null && typeof cuerpo === 'object' ? (cuerpo as CuerpoDeLimite) : {};

const texto = (valor: unknown): string | null =>
  typeof valor === 'string' && valor.trim() ? valor.trim() : null;

/** Los segundos de un `Retry-After` en segundos; las fechas HTTP no se usan aquí. */
function segundosDe(valor: unknown): number | null {
  const segundos = typeof valor === 'number' ? valor : Number(valor);
  return Number.isFinite(segundos) && segundos > 0 ? Math.ceil(segundos) : null;
}

/**
 * El aviso para una respuesta con ese estado, cuerpo y `Retry-After`, o `null`
 * si no es un tope ni una puerta de planes (una caída: 5xx, 404, red) y el
 * panel debe seguir con su mensaje de siempre.
 */
export function avisoDeLimite(
  estado: number,
  cuerpo: unknown,
  retryAfter: string | null = null,
): AvisoDeLimite | null {
  const datos = comoCuerpo(cuerpo);
  const planes = texto(datos.servicios) ?? RUTA_DE_PLANES;
  if (estado === 429) {
    const espera = segundosDe(datos.reintentarEnSegundos) ?? segundosDe(retryAfter);
    const dicho = texto(datos.error);
    // Las rutas del rodeo ya dicen cuánto esperar en su mensaje (`reintentarEnSegundos`);
    // el mapa de lugares no, y entonces se añade.
    const yaDiceLaEspera = segundosDe(datos.reintentarEnSegundos) !== null;
    const base =
      dicho ??
      'Se alcanzó el límite gratuito de consultas por hora desde esta dirección. El uso normal del tablero no llega a este límite.';
    const cola =
      !yaDiceLaEspera && espera !== null ? ` Vuelva a intentar en ${esperaLegible(espera)}.` : '';
    return {
      tipo: 'tope',
      mensaje: `${base}${cola}`,
      esperaSegundos: espera,
      planes,
    };
  }
  if (estado === 402) {
    return {
      tipo: 'planes',
      mensaje:
        texto(datos.error) ??
        'Esta consulta es parte de los planes de DatosBolivia.com.',
      esperaSegundos: null,
      planes,
    };
  }
  return null;
}

/** El error que lleva un aviso por una cadena de promesas hasta el `catch` de un panel. */
export class LimiteError extends Error {
  aviso: AvisoDeLimite;

  constructor(aviso: AvisoDeLimite) {
    super(aviso.mensaje);
    this.aviso = aviso;
  }
}

/** El aviso de un error atrapado, o `null` si no fue un tope. */
export function avisoDeError(error: unknown): AvisoDeLimite | null {
  return error instanceof LimiteError ? error.aviso : null;
}

/**
 * Lee un `Response` que no fue `ok` y devuelve su aviso de tope (o `null`). Nunca
 * lanza: un cuerpo que no es JSON se trata como sin cuerpo.
 */
export async function leerAvisoDeLimite(respuesta: Response): Promise<AvisoDeLimite | null> {
  if (respuesta.status !== 429 && respuesta.status !== 402) return null;
  const cuerpo: unknown = await respuesta.json().catch(() => null);
  return avisoDeLimite(respuesta.status, cuerpo, respuesta.headers.get('retry-after'));
}

/**
 * Pide `url` y devuelve el JSON; si responde con un tope o la puerta de planes,
 * lanza un `LimiteError`, y con cualquier otro fallo, un `Error` común.
 */
export async function pedirJson<T>(url: string, init?: RequestInit): Promise<T> {
  const respuesta = await fetch(url, init);
  if (respuesta.ok) return (await respuesta.json()) as T;
  const aviso = await leerAvisoDeLimite(respuesta);
  if (aviso) throw new LimiteError(aviso);
  throw new Error(`${url}: HTTP ${respuesta.status}`);
}
