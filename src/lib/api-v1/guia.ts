/**
 * La guía descargable de la API: un solo modelo, tres salidas.
 *
 * `construirGuia` arma la guía como una lista de bloques (títulos, párrafos,
 * tablas, código) y de ella salen el Markdown (`guiaMarkdown`) y el PDF
 * (`guia-pdf.ts`). La colección de Postman sale del mismo OpenAPI
 * (`guia-postman.ts`). Nada se escribe a mano dos veces:
 *
 *   · las rutas, sus parámetros y los campos de cada fila, del OpenAPI
 *     (`/api/v1/openapi.json`), que a su vez lee los topes de `plans.ts` y de
 *     `contrato.ts`;
 *   · los precios y los cupos, de `plans.ts` (`PRECIO_MENSUAL_BOB` y `PLANS`);
 *   · los catálogos, de `catalogo.ts`;
 *   · los ejemplos, la tabla de errores y los encabezados, de `guia-fuentes.ts`,
 *     que es también de donde los lee la página `/servicios/api`.
 *
 * Puro: no habla con la base ni con el núcleo, así que una prueba `node --test`
 * comprueba que la guía contiene cada ruta, cada parámetro y cada precio. Es
 * público por la misma razón que el OpenAPI: describir la API no es usarla, no
 * lleva llaves ni datos de nadie y no cuenta contra ningún cupo.
 */
import { CATALOG_NAMES, CATALOG_ROWS } from '@/lib/api-v1/catalogo';
import { MAX_PAGE_SIZE } from '@/lib/api-v1/contrato';
import {
  BASE,
  CATALOGO,
  CATALOGO_VALORES,
  CUPO_TEXTO,
  CURL,
  ENCABEZADOS,
  ERRORES,
  LUGARES,
  OBSERVACIONES,
  PAGINA,
  POWER_QUERY,
  PYTHON,
  USO,
  VALOR_DESCONOCIDO,
  lugaresPorConsulta,
} from '@/lib/api-v1/guia-fuentes';
import { TERMS_VERSION } from '@/lib/cuenta/puro';
import {
  FREE_ROW_CAP,
  MESES_PAGADOS_POR_ANIO,
  PLANS,
  SERVICES_PATH,
  bolivianos,
  equivalenteMensualTexto,
  limitesDelPlan,
  miles,
  tablaDePrecios,
} from '@/lib/plans';

/* ------------------------------------------------------------- el OpenAPI */

export interface OaSchema {
  type?: string | string[];
  format?: string;
  enum?: ReadonlyArray<unknown>;
  minimum?: number;
  maximum?: number;
  maxLength?: number;
  pattern?: string;
  default?: unknown;
  description?: string;
  properties?: Record<string, OaSchema>;
  items?: OaSchema;
  $ref?: string;
}

export interface OaParameter {
  name: string;
  in: string;
  required?: boolean;
  description?: string;
  schema?: OaSchema;
}

export interface OaOperation {
  summary?: string;
  description?: string;
  parameters?: OaParameter[];
  responses?: Record<
    string,
    { description?: string; content?: Record<string, { schema?: OaSchema }> }
  >;
}

export interface OaDocument {
  openapi: string;
  info: { title: string; version: string; description?: string };
  servers: ReadonlyArray<{ url: string }>;
  paths: Record<string, { get?: OaOperation }>;
  components?: { schemas?: Record<string, OaSchema> };
}

/** El origen del sitio según el OpenAPI (`servers[0]`), sin barra final. */
export function origenDe(doc: OaDocument): string {
  return (doc.servers[0]?.url ?? 'https://datosbolivia.com').replace(/\/+$/u, '');
}

/* ------------------------------------------------------------ las descargas */

export interface DescargaDeLaGuia {
  id: 'pdf' | 'markdown' | 'openapi' | 'postman';
  etiqueta: string;
  /** La ruta pública, empezando por «/». */
  ruta: string;
  /** El nombre con que se propone guardar el archivo. */
  archivo: string;
  contentType: string;
  /** Qué es, en una línea. */
  formato: string;
  /** Para qué sirve. */
  para: string;
}

/**
 * Los cuatro archivos de la guía. La página, el Markdown y las pruebas leen
 * esta lista; el tamaño de cada uno lo mide quien los genera.
 */
export const DESCARGAS: readonly DescargaDeLaGuia[] = [
  {
    id: 'pdf',
    etiqueta: 'Guía en PDF',
    ruta: '/servicios/api/guia.pdf',
    archivo: 'guia-api-datosbolivia.pdf',
    contentType: 'application/pdf',
    formato: 'PDF, hoja A4 con el membrete de DatosBolivia.com',
    para: 'Leerla o imprimirla.',
  },
  {
    id: 'markdown',
    etiqueta: 'Guía en Markdown',
    ruta: '/servicios/api/guia.md',
    archivo: 'guia-api-datosbolivia.md',
    contentType: 'text/markdown; charset=utf-8',
    formato: 'Markdown (.md), texto UTF-8',
    para: 'Pegarla en un repositorio, una wiki o un asistente de código.',
  },
  {
    id: 'openapi',
    etiqueta: 'Contrato OpenAPI',
    ruta: '/api/v1/openapi.json',
    archivo: 'openapi.json',
    contentType: 'application/json',
    formato: 'JSON, OpenAPI 3.1',
    para: 'Generar un cliente o importarlo en una herramienta de API.',
  },
  {
    id: 'postman',
    etiqueta: 'Colección de Postman',
    ruta: '/servicios/api/postman.json',
    archivo: 'datosbolivia-api.postman_collection.json',
    contentType: 'application/json; charset=utf-8',
    formato: 'JSON, colección de Postman v2.1',
    para: 'Probar cada ruta con su llave en Postman.',
  },
];

/** «38 KB» o «1,2 MB», con la coma decimal del castellano. */
export function tamanoLegible(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 100) return `${kb.toFixed(kb < 10 ? 1 : 0).replace('.', ',')} KB`;
  if (kb < 1024) return `${Math.round(kb)} KB`;
  return `${(kb / 1024).toFixed(1).replace('.', ',')} MB`;
}

/**
 * La versión que se muestra junto a las descargas: la del OpenAPI y, si el
 * despliegue la declara, la compilación. `SOURCE_COMMIT` llega como `ARG` del
 * Dockerfile (Coolify lo pasa al construir) y se lee en el build, porque la
 * página que lo muestra se prerenderiza allí. Sin él no se inventa nada: se
 * muestra solo la versión.
 */
export function etiquetaDeVersion(version: string, commit?: string | null): string {
  const corto = commit && /^[0-9a-f]{7,40}$/iu.test(commit) ? commit.slice(0, 7).toLowerCase() : null;
  return corto ? `Versión ${version} · compilación ${corto}` : `Versión ${version}`;
}

/* ------------------------------------------------------------------ modelo */

export type Bloque =
  | { t: 'h2'; texto: string }
  | { t: 'h3'; texto: string }
  | { t: 'p'; texto: string }
  | { t: 'lista'; items: string[] }
  | { t: 'tabla'; columnas: string[]; filas: string[][] }
  | { t: 'codigo'; etiqueta: string; lenguaje: string; texto: string };

export interface Guia {
  titulo: string;
  subtitulo: string;
  /** La versión de la API que describe: `info.version` del OpenAPI. */
  version: string;
  origen: string;
  /** Datos de portada, una línea cada uno. */
  datos: string[];
  bloques: Bloque[];
}

const NOMBRES_DE_TIPO: Record<string, string> = {
  string: 'texto',
  integer: 'entero',
  number: 'número',
  boolean: 'booleano',
  array: 'lista',
  object: 'objeto',
};

/** El tipo de un esquema en palabras: «texto o null», «entero», «fecha». */
export function tipoDe(esquema: OaSchema | undefined): string {
  if (!esquema) return '';
  const tipos = (Array.isArray(esquema.type) ? esquema.type : esquema.type ? [esquema.type] : []).filter(
    (tipo) => tipo !== 'null',
  );
  const nulo = Array.isArray(esquema.type) && esquema.type.includes('null');
  const base =
    esquema.format === 'date'
      ? 'fecha (AAAA-MM-DD)'
      : esquema.format === 'date-time'
        ? 'fecha y hora (ISO 8601)'
        : tipos.map((tipo) => NOMBRES_DE_TIPO[tipo] ?? tipo).join(' o ');
  return nulo ? `${base || 'valor'} o null` : base;
}

/** Los valores que admite un parámetro, tal como los declara su esquema. */
export function valoresDe(esquema: OaSchema | undefined): string {
  if (!esquema) return '';
  const partes: string[] = [tipoDe(esquema)];
  if (esquema.enum) partes.push(`uno de: ${esquema.enum.map(String).join(', ')}`);
  if (esquema.minimum !== undefined && esquema.maximum !== undefined) {
    partes.push(`de ${miles(esquema.minimum)} a ${miles(esquema.maximum)}`);
  }
  if (esquema.maxLength !== undefined) partes.push(`hasta ${esquema.maxLength} caracteres`);
  if (esquema.pattern) partes.push(`patrón \`${esquema.pattern}\``);
  if (esquema.default !== undefined) partes.push(`por omisión: ${String(esquema.default)}`);
  return partes.filter((parte) => parte.length > 0).join('; ');
}

function resolver(doc: OaDocument, esquema: OaSchema | undefined): OaSchema | undefined {
  if (!esquema?.$ref) return esquema;
  const nombre = esquema.$ref.split('/').pop() ?? '';
  return doc.components?.schemas?.[nombre];
}

/** Los campos de cada fila de la respuesta 200 de una ruta: nombre, tipo y qué es. */
export function camposDe(doc: OaDocument, operacion: OaOperation): string[][] {
  const cuerpo = operacion.responses?.['200']?.content?.['application/json']?.schema;
  const datos = resolver(doc, cuerpo?.properties?.data);
  const fila = datos?.type === 'array' ? resolver(doc, datos.items) : datos;
  return Object.entries(fila?.properties ?? {}).map(([nombre, esquema]) => [
    nombre,
    tipoDe(esquema),
    esquema.description ?? '',
  ]);
}

/** Las muestras de respuesta que se publican junto a cada ruta. */
const MUESTRAS: Readonly<Record<string, ReadonlyArray<{ etiqueta: string; texto: string }>>> = {
  '/api/v1/uso': [{ etiqueta: 'Respuesta de ejemplo', texto: USO }],
  '/api/v1/series': [{ etiqueta: 'Respuesta de ejemplo', texto: CATALOGO }],
  '/api/v1/series/{codigo}': [{ etiqueta: 'Respuesta de ejemplo', texto: OBSERVACIONES }],
  '/api/v1/lugares': [{ etiqueta: 'Respuesta de ejemplo', texto: LUGARES }],
  '/api/v1/catalogos/{nombre}': [
    { etiqueta: 'Respuesta de ejemplo de /api/v1/catalogos/ciudades', texto: CATALOGO_VALORES },
    { etiqueta: 'Un valor desconocido en un filtro', texto: VALOR_DESCONOCIDO },
  ],
};

/** Una lista en prosa: «A, B e C». */
const enumerar = (nombres: readonly string[]): string =>
  nombres.join(', ').replace(/, ([^,]*)$/u, ' e $1');

/* ----------------------------------------------------------------- la guía */

export function construirGuia(doc: OaDocument): Guia {
  const origen = origenDe(doc);
  const version = doc.info.version;
  const conApi = PLANS.filter((plan) => plan.apiPorMes > 0);
  const bloques: Bloque[] = [];
  const h2 = (texto: string): void => void bloques.push({ t: 'h2', texto });
  const h3 = (texto: string): void => void bloques.push({ t: 'h3', texto });
  const p = (texto: string): void => void bloques.push({ t: 'p', texto });

  /* -- Antes de empezar ------------------------------------------------- */
  h2('Antes de empezar: la llave');
  p(
    `La API entrega las mismas series, lugares, notas de prensa, empresas y cifras de comercio exterior que publica el tablero, en JSON o CSV, para leerlas desde un programa, una hoja de cálculo o un tablero propio. Es de solo lectura (GET, HEAD y OPTIONS) y todas sus rutas cuelgan de ${BASE}.`,
  );
  bloques.push({
    t: 'lista',
    items: [
      `Plan. La API es parte de los planes ${enumerar(conApi.map((plan) => plan.nombre))}. Se pide en ${origen}${SERVICES_PATH}.`,
      'Cuenta. Con el plan activo, en /cuenta se elige «Crear llave». La llave se muestra una sola vez: conviene guardarla en ese momento.',
      'Encabezado. Cada consulta lleva la llave en `Authorization: Bearer obs_live_…`. Sin ese encabezado la respuesta es 401.',
    ],
  });
  p(
    'La llave identifica a la cuenta, no a una persona: no debe ir en una página web pública ni en un repositorio. Si se filtra, se revoca en /cuenta y se crea otra. En los ejemplos de esta guía el lugar de la llave lo ocupa un marcador que no es una llave: hay que reemplazarlo por la propia.',
  );
  p(
    'La llave de API se usa en `/api/v1`. Las rutas internas del tablero (`/api/prensa`, `/api/export`, `/api/bcb`, `/api/comercio-exterior/aduana` y similares) no reconocen la llave: allí solo cuenta como plan vigente la sesión de /cuenta, y quien llame con llave se trata como consulta anónima con tope por dirección.',
  );

  /* -- Planes, precios y cupos ------------------------------------------ */
  h2('Planes, precios y cupos');
  p(
    `Los precios son en bolivianos (Bs). El plan anual se paga en ${MESES_PAGADOS_POR_ANIO} meses: ${12 - MESES_PAGADOS_POR_ANIO} meses sin costo. El plan Gratis no incluye API.`,
  );
  const nombreDe = (code: string): string => PLANS.find((plan) => plan.code === code)?.nombre ?? code;
  bloques.push({
    t: 'tabla',
    columnas: ['Plan', 'Mensual', 'Anual', 'Ahorro anual', 'Equivalente mensual del anual'],
    filas: tablaDePrecios().map((fila) => [
      nombreDe(fila.code),
      bolivianos(fila.mensual),
      bolivianos(fila.anual),
      bolivianos(fila.ahorro),
      equivalenteMensualTexto(fila.mensual),
    ]),
  });
  p(
    'El único medio de pago es Yape: al elegir un plan en Servicios se crea el pedido y se muestra el QR de Yape con el monto exacto y el código de pedido.',
  );
  bloques.push({
    t: 'tabla',
    columnas: ['Plan', 'Consultas por mes', 'Por minuto', 'Llaves', 'Lugares por consulta'],
    filas: conApi.map((plan) => [
      plan.nombre,
      miles(plan.apiPorMes),
      miles(plan.apiPorMinuto),
      miles(plan.llaves),
      lugaresPorConsulta(plan.lugaresPorDescarga),
    ]),
  });

  /* -- Cupo y encabezados ------------------------------------------------ */
  h2('Cupo y encabezados');
  p(CUPO_TEXTO);
  bloques.push({
    t: 'tabla',
    columnas: ['Encabezado', 'Qué dice'],
    filas: ENCABEZADOS.map(([nombre, que]) => [nombre, que]),
  });

  /* -- Errores ------------------------------------------------------------ */
  h2('Errores');
  p(
    'Todo error llega en JSON con un campo `error` que explica qué pasó, y con los mismos encabezados de cupo. La columna «Cuándo» dice también cuándo el error cuenta una consulta del cupo y cuándo no.',
  );
  bloques.push({
    t: 'tabla',
    columnas: ['Código', 'Cuándo', 'Qué hacer'],
    filas: ERRORES.map((fila) => [fila.codigo, fila.cuando, fila.que]),
  });

  /* -- Páginas, cursor y formato ------------------------------------------ */
  h2('Páginas, cursor y formato');
  p(
    'Las respuestas tienen siempre la misma forma: `{ data: [...], siguiente, fuente, actualizado }`. Mientras `siguiente` traiga un valor, hay otra página: se pide la misma dirección con `cursor=` ese valor. En la última página, `siguiente` es `null`. Cada página es una consulta.',
  );
  p(
    `Con \`pageSize\` se eligen de 1 a ${miles(MAX_PAGE_SIZE)} filas por página. Para recorrerlo todo: primera consulta sin cursor; si la respuesta trae \`siguiente\`, la segunda repite la misma dirección con \`cursor=<siguiente>\`; y así hasta que \`siguiente\` sea \`null\`. En CSV el cursor llega en el encabezado \`X-Siguiente\`, que falta en la última página. Un cursor inventado o alterado es un 400.`,
  );
  p(
    '`fuente` dice quién publica las cifras. `actualizado` dice hasta cuándo está al día esa fuente: el instante en que llegó su último dato (ISO 8601) o, cuando la fuente no registra la hora, la fecha o el periodo de ese dato (AAAA-MM-DD, AAAA-MM o AAAA). Es `null` solo en los lugares, cuyo catálogo no registra cuándo se cargó cada uno.',
  );
  bloques.push({
    t: 'tabla',
    columnas: ['Parámetro', 'Qué hace'],
    filas: PAGINA.map(([nombre, que]) => [nombre, que]),
  });

  /* -- Rutas --------------------------------------------------------------- */
  h2('Rutas');
  p(
    `Cada ruta se pide con GET. Los parámetros, sus valores admitidos y los campos de cada fila salen del contrato OpenAPI (${origen}/api/v1/openapi.json), que es el mismo que aplican las rutas. Los parámetros \`pageSize\`, \`cursor\` y \`formato\` (arriba) valen en todas las rutas de datos.`,
  );
  for (const [ruta, metodos] of Object.entries(doc.paths)) {
    const operacion = metodos.get;
    if (!operacion) continue;
    h3(`GET ${ruta}`);
    if (operacion.summary) p(operacion.summary);
    if (operacion.description) p(operacion.description);
    const parametros = operacion.parameters ?? [];
    if (parametros.length > 0) {
      bloques.push({
        t: 'tabla',
        columnas: ['Parámetro', 'En', 'Obligatorio', 'Valores admitidos', 'Qué hace'],
        filas: parametros.map((parametro) => [
          parametro.name,
          parametro.in === 'path' ? 'ruta' : 'consulta',
          parametro.required || parametro.in === 'path' ? 'sí' : 'no',
          valoresDe(parametro.schema),
          parametro.description ?? '',
        ]),
      });
    }
    const campos = camposDe(doc, operacion);
    if (campos.length > 0) {
      bloques.push({ t: 'tabla', columnas: ['Campo de la fila', 'Tipo', 'Qué es'], filas: campos });
    }
    const codigos = Object.keys(operacion.responses ?? {});
    if (codigos.length > 0) p(`Respuestas posibles: ${codigos.join(', ')}.`);
    for (const muestra of MUESTRAS[ruta] ?? []) {
      bloques.push({ t: 'codigo', etiqueta: muestra.etiqueta, lenguaje: 'json', texto: muestra.texto });
    }
  }

  /* -- Catálogos ------------------------------------------------------------ */
  h2('Catálogos de valores');
  p(
    'Los catálogos listan los valores que de verdad existen para cada filtro, con cuántas filas tiene cada uno, de la más a la menos poblada. Sirven para no adivinar: un valor que no está en la lista es un 400 con los más parecidos, no un archivo vacío (por ejemplo, la familia de lugares es `FARMACIA`, no «Farmacias»). Cada consulta a un catálogo cuenta una vez, como cualquier otra.',
  );
  bloques.push({
    t: 'tabla',
    columnas: ['Catálogo', 'Se pide en', 'Valida el filtro', 'Columnas'],
    filas: CATALOG_NAMES.map((nombre) => {
      const fila = CATALOG_ROWS[nombre];
      return [`/api/v1/catalogos/${nombre}`, fila.ruta, fila.filtro, fila.columnas];
    }),
  });
  p(
    'Los códigos del INE de `/api/v1/aduana` no están en estas listas: las consultas a esa ruta devuelven el código y el nombre de cada fila.',
  );

  /* -- Ejemplos -------------------------------------------------------------- */
  h2('Ejemplos');
  p(
    `Los tres ejemplos usan valores que la API admite (la familia es \`FARMACIA\`, tal como la lista el catálogo). Reemplace \`obs_live_PEGA_AQUI_TU_LLAVE\` por su llave.`,
  );
  bloques.push({ t: 'codigo', etiqueta: 'curl', lenguaje: 'bash', texto: CURL });
  bloques.push({
    t: 'codigo',
    etiqueta: 'Python (requests), recorriendo todas las páginas',
    lenguaje: 'python',
    texto: PYTHON,
  });
  p(
    'En Excel: Datos → Obtener datos → Desde otras fuentes → Consulta en blanco → Editor avanzado, y se pega el código. La primera vez, Excel pide el nivel de privacidad del origen; con «Anónimo» la llave viaja en el encabezado escrito en la consulta.',
  );
  bloques.push({
    t: 'codigo',
    etiqueta: 'Excel Power Query (M), recorriendo todas las páginas',
    lenguaje: 'powerquery',
    texto: POWER_QUERY,
  });
  p(
    `En Postman: se importa la colección (${origen}/servicios/api/postman.json), se define la variable \`llave\` con la llave propia y cada ruta ya trae un pedido de ejemplo con valores válidos. Para generar un cliente en otro lenguaje, el contrato está en ${origen}/api/v1/openapi.json (OpenAPI 3.1).`,
  );

  /* -- Descargas del tablero ------------------------------------------------- */
  h2('Descargas del tablero según el plan');
  p(
    `Las descargas de gráficos y tablas del propio tablero (CSV, Excel y JSON desde el menú «Descargar») no usan la llave de API: dependen del plan de la cuenta con la sesión de /cuenta iniciada, y no cuentan contra el cupo de la API. Sin plan, cada archivo lleva hasta ${miles(FREE_ROW_CAP)} filas. No existe una cuota mensual de descargas: el tope es por archivo. Cada conjunto de datos conserva además su techo técnico, que se detalla en ${origen}${SERVICES_PATH}.`,
  );
  bloques.push({
    t: 'tabla',
    columnas: ['Plan', 'Filas por archivo', 'Lugares por descarga del mapa'],
    filas: PLANS.map((plan) => {
      const limites = limitesDelPlan(plan);
      const valor = (rotulo: string): string => limites.find((limite) => limite.rotulo === rotulo)?.valor ?? '';
      return [plan.nombre, valor('Filas por archivo'), valor('Lugares por descarga del mapa')];
    }),
  });
  p('Las imágenes de los gráficos (PNG y SVG) forman parte de todos los planes, también del gratis.');

  /* -- Términos ---------------------------------------------------------------- */
  h2('Términos de uso');
  p(
    `El uso de los datos y de la API se rige por los términos de uso: ${origen}/terminos (versión del ${TERMS_VERSION}).`,
  );

  /* -- Esta guía ----------------------------------------------------------------- */
  h2('Versión y descargas de esta guía');
  p(
    `Esta guía describe la versión ${version} de la API y se genera del mismo contrato, los mismos planes y los mismos ejemplos que la página ${origen}/servicios/api: si una cifra cambia allí, cambia aquí. La versión viene del campo \`info.version\` del OpenAPI.`,
  );
  bloques.push({
    t: 'lista',
    items: DESCARGAS.map(
      (descarga) => `${descarga.etiqueta} (${descarga.formato}): ${origen}${descarga.ruta}`,
    ),
  });
  p(
    'Para saber en cualquier momento cuánto cupo queda basta el encabezado `X-Cupo-Restante` de cualquier respuesta o la ruta `/api/v1/uso`.',
  );

  return {
    titulo: 'Guía de la API de DatosBolivia.com',
    subtitulo: 'Series, lugares, prensa, empresas y comercio exterior de Bolivia, en JSON o CSV.',
    version,
    origen,
    datos: [
      `Versión de la API: ${version} (OpenAPI ${doc.openapi})`,
      `Dirección base: ${BASE}`,
      `Página en línea: ${origen}/servicios/api`,
    ],
    bloques,
  };
}

/* ---------------------------------------------------------------- Markdown */

const celda = (texto: string): string => texto.replace(/\r?\n/gu, ' ').replace(/\|/gu, '\\|');

/** La guía como Markdown (CommonMark con tablas), en UTF-8. */
export function guiaMarkdown(guia: Guia): string {
  const lineas: string[] = [`# ${guia.titulo}`, '', `> ${guia.subtitulo}`, ''];
  for (const dato of guia.datos) lineas.push(`- ${dato}`);
  lineas.push('');
  for (const bloque of guia.bloques) {
    switch (bloque.t) {
      case 'h2':
        lineas.push(`## ${bloque.texto}`, '');
        break;
      case 'h3':
        lineas.push(`### ${bloque.texto}`, '');
        break;
      case 'p':
        lineas.push(bloque.texto, '');
        break;
      case 'lista':
        for (const item of bloque.items) lineas.push(`- ${item}`);
        lineas.push('');
        break;
      case 'tabla':
        lineas.push(`| ${bloque.columnas.map(celda).join(' | ')} |`);
        lineas.push(`| ${bloque.columnas.map(() => '---').join(' | ')} |`);
        for (const fila of bloque.filas) lineas.push(`| ${fila.map(celda).join(' | ')} |`);
        lineas.push('');
        break;
      case 'codigo':
        lineas.push(`**${bloque.etiqueta}**`, '', `\`\`\`${bloque.lenguaje}`, bloque.texto, '```', '');
        break;
    }
  }
  return `${lineas.join('\n').trimEnd()}\n`;
}
