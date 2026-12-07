/**
 * Los planes de DatosBolivia.com y el tope de quien no tiene uno.
 *
 * Leer el tablero es gratis y lo sigue siendo. Lo que se cobra es el volumen:
 * descargar una base entera, consultarla por API, preguntarle mucho al chat.
 * Precios y cupos viven aquí y en ningún otro sitio, así que la página de
 * Servicios, las rutas de descarga y el chat no pueden contar cifras distintas.
 *
 * Puro —ni servidor ni navegador— para usarlo en los dos lados y probarlo con
 * `node --test`. El plan completo, con las decisiones que llevaron a estas
 * cifras, está en `docs/plan-monetizacion-2026-10-27.md`; la política para
 * mover los precios, en `docs/politica-de-precios.md`.
 */

export type PlanCode = 'gratis' | 'analista' | 'profesional' | 'institucional';

/** Lo que alguien puede pedir desde el formulario de Servicios. */
export type InquiryPlan = Exclude<PlanCode, 'gratis'> | 'a-medida';

/* ------------------------------------------------------------------ precios */

/**
 * LA tabla de precios, en bolivianos por mes: la única cifra escrita a mano.
 * Todo lo demás (el precio anual, lo que se ahorra, el equivalente mensual,
 * la página, el JSON-LD, los correos) se calcula de aquí. Decisión del 6 de
 * diciembre de 2026: el tope mensual es Bs 1.500 y el Institucional es un
 * precio fijo, ya no «desde» ni «a cotizar».
 *
 * Los precios de lista del núcleo (`subscription-billing.ts`) deben coincidir
 * con esta tabla; cambiar una cifra aquí obliga a cambiar la otra.
 */
export const PRECIO_MENSUAL_BOB = {
  analista: 150,
  profesional: 500,
  institucional: 1_500,
} as const;

/** Los planes con precio de lista. */
export type PlanDePago = keyof typeof PRECIO_MENSUAL_BOB;

/** El año se paga en diez meses: dos de los doce no se cobran. */
export const MESES_PAGADOS_POR_ANIO = 10;

/** Bolivianos por año de un plan que cuesta `mensual` por mes. */
export const precioAnualBob = (mensual: number): number => mensual * MESES_PAGADOS_POR_ANIO;

/** Lo que se ahorra pagando el año de una vez: los dos meses que no se cobran. */
export const ahorroAnualBob = (mensual: number): number => mensual * 12 - precioAnualBob(mensual);

/** Lo que cuesta cada mes pagando el año de una vez (puede no ser un entero: 416,67). */
export const equivalenteMensualBob = (mensual: number): number => precioAnualBob(mensual) / 12;

export interface FilaDePrecio {
  code: PlanDePago;
  mensual: number;
  anual: number;
  ahorro: number;
  /** El equivalente mensual del anual, redondeado al boliviano. */
  equivalente: number;
}

/** La tabla de precios completa, calculada de `PRECIO_MENSUAL_BOB`. */
export function tablaDePrecios(): FilaDePrecio[] {
  return (Object.keys(PRECIO_MENSUAL_BOB) as PlanDePago[]).map((code) => {
    const mensual = PRECIO_MENSUAL_BOB[code];
    return {
      code,
      mensual,
      anual: precioAnualBob(mensual),
      ahorro: ahorroAnualBob(mensual),
      equivalente: Math.round(equivalenteMensualBob(mensual)),
    };
  });
}

/* -------------------------------------------------------------------- planes */

export interface Plan {
  code: PlanCode;
  nombre: string;
  /** Bolivianos por mes; `null` es «se cotiza» (ningún plan de la tabla lo usa hoy). */
  mensual: number | null;
  /** Bolivianos por año: diez meses, dos de regalo. */
  anual: number | null;
  /**
   * «desde» delante del precio. Ningún plan lo usa desde el 6 de diciembre de
   * 2026 (el Institucional pasó a precio fijo); el campo sigue en el tipo
   * porque el cálculo del cobro lo lee, y un plan nuevo que lo ponga vuelve a
   * tratarse como un piso y no como un monto exacto.
   */
  desde?: boolean;
  /** «Para quién es»: una línea. */
  paraQuien: string;
  /** Lo que se gana con el plan: una línea, sin cifras de otros. */
  valor: string;
  usuarios: number;
  llaves: number;
  /** Consultas a `/api/v1` por mes. */
  apiPorMes: number;
  apiPorMinuto: number;
  /**
   * Filas por archivo en las exportaciones CSV y JSON; `null` es la selección
   * completa, sin el recorte del plan gratis. No es «sin tope» a secas: algunos
   * conjuntos (Prensa, Hechos relevantes) tienen un techo técnico propio.
   */
  filasPorArchivo: number | null;
  /** Lugares por descarga del mapa; `null` es completo. */
  lugaresPorDescarga: number | null;
  chatPorDia: number;
  /** Lo que el plan entrega hoy. Nada que no exista va aquí. */
  incluye: readonly string[];
  /**
   * Lo que se piensa ofrecer y todavía no existe. Se muestra rotulado
   * «Próximamente» y no cuenta como beneficio incluido, ni en la comparación
   * ni en los términos: se cobra solo lo que está en `incluye`.
   */
  proximamente: readonly string[];
}

/** Filas que se llevan por archivo sin un plan: alcanzan para ver la forma, no para copiar la base. */
export const FREE_ROW_CAP = 500;

/** Preguntas al chat por día y por dirección, sin un plan. */
export const FREE_CHAT_PER_DAY = 10;

/** Pedidos al mapa de lugares por hora y por dirección, sin un plan. */
export const FREE_MAP_PER_HOUR = 120;

/**
 * Lugares que el mapa sirve por hora y por dirección, sin un plan: unas cinco
 * vistas llenas. Ciento veinte vistas de cuatro mil eran casi siete veces la
 * base entera; con este techo recorrerla toma más de tres horas a una misma
 * conexión, y una persona mirando ciudades no lo toca.
 */
export const FREE_MAP_PLACES_PER_HOUR = 20_000;

/** Lugares que el mapa dibuja por vista. Pasado eso un dibujo es una mancha. */
export const MAP_VIEW_CAP = 4_000;

export const SERVICES_PATH = '/servicios';

const analista = PRECIO_MENSUAL_BOB.analista;
const profesional = PRECIO_MENSUAL_BOB.profesional;
const institucional = PRECIO_MENSUAL_BOB.institucional;

export const PLANS: readonly Plan[] = [
  {
    code: 'gratis',
    nombre: 'Gratis',
    mensual: 0,
    anual: 0,
    paraQuien: 'Para leer y citar el tablero.',
    valor: 'Todo el tablero, sin registro y sin costo.',
    usuarios: 1,
    llaves: 0,
    apiPorMes: 0,
    apiPorMinuto: 0,
    filasPorArchivo: FREE_ROW_CAP,
    lugaresPorDescarga: FREE_ROW_CAP,
    chatPorDia: FREE_CHAT_PER_DAY,
    incluye: [
      'Todas las páginas, gráficos y mapas',
      'Imágenes de los gráficos (PNG y SVG)',
      `Descargas de hasta ${FREE_ROW_CAP} filas por archivo`,
      `${FREE_CHAT_PER_DAY} preguntas al asistente por día`,
    ],
    proximamente: [],
  },
  {
    code: 'analista',
    nombre: 'Analista',
    mensual: analista,
    anual: precioAnualBob(analista),
    paraQuien: 'Para una persona que trabaja con los datos todos los días.',
    valor: 'Selecciones completas en CSV y JSON y una llave de API para automatizar un reporte.',
    usuarios: 1,
    llaves: 1,
    apiPorMes: 10_000,
    apiPorMinuto: 60,
    filasPorArchivo: null,
    lugaresPorDescarga: 5_000,
    chatPorDia: 100,
    incluye: [
      `Descargas CSV y JSON de la selección completa, sin el recorte de ${FREE_ROW_CAP} filas del plan gratis`,
      'Mapa de lugares: hasta 5.000 por descarga',
      'API: 10.000 consultas al mes',
      '100 preguntas al asistente por día',
      'Soporte por correo',
    ],
    proximamente: ['10 vistas guardadas'],
  },
  {
    code: 'profesional',
    nombre: 'Profesional',
    mensual: profesional,
    anual: precioAnualBob(profesional),
    paraQuien: 'Para un equipo que arma reportes con la base.',
    valor: 'Un equipo de 3 con el mapa de lugares completo y 100.000 consultas a la API al mes.',
    usuarios: 3,
    llaves: 3,
    apiPorMes: 100_000,
    apiPorMinuto: 300,
    filasPorArchivo: null,
    lugaresPorDescarga: null,
    chatPorDia: 300,
    incluye: [
      'Todo lo de Analista, para 3 usuarios',
      'Mapa de lugares completo, todas las ciudades',
      'API: 100.000 consultas al mes',
      '300 preguntas al asistente por día',
      'Soporte en 2 días hábiles',
    ],
    proximamente: ['Un informe mensual automático en Excel'],
  },
  {
    code: 'institucional',
    nombre: 'Institucional',
    mensual: institucional,
    anual: precioAnualBob(institucional),
    paraQuien: 'Para bancos, gremios, ministerios y consultoras.',
    valor: 'El cupo más alto: hasta 10 usuarios, 1.000.000 de consultas a la API al mes y soporte prioritario.',
    usuarios: 10,
    llaves: 10,
    apiPorMes: 1_000_000,
    apiPorMinuto: 1_000,
    filasPorArchivo: null,
    lugaresPorDescarga: null,
    chatPorDia: 1_000,
    incluye: [
      'Todo lo de Profesional, hasta 10 usuarios',
      'API: 1.000.000 de consultas al mes',
      'Soporte prioritario con acuerdo de servicio',
    ],
    proximamente: [
      'Un informe a pedido al mes',
      'Informes periódicos semanales',
      'Volcado completo mensual de la base',
    ],
  },
];

export const INQUIRY_PLANS: readonly { code: InquiryPlan; nombre: string }[] = [
  { code: 'analista', nombre: 'Analista' },
  { code: 'profesional', nombre: 'Profesional' },
  { code: 'institucional', nombre: 'Institucional' },
  { code: 'a-medida', nombre: 'Un informe o un estudio a medida' },
];

/**
 * Cuántas personas puede sumar la persona titular a su cuenta: los usuarios
 * del plan menos uno, porque la titular ya es uno de ellos.
 */
export function membersAllowed(plan: Pick<Plan, 'usuarios'>): number {
  return Math.max(0, plan.usuarios - 1);
}

export function isInquiryPlan(value: unknown): value is InquiryPlan {
  return INQUIRY_PLANS.some((plan) => plan.code === value);
}

/**
 * «14.000», de tres en tres. A mano y no con `Intl`: el español agrupa solo
 * desde cinco cifras, y «1400» al lado de «14.000» se lee como un error.
 */
export function miles(valor: number): string {
  return String(Math.round(valor)).replace(/\B(?=(\d{3})+(?!\d))/gu, '.');
}

/** «Bs 1.400», como se escribe en Bolivia. */
export function bolivianos(monto: number): string {
  return `Bs ${miles(monto)}`;
}

/** «Bs 125» si el equivalente es exacto y «≈ Bs 417» si hubo que redondearlo. */
export function equivalenteMensualTexto(mensual: number): string {
  const exacto = equivalenteMensualBob(mensual);
  return `${Number.isInteger(exacto) ? '' : '≈ '}${bolivianos(exacto)}`;
}

/** Un límite de un plan puesto en palabras: «Llaves de API» y «3». */
export interface LimiteDelPlan {
  rotulo: string;
  valor: string;
}

/**
 * Los límites de un plan en texto claro, calculados de sus cifras. Es lo que
 * lee la página de planes; las filas de descarga dicen lo que hoy entregan las
 * exportaciones (`/api/export` y `/api/lugares`) y nada más.
 */
export function limitesDelPlan(plan: Plan): LimiteDelPlan[] {
  const gratis = plan.code === 'gratis';
  return [
    { rotulo: 'Usuarios', valor: String(plan.usuarios) },
    { rotulo: 'Llaves de API', valor: plan.llaves === 0 ? 'Sin API' : String(plan.llaves) },
    {
      rotulo: 'Consultas a la API',
      valor: plan.apiPorMes === 0 ? 'Sin API' : `${miles(plan.apiPorMes)} al mes, ${miles(plan.apiPorMinuto)} por minuto`,
    },
    {
      rotulo: 'Filas por archivo',
      valor:
        plan.filasPorArchivo === null
          ? `La selección completa, sin el recorte de ${miles(FREE_ROW_CAP)} filas`
          : `${miles(plan.filasPorArchivo)}${gratis ? ' filas por archivo' : ''}`,
    },
    {
      rotulo: 'Lugares por descarga del mapa',
      valor: plan.lugaresPorDescarga === null ? 'Completo, todas las ciudades' : miles(plan.lugaresPorDescarga),
    },
    { rotulo: 'Preguntas al asistente', valor: `${miles(plan.chatPorDia)} por día` },
  ];
}

export interface FreeCut<T> {
  filas: T[];
  total: number;
  recortado: boolean;
}

/**
 * Las filas que se lleva quien no tiene plan.
 *
 * Una serie de tiempo ordenada de lo viejo a lo nuevo se corta por la cola: las
 * quinientas filas más recientes sirven para algo, las quinientas de 2004 no.
 * Una tabla ordenada por importancia se corta por la cabeza. Quien llama sabe
 * cuál de las dos tiene.
 */
export function freeCut<T>(
  filas: readonly T[],
  orden: 'cabeza' | 'cola' = 'cabeza',
  tope: number = FREE_ROW_CAP,
): FreeCut<T> {
  if (filas.length <= tope) return { filas: [...filas], total: filas.length, recortado: false };
  return {
    filas: orden === 'cola' ? filas.slice(filas.length - tope) : filas.slice(0, tope),
    total: filas.length,
    recortado: true,
  };
}

/** Si la primera columna es una fecha o un periodo («2024», «2024-07-01»). */
function esFechada(valor: unknown): boolean {
  return typeof valor === 'string' ? /^\d{4}(\b|-)/u.test(valor) : typeof valor === 'number' && valor >= 1900 && valor <= 2100;
}

/**
 * Por dónde cortar una tabla que llega sin decirlo: las que empiezan con una
 * fecha ascendente se cortan por la cola, todas las demás por la cabeza.
 */
export function cutOrder(filas: ReadonlyArray<ReadonlyArray<unknown>>): 'cabeza' | 'cola' {
  const primera = filas[0]?.[0];
  const ultima = filas[filas.length - 1]?.[0];
  if (!esFechada(primera) || !esFechada(ultima)) return 'cabeza';
  return String(primera) < String(ultima) ? 'cola' : 'cabeza';
}

/** La frase que acompaña a un archivo recortado, en el archivo mismo. */
export function freeCutNote(total: number, tope: number = FREE_ROW_CAP): string {
  return `Archivo recortado: ${miles(tope)} de ${miles(total)} filas. La descarga completa es parte de los planes de DatosBolivia.com: datosbolivia.com${SERVICES_PATH}`;
}

/* ------------------------------------------------------------------ JSON-LD */

/**
 * Los planes como datos estructurados (JSON-LD, schema.org) para la página de
 * Servicios: un buscador o un agente que lea la página ve los mismos precios
 * que una persona. Sin precios propios: todo sale de `PLANS`, que sale de
 * `PRECIO_MENSUAL_BOB`, y una prueba compara el documento con la tabla.
 */
export const PLAN_CURRENCY = 'BOB';

export interface OfferLd {
  '@type': 'Offer';
  name: string;
  price: number;
  priceCurrency: typeof PLAN_CURRENCY;
  url: string;
  availability: string;
  priceSpecification: {
    '@type': 'UnitPriceSpecification';
    price: number;
    priceCurrency: typeof PLAN_CURRENCY;
    /**
     * Cuántas unidades de `unitCode` cubre el pago: 1 mes (MON) o 1 AÑO (ANN). Con
     * `unitCode: 'ANN'` el 12 se leería como doce años (UN/CEFACT: ANN es el año);
     * el plan anual paga diez meses de doce, y eso va en el precio, no aquí.
     */
    billingDuration: number;
    unitCode: 'MON' | 'ANN';
  };
}

function offer(plan: Plan, periodo: 'mensual' | 'anual', monto: number, base: string): OfferLd {
  return {
    '@type': 'Offer',
    name: `${plan.nombre}, pago ${periodo}`,
    price: monto,
    priceCurrency: PLAN_CURRENCY,
    url: `${base}?plan=${plan.code}&periodo=${periodo}#contacto`,
    availability: 'https://schema.org/InStock',
    priceSpecification: {
      '@type': 'UnitPriceSpecification',
      price: monto,
      priceCurrency: PLAN_CURRENCY,
      billingDuration: 1,
      unitCode: periodo === 'mensual' ? 'MON' : 'ANN',
    },
  };
}

/**
 * El documento JSON-LD de los planes de pago, con una oferta mensual y una
 * anual por plan. El plan gratis no tiene oferta: no se vende; tampoco un plan
 * sin precio exacto (nulo o «desde»).
 */
export function planesJsonLd(origen: string, planes: readonly Plan[] = PLANS): Record<string, unknown> {
  const base = `${origen.replace(/\/+$/u, '')}${SERVICES_PATH}`;
  // Un plan «desde» (precio piso) no tiene un precio exacto que anunciar: el JSON-LD lo dejaría como oferta de ese monto.
  const pagos = planes.filter((plan) => plan.code !== 'gratis' && plan.desde !== true && plan.mensual !== null && plan.anual !== null);
  return {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: 'Planes de DatosBolivia.com',
    description: `Precios en bolivianos. El plan anual se paga en ${MESES_PAGADOS_POR_ANIO} meses: dos meses sin costo.`,
    itemListElement: pagos.map((plan, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      item: {
        '@type': 'Product',
        name: `Plan ${plan.nombre}`,
        description: `${plan.paraQuien} ${plan.valor}`,
        brand: { '@type': 'Brand', name: 'DatosBolivia.com' },
        offers: [offer(plan, 'mensual', plan.mensual ?? 0, base), offer(plan, 'anual', plan.anual ?? 0, base)],
      },
    })),
  };
}

/**
 * El JSON listo para ir dentro de `<script type="application/ld+json">`: el
 * «<» se escribe como «<» para que un texto con «</script>» no cierre la
 * etiqueta antes de tiempo.
 */
export function jsonLdParaScript(documento: unknown): string {
  return JSON.stringify(documento).replace(/</gu, '\\u003c');
}
