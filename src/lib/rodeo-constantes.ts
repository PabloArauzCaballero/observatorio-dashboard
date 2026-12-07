/**
 * Los topes por dirección de las rutas internas que sirven los mismos datos que
 * la API de pago, y por qué valen lo que valen.
 *
 * Este es el único sitio donde viven estas cifras: las rutas no llevan números
 * propios, así que cambiar un umbral es cambiar una línea aquí y el razonamiento
 * queda al lado. Puro (sin servidor ni navegador) para poder probarlo con
 * `node --test`.
 *
 * ## Qué se pretende
 *
 * Decisión del plan de monetización (docs/plan-monetizacion-2026-10-27.md): sin
 * cuenta se ve libre y se descarga con tope de 500 filas; el volumen es lo que se
 * cobra. Una ruta interna sin tope —`/api/prensa?desde=N`, `/api/bcb/serie`, la
 * aduana, el directorio, `/api/export` partido con filtros— permite llevarse el
 * volumen sin pasar por el plan. El mapa de lugares ya tiene su cupo (120 pedidos
 * y 20.000 lugares por hora). Estos topes hacen lo mismo con las demás.
 *
 * ## Cómo se eligieron los números
 *
 * El propio tablero pinta sus paneles con estas rutas, así que el criterio es
 * «una persona que navega todas las pestañas no debe toparse». Referencias de uso
 * humano intenso (no promedio), contadas desde los componentes:
 *
 * - Prensa: un clic en un filtro es un pedido (con 180 ms de retraso); cada
 *   página de 60 notas, otro. Un clic cada 6 segundos, una hora seguida, son 600
 *   pedidos, y con páginas llenas serían 36.000 notas: el tope de FILAS de prensa
 *   (15.000 = 250 páginas llenas) es a propósito más estricto que el de pedidos
 *   (900), porque es el que frena el volcado del archivo; quien lo agote con un
 *   uso muy intenso recibe un 429 con la espera real. La calibración de uso
 *   intenso de la prueba son 150 clics por hora (9.000 notas), no 600. Si se
 *   prefiere que 600 clics seguidos no se topen, `filasPorHora` debe subir a
 *   ~40.000 (decisión pendiente del usuario, ver el PR).
 * - BCB: cada pulsación del buscador (con 350 ms de retraso) es un pedido; las
 *   series de un gráfico se piden una sola vez por visita (el navegador las
 *   guarda), hasta 8 por pedido.
 * - Aduana: cada cambio de filtro lanza hasta ~7 pedidos (el cuadro principal,
 *   dos años del mapa de crecimiento y las cuatro tarjetas del país). Cien
 *   cambios en una hora, ya extremo, son ~700 pedidos.
 * - Directorio: diez empresas por página; ojear treinta páginas es mucho.
 * - Familias: un pedido por cada vez que se abre «Ciudades».
 *
 * Cada tope se fijó por encima de eso y por debajo de lo que haría falta para
 * vaciar la base desde una sola dirección en menos de uno o dos días. No es un
 * muro —quien rota direcciones lo salta, igual que en el mapa—, es el mismo freno
 * a la copia con scripts que ya tiene el mapa; la cuenta exacta es la de los
 * planes.
 *
 * ## Qué mide cada campo
 *
 * - `pedidosPorHora` / `pedidosPorDia`: pedidos admitidos por dirección.
 * - `filasPorHora` / `filasPorDia`: filas servidas (notas, series, empresas,
 *   filas de archivo). Se reservan antes de leer y se saldan con lo servido.
 * - `paginasProfundasPorHora` / `paginasProfundasPorDia`: pedidos de una página
 *   que no es la primera (`desde>0`, `pagina>1`). Recorrer un listado entero es
 *   pedir páginas profundas; ojear un listado es pedir pocas. Una selección
 *   distinta (otro filtro) vuelve a empezar en la primera página y se frena con
 *   los topes de pedidos y de filas, no con este.
 *
 * ## Quién queda fuera de estos topes (SEG-15, decisión tomada)
 *
 * Solo quien tiene la cookie de sesión de /cuenta con un plan vigente
 * (confirmada con el núcleo, `entitledPlan`). Una llave de API NO exime en
 * `/api/prensa`, `/api/export` ni las demás de este archivo: la llave se manda
 * en un encabezado y estas rutas no la verifican, y eximir por la forma de la
 * llave la volvería falsificable (cualquiera escribiría `Authorization: Bearer
 * x`). Las rutas internas son las del tablero; un cliente de API usa `/api/v1`,
 * donde la llave se verifica y tiene el cupo de su plan. Quien con llave llame a
 * una de estas rutas cuenta como anónimo, por dirección. Para que no se entere
 * por un 429, la página pública de la API lo dice (ver el PR: frase propuesta).
 *
 * ## Qué pasa con la memoria
 *
 * Los contadores viven en `ip-limit.ts` y están acotados: 10.000 direcciones por
 * contador, un barrido periódico quita las vencidas y, con el mapa lleno, se
 * desaloja la más antigua que NO esté en su límite. Las direcciones que ya
 * agotaron su cupo NUNCA se desalojan —rotar direcciones no libera a quien está
 * bloqueado—; los clientes nuevos, si no queda a quién desalojar, caen en un
 * puñado de cubos de desborde compartidos (8 por contador; solo en los de filas
 * nombrados en `CONTADORES_CON_DESBORDE_AMPLIADO` —mapa y descarga de lugares,
 * `export` y aduana— cada cubo vale 4 presupuestos: 32 en total).
 * En IPv6 la identidad del cupo es el /64 (una entrada por /64: quien rota
 * direcciones dentro del suyo no obtiene cupo nuevo; una LAN legítima detrás de
 * un /64 comparte el cupo). IPv4 cuenta por dirección.
 * Un script que cambie de dirección en cada pedido no agranda la memoria del
 * servidor sin límite ni se lleva un cupo nuevo por dirección. El diseño y sus
 * límites conocidos están en el comentario de `ip-limit.ts`.
 */

export interface PoliticaRodeo {
  /** Prefijo de los contadores en memoria; distinto por ruta. */
  id: string;
  pedidosPorHora: number;
  pedidosPorDia?: number;
  filasPorHora?: number;
  filasPorDia?: number;
  paginasProfundasPorHora?: number;
  paginasProfundasPorDia?: number;
}

/**
 * Lo que tiene una dirección que el proxy no identificó (`clientIp` devuelve
 * `sin-ip`): todas comparten un contador. Con los topes normales una sola
 * instalación sin proxy frenaría a todos sus lectores; se multiplican para que
 * el cupo común deje pasar el uso normal de varias personas y siga frenando un
 * volcado.
 */
export const SIN_IP = 'sin-ip';
export const SIN_IP_FACTOR = 5;

/**
 * Cuántos segundos se pide esperar cuando lo que se agotó es un presupuesto de
 * filas y el contador no sabe calcular la espera real. La espera que se
 * responde de verdad la calcula `ip-limit.ts` (`waitFor`) desde el primer gasto
 * de la ventana; estas cifras son solo el respaldo de un contador sin esa
 * función.
 */
export const REINTENTO_FILAS_HORA_S = 900;
export const REINTENTO_FILAS_DIA_S = 3_600;

export const RODEO = {
  /**
   * `/api/export`. Cuarenta archivos por hora son mucho más de lo que baja una
   * persona (los CSV/Excel de panel se arman en el navegador y no pasan por
   * aquí; solo nueve paneles piden este). Sin plan cada archivo lleva a lo más
   * 500 filas: diez mil filas por hora son veinte archivos llenos, y veinticinco
   * mil por día son cincuenta; partir la base en cortes de 500 con filtros
   * tardaría varios días por dirección. Para `dataset=lugares` la ruta, además,
   * descuenta del mismo presupuesto que el mapa (20.000 lugares por hora), de
   * modo que las dos puertas no suman.
   *
   * Todo conjunto reserva, antes de leer, una cota de 500 filas (ninguno reserva
   * cero) y lo anotado al final nunca pasa de lo reservado. Si al presupuesto de
   * la hora le quedan menos de 500, no hay 429 mientras quede algo: el archivo
   * sale con lo que queda y lo dice; solo sin nada que servir se responde 429.
   */
  export: {
    id: 'export',
    pedidosPorHora: 40,
    pedidosPorDia: 150,
    filasPorHora: 10_000,
    filasPorDia: 25_000,
  },

  /**
   * `/api/prensa`. Un archivo de ~40.000 notas en páginas de 60. Novecientos
   * pedidos por hora cubren a quien hace clic cada cuatro segundos sin parar.
   * Pasar de página es poco humano más allá de sesenta páginas por hora (3.600
   * notas leídas); recorrer el archivo entero pide ~670 páginas. Treinta mil
   * notas por día es más de lo que se lee y menos que el archivo.
   */
  prensa: {
    id: 'prensa',
    pedidosPorHora: 900,
    pedidosPorDia: 5_000,
    filasPorHora: 15_000,
    filasPorDia: 30_000,
    paginasProfundasPorHora: 60,
    paginasProfundasPorDia: 300,
  },

  /**
   * `/api/bcb` (catálogo de ~12.000 series: nombres, no puntos). Cada pulsación
   * del buscador es un pedido. «Ver más» pide páginas profundas: ciento veinte
   * por hora es mucho más que pulsar «Ver más» a mano.
   */
  bcbCatalogo: {
    id: 'bcb-catalogo',
    pedidosPorHora: 900,
    pedidosPorDia: 5_000,
    paginasProfundasPorHora: 120,
    paginasProfundasPorDia: 600,
  },

  /**
   * `/api/bcb/serie` (los puntos de hasta 8 series por pedido). Aquí sí está el
   * dato: 12.000 series son 1.500 pedidos llenos. Mil quinientas series por hora
   * son los gráficos de ciento cincuenta visitas a la pestaña; cuatro mil por día
   * dejan fuera un tercio del catálogo a quien lo intente desde una sola dirección.
   */
  bcbSerie: {
    id: 'bcb-serie',
    pedidosPorHora: 600,
    pedidosPorDia: 3_000,
    filasPorHora: 1_500,
    filasPorDia: 4_000,
  },

  /**
   * `/api/comercio-exterior/aduana`. Hasta 6 vistas por pedido, cada una hasta
   * 300 filas; el tablero lanza ~7 pedidos por cambio de filtro. 1.800 por hora
   * son 250 cambios de filtro, una hora entera de exploración sin pausa.
   *
   * El ritmo solo no cerraba nada: 1.800 pedidos de 6×300 son ~3 millones de
   * celdas por hora desde una dirección. Por eso, además, un presupuesto de
   * FILAS (suma de las filas de todas las vistas servidas).
   *
   * Calibración, leída en los paneles (cota alta = suma de los `limit` pedidos;
   * lo servido real es menor porque no todos los países tienen comercio):
   * - Explorador (`trade-records-explorer.tsx`): pedido principal 392 filas
   *   (serie 25 + productos 30 + países 300 + departamentos 12 + clase 25), y el
   *   mapa de crecimiento pide dos años de 300 → ~990 por cambio de filtro.
   * - Ficha de país (`trade-country-card.tsx`): cuatro pedidos, 40 + 31 + 300 +
   *   300 → ~670 al abrirla.
   * - Recursos (`resources-page.tsx`): un pedido de 612.
   * Un cambio de filtro con la ficha abierta es entonces ~1.650 filas (cota) y
   * ~1.000 reales. Cien cambios en una hora, ya extremo, son ~100.000 reales y
   * ~165.000 en la cota. 300.000 por hora deja casi el doble de esa cota (una
   * persona no se topa) y 1.000.000 por día son ~600 cambios de filtro. Frente a
   * los ~3.000.000 por hora que dejaba el ritmo solo, un volcado desde una
   * dirección cuesta diez veces más en el mejor de los casos. Son cifras de
   * lectura de código, sin medir contra uso real: ajustar con el registro.
   */
  aduana: {
    id: 'aduana',
    pedidosPorHora: 1_800,
    pedidosPorDia: 8_000,
    filasPorHora: 300_000,
    filasPorDia: 1_000_000,
  },

  /**
   * `/api/tejido-empresarial/directorio`. Diez empresas por página y ~3.800 en el
   * directorio parcial del SEPREC. Doscientas cincuenta páginas profundas por día
   * son menos que las 380 que tiene el directorio; 2.500 empresas por día es
   * menos que el directorio entero. Ojear (treinta páginas) no se acerca.
   */
  directorio: {
    id: 'directorio',
    pedidosPorHora: 300,
    pedidosPorDia: 1_500,
    filasPorDia: 2_500,
    paginasProfundasPorHora: 120,
    paginasProfundasPorDia: 250,
  },

  /**
   * Las cinco descargas de tabla que no pasaban por ninguna puerta
   * (`/api/tejido-empresarial/excel`, `/api/exogenas/factores?format=csv`,
   * `/api/noticias-empresas?formato=…`, `/api/transporte/estudio?formato=csv` y
   * `/api/transporte/precios?formato=csv`). Sin plan cada archivo lleva a lo más
   * 500 filas, la misma cota que `/api/export`, así que el razonamiento es el
   * mismo: cuarenta archivos por hora son mucho más de lo que baja una persona y
   * veinticinco mil filas por día no alcanzan para llevarse una tabla grande
   * partiéndola con filtros. Cada ruta tiene su contador (`id`), no comparten el
   * de `/api/export`: bajar el Excel de empresas no gasta el cupo de las series.
   * Con un plan vigente no hay tope: lo que cada plan se lleva lo dice
   * `descargas-plan.ts`, y las rutas anotan el consumo.
   *
   * Solo cuentan las DESCARGAS: la vista de la página (JSON de `/api/transporte/*`,
   * `/api/exogenas/factores` sin `format=csv`, `/api/noticias-empresas` sin
   * `formato`) sigue libre, como el resto del tablero. Es la misma cifra que
   * `export` por decisión de equivalencia, no medida con uso real.
   */
  tejidoExcel: {
    id: 'tejido-excel',
    pedidosPorHora: 40,
    pedidosPorDia: 150,
    filasPorHora: 10_000,
    filasPorDia: 25_000,
  },
  factoresCsv: {
    id: 'factores-csv',
    pedidosPorHora: 40,
    pedidosPorDia: 150,
    filasPorHora: 10_000,
    filasPorDia: 25_000,
  },
  noticiasEmpresas: {
    id: 'noticias-empresas',
    pedidosPorHora: 40,
    pedidosPorDia: 150,
    filasPorHora: 10_000,
    filasPorDia: 25_000,
  },
  transporteEstudio: {
    id: 'transporte-estudio',
    pedidosPorHora: 40,
    pedidosPorDia: 150,
    filasPorHora: 10_000,
    filasPorDia: 25_000,
  },
  transportePrecios: {
    id: 'transporte-precios',
    pedidosPorHora: 40,
    pedidosPorDia: 150,
    filasPorHora: 10_000,
    filasPorDia: 25_000,
  },

  /**
   * `/api/familias`: 2,6 MB con 818 familias y 1.673 ciudades (solo conteos). Se
   * pide una vez cada vez que se abre «Ciudades». Aquí el tope protege el costo
   * (megabytes y una lectura grande), no un dato de valor; sesenta por hora son
   * una persona que abre y cierra la pestaña sin descanso.
   */
  familias: {
    id: 'familias',
    pedidosPorHora: 60,
    pedidosPorDia: 300,
  },
} as const satisfies Record<string, PoliticaRodeo>;

export type NombreRodeo = keyof typeof RODEO;

/**
 * Qué se deja libre a propósito y por qué. Va al PR para que el usuario lo
 * decida; no lo lee el código.
 */
export const LIBRE_A_PROPOSITO: ReadonlyArray<{ ruta: string; razon: string }> = [
  {
    ruta: 'Lectura de todo el tablero (páginas y /api/panel, /api/temas, /api/medidas…)',
    razon:
      'Es el producto gratuito: «todo el tablero, para leerlo y citarlo». Se cobra el volumen, no la vista.',
  },
  {
    ruta: '/api/comercio-exterior/aduana/catalogo',
    razon:
      'Códigos de países y partidas y su buscador: metadatos que el filtro del tablero necesita en cada tecla.',
  },
  {
    ruta: 'Primera página de cada selección de prensa, BCB y directorio',
    razon:
      'Es lo que pinta el panel. Solo se frena por ritmo y por filas servidas, no por «páginas profundas».',
  },
  {
    ruta: 'Rutas /api/* de panel sin paginación (/api/panel, /api/temas, /api/energia, /api/recursos…)',
    razon:
      'Cada una trae el recorte que pinta su pestaña; no se pagina ni se filtra para sacar más. Pendiente de revisar una por una si el usuario lo pide.',
  },
  {
    ruta: 'Llave de API en estas rutas',
    razon:
      'No exime (SEG-15, decidido): estas rutas no verifican la llave y eximir por su forma la haría falsificable; el cliente de API usa /api/v1. Solo exime la cookie de /cuenta.',
  },
  {
    ruta: 'Descargas CSV/Excel de cada panel armadas en el navegador',
    razon:
      'Salen de lo que el panel ya tiene en pantalla; el recorte a 500 filas es del cliente (H-02 del plan, otro agente).',
  },
];
