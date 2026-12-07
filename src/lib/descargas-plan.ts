/**
 * La política de descargas por plan: UNA sola, para el servidor y el navegador.
 *
 * Antes cada ruta decidía por su cuenta: `/api/export` y `/api/lugares` miraban
 * el plan vigente y las demás cortaban a quinientas filas para todos, con plan
 * o sin él. El menú «Descargar» de cada panel cortaba a quinientas en el
 * navegador sin saber quién era el lector. Aquí se decide una vez cuántas filas
 * se lleva cada plan, y todos los sitios que entregan un archivo preguntan aquí.
 *
 * No inventa cifras. Todo sale de `plans.ts` (`filasPorArchivo`,
 * `lugaresPorDescarga`) y de los topes del mapa que ya declara ese archivo
 * (`FREE_MAP_PER_HOUR`, `FREE_MAP_PLACES_PER_HOUR`). Lo que `plans.ts` no
 * declara no aparece: no hay cuota mensual de descargas por plan (la cuenta de
 * uso `DOWNLOAD` se anota, pero ningún plan la limita), y `cuota.descargasPorMes`
 * es `null` por eso, no por olvido.
 *
 * Puro —ni servidor ni navegador— para probarlo con `node --test`.
 */
import {
  FREE_MAP_PER_HOUR,
  FREE_MAP_PLACES_PER_HOUR,
  FREE_ROW_CAP,
  PLANS,
  SERVICES_PATH,
  cutOrder,
  freeCut,
  miles,
  type FreeCut,
  type Plan,
  type PlanCode,
} from './plans';

/** Lo que se cuenta al cortar: filas de una tabla o lugares del mapa. */
export type TipoDeTope = 'filas' | 'lugares';

/** Los formatos en que el menú «Descargar» ofrece algo. */
export type FormatoDeDescarga = 'csv' | 'xlsx' | 'json' | 'png' | 'svg';

export interface PoliticaDeDescarga {
  plan: PlanCode;
  nombre: string;
  /** Si hay un plan vigente detrás; `false` es quien no tiene ninguno. */
  conPlan: boolean;
  /** Filas por archivo; `null` es sin tope. */
  filasPorArchivo: number | null;
  /** Lugares por descarga del mapa; `null` es completo. */
  lugaresPorDescarga: number | null;
  /**
   * Cuotas declaradas en `plans.ts`. `null` es «ningún plan lo declara», que
   * no es lo mismo que «sin límite técnico»: cada ruta tiene su techo propio
   * (prensa 60.000, factores 20.000 puntos, noticias 10.000).
   */
  cuota: {
    /** No existe una cuota mensual de descargas en ningún plan. */
    descargasPorMes: null;
    /** Pedidos al mapa por hora y por dirección; solo quien no tiene plan. */
    mapaPedidosPorHora: number | null;
    /** Lugares servidos por hora y por dirección; solo quien no tiene plan. */
    mapaLugaresPorHora: number | null;
  };
}

const GRATIS = PLANS.find((plan) => plan.code === 'gratis');

/** El código de plan que de verdad existe; cualquier otra cosa es «gratis». */
function planConocido(valor: unknown): Plan {
  const codigo = typeof valor === 'string' ? valor : (valor as { code?: unknown } | null | undefined)?.code;
  const plan = PLANS.find((candidato) => candidato.code === codigo);
  const base = plan ?? GRATIS;
  if (!base) throw new Error('plans.ts no declara el plan gratis');
  return base;
}

/**
 * La política de un plan. Sin plan, `null`, `undefined` o un código que no
 * existe: el plan gratis, que es lo seguro cuando no se sabe quién pide.
 */
export function politicaDeDescarga(plan?: PlanCode | Pick<Plan, 'code'> | null): PoliticaDeDescarga {
  const base = planConocido(plan);
  const conPlan = base.code !== 'gratis';
  return {
    plan: base.code,
    nombre: base.nombre,
    conPlan,
    filasPorArchivo: base.filasPorArchivo,
    lugaresPorDescarga: base.lugaresPorDescarga,
    cuota: {
      descargasPorMes: null,
      mapaPedidosPorHora: conPlan ? null : FREE_MAP_PER_HOUR,
      mapaLugaresPorHora: conPlan ? null : FREE_MAP_PLACES_PER_HOUR,
    },
  };
}

/**
 * La política de quien no tiene plan cuando la puerta de `rodeo.ts` le dejó MENOS
 * de quinientas filas (el presupuesto de su hora está corto): ese es su tope, para
 * filas y lugares. Con un plan vigente, o sin tope de puerta, la política no cambia.
 */
export function conTopeDePuerta(politica: PoliticaDeDescarga, tope: number | null): PoliticaDeDescarga {
  if (politica.conPlan || tope === null) return politica;
  return { ...politica, filasPorArchivo: tope, lugaresPorDescarga: tope };
}

/** El tope numérico de una política; `Infinity` cuando el plan no lo tiene. */
export function topeDe(politica: PoliticaDeDescarga, tipo: TipoDeTope = 'filas'): number {
  const tope = tipo === 'lugares' ? politica.lugaresPorDescarga : politica.filasPorArchivo;
  return tope === null ? Number.POSITIVE_INFINITY : tope;
}

/**
 * La frase que acompaña a un archivo recortado, dicha según quién lo bajó:
 * quien no tiene plan se entera de que existe, quien lo tiene se entera de que
 * el tope es el de su plan y no un fallo.
 */
export function notaDeRecorte(politica: PoliticaDeDescarga, total: number, tipo: TipoDeTope = 'filas'): string {
  const tope = topeDe(politica, tipo);
  const unidad = tipo === 'lugares' ? 'lugares' : 'filas';
  if (!politica.conPlan) {
    return `Archivo recortado: ${miles(tope)} de ${miles(total)} ${unidad}. La descarga completa es parte de los planes de DatosBolivia.com: datosbolivia.com${SERVICES_PATH}`;
  }
  return `Archivo recortado por el plan ${politica.nombre}: ${miles(tope)} de ${miles(total)} ${unidad}. Un plan superior lo incluye completo: datosbolivia.com${SERVICES_PATH}`;
}

export interface CorteDePlan<T> extends FreeCut<T> {
  tope: number;
  /** Lo que el archivo debe decir de sí mismo; `null` si no se recortó nada. */
  nota: string | null;
}

/**
 * Corta `filas` según la política. El orden por defecto es el de `cutOrder`:
 * una serie con fecha ascendente se corta por la cola (lo más reciente), todo
 * lo demás por la cabeza. Con `orden` explícito se manda sobre eso.
 */
export function cortarPorPlan<T>(
  filas: readonly T[],
  politica: PoliticaDeDescarga,
  opciones: { tipo?: TipoDeTope; orden?: 'cabeza' | 'cola' | 'auto' } = {},
): CorteDePlan<T> {
  const tipo = opciones.tipo ?? 'filas';
  const tope = topeDe(politica, tipo);
  const pedido = opciones.orden ?? 'auto';
  const orden =
    pedido === 'auto'
      ? cutOrder(filas.map((fila) => (Array.isArray(fila) ? fila : Object.values(fila as object))))
      : pedido;
  const corte = freeCut(filas, orden, tope);
  return { ...corte, tope, nota: corte.recortado ? notaDeRecorte(politica, corte.total, tipo) : null };
}

/**
 * Hasta cuántas filas un JSON de la página se sirve SIN puerta ni plan. Es el
 * tope gratis: más allá de eso el JSON ya no es «la fuente de la página» sino
 * un archivo completo, y se trata como el CSV (puerta por dirección y corte
 * por plan). Con los datos de hoy ningún conjunto de transporte llega ahí
 * (estudio ~200 filas, carburantes 445, pasajes 155, vehículos 36).
 */
export const FILAS_JSON_SIN_PUERTA = FREE_ROW_CAP;

type Registro = Record<string, unknown>;
const esRegistro = (valor: unknown): valor is Registro => typeof valor === 'object' && valor !== null && !Array.isArray(valor);
/**
 * Una «tabla» es un arreglo con al menos un objeto o un arreglo adentro: sus
 * elementos son filas, también los que no lo son (un `null` suelto en medio de
 * 2.000 objetos no la convierte en «no tabla» con cero filas). Un arreglo solo de
 * textos, números o booleanos (una lista de años, de etiquetas) no es una tabla.
 */
const esTabla = (valor: unknown): valor is unknown[] =>
  Array.isArray(valor) && valor.some((elemento) => esRegistro(elemento) || Array.isArray(elemento));

/**
 * Recorre un JSON y deja pasar a lo más `tope` filas en total. Una «tabla» es
 * un arreglo de objetos, de arreglos o mezclado (ver `esTabla`), en cualquier
 * nivel, también dentro de las filas de otra tabla; las filas se cuentan en el
 * orden del documento y las que no caben se descartan (cabeza, como el CSV): las
 * subtablas de una fila descartada cuentan en el total aunque no se sirvan. Lo
 * que no es tabla (textos, números, arreglos de textos) pasa intacto.
 */
function recorrerFilas(valor: unknown, restante: { n: number }, contadas: { n: number }): unknown {
  if (esTabla(valor)) {
    contadas.n += valor.length;
    const entran = Math.max(0, Math.min(valor.length, restante.n));
    restante.n -= entran;
    const servidas = valor.slice(0, entran).map((fila) => recorrerFilas(fila, restante, contadas));
    for (const fila of valor.slice(entran)) recorrerFilas(fila, { n: 0 }, contadas);
    return servidas;
  }
  if (Array.isArray(valor)) return valor.map((elemento) => recorrerFilas(elemento, restante, contadas));
  if (esRegistro(valor)) {
    return Object.fromEntries(Object.entries(valor).map(([clave, hijo]) => [clave, recorrerFilas(hijo, restante, contadas)]));
  }
  return valor;
}

/** Las filas que lleva un JSON (todas sus tablas sumadas). */
export function contarFilasJson(documento: unknown): number {
  const contadas = { n: 0 };
  recorrerFilas(documento, { n: Number.POSITIVE_INFINITY }, contadas);
  return contadas.n;
}

export interface CorteDeJson {
  documento: unknown;
  total: number;
  servidas: number;
  recortado: boolean;
  /** Lo que el documento debe decir de sí mismo; `null` si no se recortó nada. */
  nota: string | null;
}

/**
 * El mismo criterio de plan que el CSV, aplicado a un JSON con varias tablas.
 * El documento recortado conserva su forma; la nota va aparte para que quien
 * llama la ponga donde corresponda (`aviso`).
 */
export function cortarJsonPorPlan(documento: unknown, politica: PoliticaDeDescarga): CorteDeJson {
  const tope = topeDe(politica);
  const contadas = { n: 0 };
  const restante = { n: tope };
  const cortado = recorrerFilas(documento, restante, contadas);
  const total = contadas.n;
  const recortado = total > tope;
  return {
    documento: recortado ? cortado : documento,
    total,
    servidas: recortado ? tope : total,
    recortado,
    nota: recortado ? notaDeRecorte(politica, total) : null,
  };
}

/**
 * «hasta 500 filas · con plan, más» sin plan; «hasta 5.000 lugares (tu plan
 * Analista)» o «completa, hasta el techo del conjunto (tu plan Profesional)»
 * con él. «Completa» es sin el recorte del plan, no sin límite: cada conjunto
 * conserva su techo técnico (prensa 60.000, hechos relevantes 5.000, factores
 * 20.000 puntos, noticias 10.000, mapa 60.000 en el archivo y 100.000 en la
 * vista del mapa), y por eso el texto no promete «sin tope».
 */
export function etiquetaDeTope(politica: PoliticaDeDescarga, tipo: TipoDeTope = 'filas'): string {
  const unidad = tipo === 'lugares' ? 'lugares' : 'filas';
  const tope = tipo === 'lugares' ? politica.lugaresPorDescarga : politica.filasPorArchivo;
  if (!politica.conPlan) return `hasta ${miles(tope ?? FREE_ROW_CAP)} ${unidad} · con plan, más`;
  if (tope === null) return `completa, hasta el techo del conjunto (tu plan ${politica.nombre})`;
  return `hasta ${miles(tope)} ${unidad} (tu plan ${politica.nombre})`;
}

/**
 * El texto junto a cada formato del menú. Las imágenes no se cuentan en filas:
 * son parte del plan gratis (`plans.ts › incluye`), y el texto lo dice para que
 * nadie crea que un PNG también se corta.
 */
export function textoDeFormato(politica: PoliticaDeDescarga, formato: FormatoDeDescarga): string {
  if (formato === 'png') return 'PNG · incluida en todos los planes';
  if (formato === 'svg') return 'SVG · incluida en todos los planes';
  return `${formato.toUpperCase()} · ${etiquetaDeTope(politica)}`;
}

/** Lo que el navegador sabe del plan: lo que devuelve `/api/cuenta/plan`. */
export interface PlanDelLector {
  plan: PlanCode;
}

/**
 * Lo que dice `/api/cuenta/plan`. Solo el código: la política se arma aquí, en
 * el cliente y en el servidor con las mismas cifras, y así la respuesta no
 * puede contradecir a `plans.ts`.
 */
export function planDeLaRespuesta(cuerpo: unknown): PlanCode {
  const codigo = (cuerpo as { plan?: unknown } | null | undefined)?.plan;
  return planConocido(codigo).code;
}

/**
 * El mensaje legible de una descarga que el servidor rechazó. Un 429 de una
 * ruta con tope por dirección, un 402/403 de plan, un 413/422 de tamaño: quien
 * hizo clic ve una frase, no un archivo `.json` con el error dentro.
 */
export function mensajeDeRechazo(estado: number, cuerpo: unknown, reintentoSegundos?: number | null): string {
  const texto =
    typeof cuerpo === 'string'
      ? cuerpo
      : typeof (cuerpo as { error?: unknown } | null)?.error === 'string'
        ? ((cuerpo as { error: string }).error)
        : '';
  const limpio = texto.replace(/\s+/gu, ' ').trim().slice(0, 240);
  if (estado === 429) {
    const espera =
      reintentoSegundos && reintentoSegundos > 0
        ? reintentoSegundos >= 3600
          ? ` Reintentar en ${Math.ceil(reintentoSegundos / 3600)} h.`
          : ` Reintentar en ${Math.max(1, Math.ceil(reintentoSegundos / 60))} min.`
        : ' Reintentar en unos minutos.';
    return `Se alcanzó el límite de descargas.${espera} Con un plan el tope es más alto.`;
  }
  if (estado === 413 || estado === 422) return limpio || 'La selección es demasiado grande: acotar el periodo o el filtro.';
  if (estado === 402 || estado === 403) return limpio || 'Esta descarga es parte de los planes de DatosBolivia.com.';
  if (estado === 404) return limpio || 'No hay datos para esta selección.';
  if (estado >= 500) return 'No se pudo preparar el archivo. Intentar de nuevo en unos minutos.';
  return limpio || 'No se pudo descargar el archivo.';
}

/**
 * Cuándo una ruta recorta lo que entrega. Una ruta que solo recorta el CSV
 * (`estudio`, `precios`, `factores`) sirve su JSON como VISTA PÚBLICA de la página,
 * sin puerta: no es una descarga, y el menú no debe ofrecerlo como si el plan lo
 * gobernara. `estudio` y `precios` lo hacen solo mientras el JSON no pase de
 * `FILAS_JSON_SIN_PUERTA` filas; pasado ese tamaño lo tratan como el CSV.
 */
export type CorteDeRuta =
  /** Recorta siempre (el libro Excel del directorio, el mapa). */
  | 'siempre'
  /** Recorta solo si el parámetro vale uno de esos formatos; `porDefecto` es el que se asume sin él. */
  | { parametro: string; formatos: readonly string[]; porDefecto?: string };

/**
 * El nombre del archivo tal como lo dijo el servidor, ya sin el escape de URL. Un `%` suelto
 * (un nombre que no estaba escapado) hace lanzar a `decodeURIComponent`: en ese caso se queda
 * el nombre tal cual, en vez de perder la descarga ya hecha.
 */
export function nombreLegible(nombre: string): string {
  try {
    return decodeURIComponent(nombre);
  } catch {
    return nombre;
  }
}

/**
 * Las rutas del servidor que entregan un archivo de filas y, por eso, obedecen
 * esta política. Es la lista que el guardián de `tests/unit/descargas-plan`
 * contrasta con `src/app/api`: una ruta nueva que genere CSV, Excel o un
 * archivo y no esté aquí rompe la prueba hasta que se decida qué plan le toca.
 *
 * `lugares` es el tope que usa cuando el pedido es del mapa de lugares.
 */
export const RUTAS_DE_DESCARGA: ReadonlyArray<{
  /** La dirección pública. */
  ruta: string;
  /** El archivo que la sirve, relativo a la raíz del repositorio. */
  archivo: string;
  /** Si el pedido puede ser de lugares (otro tope que el de filas). */
  lugares?: boolean;
  /** En qué pedidos la ruta recorta de verdad; lo que no recorta no lleva la etiqueta del plan. */
  corta: CorteDeRuta;
}> = [
  {
    ruta: '/api/export',
    archivo: 'src/app/api/export/route.ts',
    lugares: true,
    corta: { parametro: 'format', formatos: ['csv', 'json'], porDefecto: 'csv' },
  },
  { ruta: '/api/lugares', archivo: 'src/app/api/lugares/route.ts', lugares: true, corta: 'siempre' },
  { ruta: '/api/tejido-empresarial/excel', archivo: 'src/app/api/tejido-empresarial/excel/route.ts', corta: 'siempre' },
  {
    ruta: '/api/exogenas/factores',
    archivo: 'src/app/api/exogenas/factores/route.ts',
    corta: { parametro: 'format', formatos: ['csv'] },
  },
  {
    ruta: '/api/noticias-empresas',
    archivo: 'src/app/api/noticias-empresas/route.ts',
    corta: { parametro: 'formato', formatos: ['csv', 'json'] },
  },
  {
    ruta: '/api/transporte/estudio',
    archivo: 'src/app/api/transporte/estudio/route.ts',
    corta: { parametro: 'formato', formatos: ['csv'] },
  },
  {
    ruta: '/api/transporte/precios',
    archivo: 'src/app/api/transporte/precios/route.ts',
    corta: { parametro: 'formato', formatos: ['csv'] },
  },
];

/**
 * Si un pedido a una ruta registrada recorta de verdad: depende del formato que
 * pide, no solo de la dirección. Un enlace que la ruta sirve completo y sin
 * puerta (el JSON del estudio o de los precios de transporte, mientras quepa en
 * `FILAS_JSON_SIN_PUERTA`) no es una descarga gobernada por el plan, y decir
 * «hasta 500 filas» de él sería falso.
 */
export function rutaRecortaPedido(corta: CorteDeRuta, parametros: URLSearchParams): boolean {
  if (corta === 'siempre') return true;
  const pedido = parametros.get(corta.parametro) ?? corta.porDefecto ?? '';
  return corta.formatos.includes(pedido);
}

/**
 * Lo que dice junto a una descarga del servidor (`extraDownloads`) sobre el
 * tope de su plan; vacío si la dirección no es de una ruta de filas conocida o
 * si ese pedido (por su formato) la ruta no lo recorta.
 */
export function etiquetaDeRuta(politica: PoliticaDeDescarga, href: string): string {
  let camino = '';
  let parametros: URLSearchParams;
  try {
    const url = new URL(href, 'https://datosbolivia.invalid');
    camino = url.pathname;
    parametros = url.searchParams;
  } catch {
    return '';
  }
  const ruta = RUTAS_DE_DESCARGA.find((candidata) => candidata.ruta === camino);
  if (!ruta || !rutaRecortaPedido(ruta.corta, parametros)) return '';
  return etiquetaDeTope(politica, ruta.lugares && parametros.get('dataset') === 'lugares' ? 'lugares' : 'filas');
}
