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
  /** Qué tope se agotó, si el cuerpo lo dijo (`pedidos`, `paginas`, `filas`). */
  motivo: string | null;
  /** De cuánto era el tope y de qué ventana, si el cuerpo lo dijo. */
  limite: { maximo: number; ventana: string } | null;
}

interface CuerpoDeLimite {
  error?: unknown;
  servicios?: unknown;
  reintentarEnSegundos?: unknown;
  motivo?: unknown;
  limite?: unknown;
}

const comoCuerpo = (cuerpo: unknown): CuerpoDeLimite =>
  cuerpo !== null && typeof cuerpo === 'object' ? (cuerpo as CuerpoDeLimite) : {};

const texto = (valor: unknown): string | null =>
  typeof valor === 'string' && valor.trim() ? valor.trim() : null;

/** `{ maximo, ventana }` tal como lo escribe `respuestaRodeo`; cualquier otra forma es «no lo dijo». */
function limiteDe(valor: unknown): { maximo: number; ventana: string } | null {
  if (valor === null || typeof valor !== 'object') return null;
  const { maximo, ventana } = valor as { maximo?: unknown; ventana?: unknown };
  return typeof maximo === 'number' && Number.isFinite(maximo) && maximo > 0 && typeof ventana === 'string'
    ? { maximo, ventana }
    : null;
}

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
      motivo: texto(datos.motivo),
      limite: limiteDe(datos.limite),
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
      motivo: texto(datos.motivo),
      limite: limiteDe(datos.limite),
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

/* ------------------------------------------------------------------ */
/* El mapa de lugares: el tope gratuito de lugares por hora            */
/* ------------------------------------------------------------------ */

export interface EntradaTopeMapa {
  /** El estado de la respuesta de `/api/lugares`: 429 (tope por hora) o 402 (la puerta de «todos»). */
  status: number;
  /** El `Retry-After` en segundos (número o texto); sin él se dice «más tarde». */
  retryAfter?: number | string | null;
  /** El tope de lugares de la ventana, si se conoce. */
  maximo?: number | null;
  /** La ventana del tope. */
  ventana?: string | null;
  /** Hay un mapa ya dibujado en pantalla y sigue a la vista. */
  mapaVisible?: boolean;
  /** Ese mapa es el de la selección anterior, no el de la que se acaba de pedir. */
  seleccionAnterior?: boolean;
}

/**
 * Cuándo vuelve a haber cupo, en palabras: minutos hacia arriba hasta el
 * `Retry-After` («en unos 2 minutos»), horas si pasa de una hora, y «más tarde»
 * cuando el servidor no dijo cuánto.
 */
export function cuandoHayCupo(retryAfter: number | string | null | undefined): string {
  const segundos = segundosDe(retryAfter);
  if (segundos === null) return 'más tarde';
  const minutos = Math.ceil(segundos / 60);
  if (minutos <= 1) return 'en un minuto';
  if (minutos <= 60) return `en unos ${minutos} minutos`;
  return `en unas ${Math.ceil(segundos / 3_600)} horas`;
}

/**
 * El texto que se le da a quien agota el tope gratuito de lugares del mapa
 * (429) o pide «todos» sin plan (402); `null` con cualquier otro estado.
 *
 * Lo usan dos lados con el mismo texto: la ruta, en el cuerpo del 429 (para
 * quien llama a la API), y el panel del mapa, que además dice si el mapa que ya
 * cargó sigue a la vista. No culpa a quien mira, dice cuándo vuelve el cupo y da
 * las salidas. Una salida honesta: con el cupo en cero ninguna consulta, ni la
 * más chica, pasa hasta que vuelve; acotar sirve para que el cupo rinda cuando
 * vuelve, por eso no se promete que acotar lo arregla ahora.
 */
export function mensajeTopeLugares(entrada: EntradaTopeMapa): string | null {
  const { status, mapaVisible = false, seleccionAnterior = false } = entrada;
  const mapa = mapaVisible
    ? ` El mapa que ya cargó sigue a la vista${seleccionAnterior ? ', aunque es el de la selección anterior' : ''}.`
    : '';
  if (status === 429) {
    const ventana = entrada.ventana === 'dia' ? 'día' : 'hora';
    const maximo =
      typeof entrada.maximo === 'number' && Number.isFinite(entrada.maximo) && entrada.maximo > 0
        ? ` (${entrada.maximo.toLocaleString('es-BO')} lugares por ${ventana})`
        : '';
    return (
      `Se alcanzó el tope gratuito de lugares por ${ventana} en el mapa${maximo}. ` +
      `Volverá a haber cupo ${cuandoHayCupo(entrada.retryAfter)}.` +
      mapa +
      ' Cuando vuelva, elegir menos ciudades o un solo rubro pide menos lugares y el cupo rinde más; también puede intentarlo de nuevo más tarde.' +
      ' Los planes de DatosBolivia.com no tienen este tope e incluyen las descargas completas.'
    );
  }
  if (status === 402) {
    return (
      'Dibujar todos los lugares de una selección grande es parte de los planes de DatosBolivia.com.' +
      mapa +
      ' Sin plan se dibuja una vista acotada: elegir menos ciudades o un solo rubro la hace más precisa.'
    );
  }
  return null;
}

/**
 * El aviso de un tope tal como lo muestra el mapa de lugares: el mismo aviso con
 * el texto de `mensajeTopeLugares` cuando el tope es el de lugares por hora
 * (429 con motivo `filas`) o la puerta de «todos» (402). Los demás topes (el de
 * pedidos al mapa) conservan lo que dijo el servidor.
 */
export function avisoDelMapa(
  aviso: AvisoDeLimite,
  contexto: { mapaVisible: boolean; seleccionAnterior: boolean },
): AvisoDeLimite {
  const status = aviso.tipo === 'planes' ? 402 : aviso.motivo === 'filas' ? 429 : null;
  if (status === null) return aviso;
  const mensaje = mensajeTopeLugares({
    status,
    retryAfter: aviso.esperaSegundos,
    maximo: aviso.limite?.maximo ?? null,
    ventana: aviso.limite?.ventana ?? null,
    ...contexto,
  });
  return mensaje === null ? aviso : { ...aviso, mensaje };
}
