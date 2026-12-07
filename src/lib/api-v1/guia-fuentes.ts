/**
 * Lo que la documentación de la API dice, escrito una sola vez.
 *
 * La página `/servicios/api` y la guía descargable (`guia.ts`: Markdown, PDF y
 * colección de Postman) leen de aquí los ejemplos, la tabla de errores, los
 * encabezados y la descripción de las páginas, de modo que una corrección
 * llega a los dos sitios a la vez y no hay una guía que cuente otra cosa que la
 * página. Las cifras salen de `contrato.ts` y `plans.ts`; las rutas y sus
 * parámetros, del OpenAPI (`/api/v1/openapi.json`). Aquí no hay ningún precio.
 *
 * Los ejemplos los comprueba `tests/unit/api-v1-catalogos.test.mjs` contra el
 * contrato de cada ruta: un valor que la API rechazaría no puede publicarse.
 */
import { DEFAULT_PAGE_SIZE, FAILED_KEYS_PER_WINDOW, MAX_PAGE_SIZE } from '@/lib/api-v1/contrato';
import { EXPORT_PLACE_LIMIT } from '@/lib/places';
import { PLANS, miles } from '@/lib/plans';

/** La respuesta de ejemplo de `/uso` es la de una cuenta Analista: sus cifras salen de `plans.ts`. */
const ANALISTA = PLANS.find((plan) => plan.code === 'analista');
if (!ANALISTA) throw new Error('plans.ts no declara el plan Analista');

export const BASE = 'https://datosbolivia.com/api/v1';

/**
 * El lugar de la llave en los ejemplos. A propósito NO tiene la forma de una
 * llave (`obs_live_` y 43 caracteres): pegarla tal cual da un 401 claro y no
 * hay cadena en la documentación que parezca una llave real.
 */
export const LLAVE = 'obs_live_PEGA_AQUI_TU_LLAVE';

export const CURL = `curl -H "Authorization: Bearer ${LLAVE}" \\
  "${BASE}/series/diario.FX_OFFICIAL_USD_BOB?desde=2026-01-01"

# La misma página en CSV (la familia es FARMACIA, tal como la lista el catálogo)
curl -H "Authorization: Bearer ${LLAVE}" \\
  "${BASE}/lugares?ciudad=La%20Paz&familia=FARMACIA&formato=csv" -o lugares.csv

# Los valores que acepta cada filtro, para no adivinarlos
curl -H "Authorization: Bearer ${LLAVE}" \\
  "${BASE}/catalogos/familias?pageSize=5"`;

export const PYTHON = `import requests

BASE = "${BASE}"
CABECERA = {"Authorization": "Bearer ${LLAVE}"}

def todas_las_filas(ruta, **parametros):
    """Recorre las páginas siguiendo «siguiente» hasta que llega null."""
    filas = []
    while True:
        r = requests.get(f"{BASE}/{ruta}", headers=CABECERA, params=parametros, timeout=60)
        r.raise_for_status()
        cuerpo = r.json()
        filas.extend(cuerpo["data"])
        print("Quedan", r.headers.get("X-Cupo-Restante"), "consultas este mes")
        if cuerpo["siguiente"] is None:
            return filas
        parametros["cursor"] = cuerpo["siguiente"]

lugares = todas_las_filas("lugares", ciudad="Santa Cruz de la Sierra", pageSize=5000)
print(len(lugares), "lugares")`;

export const POWER_QUERY = `let
    Llave = "${LLAVE}",
    Leer = (cursor as nullable text) =>
        let
            Consulta = [ciudad = "Cochabamba", pageSize = "5000"]
                & (if cursor = null then [] else [cursor = cursor]),
            Respuesta = Json.Document(
                Web.Contents("${BASE}/lugares", [
                    Query = Consulta,
                    Headers = [Authorization = "Bearer " & Llave]
                ])
            )
        in
            Respuesta,
    Paginas = List.Generate(
        () => Leer(null),
        each _ <> null,
        each if _[siguiente] = null then null else Leer(_[siguiente]),
        each _[data]
    ),
    Filas = List.Combine(Paginas),
    Tabla = Table.FromRecords(Filas)
in
    Tabla`;

export const USO = `{
  "data": {
    "plan": "analista",
    "nombre": "Analista",
    "estado": "ACTIVE",
    "pagado_hasta": "2026-11-30",
    "cupo_mensual": ${ANALISTA.apiPorMes},
    "usadas": 1250,
    "restantes": ${ANALISTA.apiPorMes - 1250},
    "reinicio": "2026-11-01",
    "por_minuto": ${ANALISTA.apiPorMinuto},
    "lugares_por_consulta": ${ANALISTA.lugaresPorDescarga}
  },
  "siguiente": null,
  "fuente": "DatosBolivia.com",
  "actualizado": "2026-10-27T18:30:00.000Z"
}`;

export const CATALOGO = `{
  "data": [
    {
      "codigo": "diario.FX_OFFICIAL_USD_BOB",
      "nombre": "Tipo de cambio oficial",
      "fuente": "diario",
      "rubro": "TIPO_DE_CAMBIO",
      "unidad": "BOB/USD",
      "frecuencia": "diaria",
      "desde": "2024-07-21",
      "hasta": "2026-10-27",
      "observaciones": 829,
      "editor": "Banco Central de Bolivia"
    }
  ],
  "siguiente": "eyJvIjoxMDAwfQ",
  "fuente": "DatosBolivia.com",
  "actualizado": "2026-10-27T12:05:41.000Z"
}`;

export const OBSERVACIONES = `{
  "data": [
    {
      "fecha": "2024-07-22",
      "valor": 6.96,
      "unidad": "BOB/USD",
      "lado": "SELL",
      "agregacion": "POINT_IN_TIME",
      "dispersion": null,
      "plazas": null,
      "variacion_pct": 0
    }
  ],
  "siguiente": null,
  "fuente": "Banco Central de Bolivia",
  "actualizado": "2026-10-27"
}`;

export const LUGARES = `{
  "data": [
    {
      "id": "(identificador estable y opaco del lugar)",
      "ciudad": "La Paz",
      "nombre": "Farmacia Central",
      "grupo": "(el grupo de la familia, como lo lista /api/v1/catalogos/familias)",
      "familia": "FARMACIA",
      "barrio": "Sopocachi",
      "direccion": "Av. 6 de Agosto",
      "marca": null,
      "latitud": -16.5101,
      "longitud": -68.1253,
      "actividad_regulada": true,
      "registro_que_lo_confirmaria": "AGEMED",
      "confianza": 0.9,
      "grado_de_calidad": "A",
      "metodo_de_ubicacion": "PUNTO"
    }
  ],
  "siguiente": "eyJvIjoxMDAwfQ",
  "fuente": "DatosBolivia.com: catálogo de lugares (la confianza y el método van en cada fila)",
  "actualizado": null
}`;

export const CATALOGO_VALORES = `{
  "data": [
    {
      "valor": "Santa Cruz de la Sierra",
      "lugares": 53935,
      "variantes": "Municipio Santa Cruz de la Sierra | Santa Cruz de La Sierra | Santa Cruz De La Sierra"
    }
  ],
  "siguiente": "eyJvIjoxfQ",
  "fuente": "DatosBolivia.com: catálogo de lugares (los valores que acepta /api/v1/lugares)",
  "actualizado": null
}`;

export const VALOR_DESCONOCIDO = `{
  "error": "El parámetro «familia» no es válido: «Farmacias» no es una familia de lugares conocida (¿quisiste decir «FARMACIA»?); los valores válidos están en /api/v1/catalogos/familias.",
  "parametro": "familia"
}`;

export const ERRORES: ReadonlyArray<{ codigo: string; cuando: string; que: string }> = [
  {
    codigo: '400',
    cuando: 'Un parámetro no es válido o falta uno obligatorio: un pageSize fuera de 1 a 5.000, una fecha mal escrita, un cursor ajeno o una ciudad de más. Esos errores de forma no cuentan cupo. También un valor que no existe en los datos (una ciudad, familia, tono, tema, región, medio, término, departamento o municipio mal escritos) y, en aduana, una combinación de filtros que el INE no publica: ambos solo se descubren al leer, ya autorizada la llave, y sí cuentan una consulta.',
    que: 'Corregir el pedido. El campo «error» dice qué se espera —y, en un valor desconocido, cuáles se le parecen— y «parametro» nombra el parámetro. Las listas completas están en /api/v1/catalogos/{nombre}; el índice de los nombres, en /api/v1/catalogos.',
  },
  {
    codigo: '401',
    cuando: 'Falta el encabezado Authorization, la llave no tiene la forma obs_live_… o no se reconoce (desconocida o revocada).',
    que: 'Revisar la llave en /cuenta o crear una nueva.',
  },
  {
    codigo: '402',
    cuando: 'El plan de la cuenta venció o no incluye la API.',
    que: 'Renovar o cambiar de plan en Servicios.',
  },
  {
    codigo: '404',
    cuando: 'La ruta no existe en la API, o el código de serie no tiene la forma «fuente.clave» (fuentes: diario, macro, panel, bcb). Esos dos no cuentan cupo. Un código con forma válida que no está en el catálogo también es un 404, pero solo se descubre leyendo y sí cuenta.',
    que: 'Revisar la ruta en /api/v1/openapi.json y el código en /api/v1/series.',
  },
  {
    codigo: '405',
    cuando: 'Se usó un método distinto de GET, HEAD u OPTIONS: la API es de solo lectura. El encabezado Allow dice cuáles hay.',
    que: 'Pedir con GET.',
  },
  {
    codigo: '429',
    cuando: `Se agotó el cupo del mes; la llave pasó de las consultas por minuto de su plan; la misma llave ya tiene una consulta de datos en curso (se atiende una a la vez) o la cuenta ya tiene dos entre todas sus llaves; o la misma dirección presentó más de ${FAILED_KEYS_PER_WINDOW} llaves rechazadas en diez minutos. Una consulta frenada así no descuenta cupo, con una excepción: el rechazo por concurrencia de una llave que el servicio de cuentas no tenía reconocida llega después de verificarla, y esa primera consulta SÍ cuenta (el mensaje lo dice).`,
    que: 'Esperar los segundos que indica Retry-After; para las consultas en serie, esperar a que termine la anterior.',
  },
  {
    codigo: '503',
    cuando: 'El servicio de cuentas no respondió; el servicio atiende ya el máximo de consultas pesadas o no hay conexión libre a la base (también cuando las lecturas compartidas que arranca la API, las consultas de aduana, prensa y búsquedas que escoge quien llama, ya están ocupadas por otros clientes, o cuando una misma cuenta, con una o con varias llaves, pide a la vez dos consultas frías DISTINTAS de esas: se atiende una por cuenta y la segunda recibe este 503; reintentar tras Retry-After funciona); o la consulta pasó de 25 segundos. Con la llave ya reconocida, el rechazo por «servicio ocupado» no cuenta cupo. Si el servicio de cuentas ya había verificado la llave, el 503 de base ocupada o de plazo agotado SÍ cuenta: la consulta se suma al verificar la llave, antes de leer.',
    que: 'Reintentar tras Retry-After. Una consulta que pasa del plazo conviene acotarla con filtros o pedirla en páginas más chicas.',
  },
];

export const ENCABEZADOS: ReadonlyArray<[string, string]> = [
  ['X-Cupo-Limite', 'Consultas por mes del plan.'],
  ['X-Cupo-Restante', 'Consultas que quedan este mes, ya descontada la actual.'],
  ['X-Cupo-Reinicio', 'Día en que el cupo vuelve a cero, a medianoche hora de La Paz (AAAA-MM-DD).'],
  ['Retry-After', 'En 429 y 503: segundos de espera antes de reintentar.'],
  ['X-Siguiente', 'Solo en CSV: el cursor de la página siguiente; falta en la última.'],
  ['X-Tope-Lugares', 'Solo en /api/v1/lugares, cuando el plan recortó la consulta: cuántos lugares da como máximo.'],
  [
    'X-Lectura-Truncada',
    `Solo en /api/v1/lugares, cuando la consulta pasó de los ${miles(EXPORT_PLACE_LIMIT)} lugares que lee como máximo: ese techo.`,
  ],
  [
    'X-Aviso-Ciudad',
    'Solo en /api/v1/lugares, cuando una ciudad pedida es el comienzo del nombre de otra grafía mucho mayor del dato (hoy «Santa Cruz», 27 filas, frente a «Santa Cruz de la Sierra», la ciudad): cuántos lugares trae lo pedido y qué grafía contiene la ciudad entera.',
  ],
];

export const PAGINA: ReadonlyArray<[string, string]> = [
  ['pageSize', `Filas por página, de 1 a ${miles(MAX_PAGE_SIZE)}. Por omisión, ${miles(DEFAULT_PAGE_SIZE)}.`],
  ['cursor', 'El valor de «siguiente» de la página anterior.'],
  ['formato', '«json» (por omisión) o «csv». El CSV va en UTF-8 con BOM y el cursor de la página siguiente llega en el encabezado X-Siguiente. Una celda de texto que empieza con =, +, - o @ sale con un apóstrofo delante (\'=…) para que Excel no la ejecute como fórmula; los números no se tocan.'],
];

/** Cuántos lugares da una consulta de `/api/v1/lugares` según el plan, en palabras. */
export function lugaresPorConsulta(lugaresPorDescarga: number | null): string {
  return lugaresPorDescarga === null
    ? `Sin tope del plan (techo técnico de ${miles(EXPORT_PLACE_LIMIT)})`
    : miles(lugaresPorDescarga);
}

/** Cómo cuenta el cupo, en un párrafo: el mismo en la página y en la guía. */
export const CUPO_TEXTO =
  'Cada consulta respondida cuenta una vez, sea cual sea el tamaño de la página. El cupo vuelve a cero el primer día de cada mes, a medianoche hora de La Paz (UTC-4, las 04:00 UTC). Además, cada llave admite un número de consultas por minuto según su plan y una sola consulta de datos a la vez; una consulta frenada por ese ritmo o por esa concurrencia no descuenta cupo, salvo el rechazo por concurrencia de una llave que el servicio no tenía reconocida: llega después de verificarla y sí cuenta. Cada consulta cuenta cuando el servicio de cuentas verifica la llave, antes de leer los datos: si la lectura después falla (503) o el cliente corta (499), la consulta ya quedó contada. Toda respuesta, también las de error, lleva los encabezados de cupo.';
