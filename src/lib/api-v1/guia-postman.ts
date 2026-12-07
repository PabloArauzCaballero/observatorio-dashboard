/**
 * La colección de Postman (v2.1) de la API, generada del OpenAPI.
 *
 * Una petición por ruta del contrato, con la llave en una variable
 * (`{{llave}}`, enviada como `Authorization: Bearer`) y la dirección en otra
 * (`{{base_url}}`). Los parámetros que lleva cada petición habilitada son
 * ejemplos con valores que la API admite (la familia es `FARMACIA`, no
 * «Farmacias»); los demás parámetros del contrato van en la petición,
 * deshabilitados y con su descripción, para activarlos con un clic.
 *
 * No lleva ninguna llave: `llave` sale vacía y cada persona pone la suya. Los
 * ejemplos los comprueba `tests/unit/guia-api.test.mjs` contra el contrato de
 * cada ruta.
 */
import { origenDe, valoresDe, type OaDocument, type OaOperation, type OaParameter } from '@/lib/api-v1/guia';

export interface EjemploDePeticion {
  /** Valores de los parámetros de la ruta (`{codigo}`). */
  ruta?: Record<string, string>;
  /** Parámetros de consulta habilitados, con un valor que la API admite. */
  consulta?: Record<string, string>;
}

/** Los ejemplos de cada ruta del OpenAPI. Una ruta nueva sin ejemplo sale sin parámetros habilitados. */
export const EJEMPLOS_POSTMAN: Readonly<Record<string, EjemploDePeticion>> = {
  '/api/v1/uso': {},
  '/api/v1/series': { consulta: { fuente: 'diario', pageSize: '50' } },
  '/api/v1/series/{codigo}': {
    ruta: { codigo: 'diario.FX_OFFICIAL_USD_BOB' },
    consulta: { desde: '2026-01-01', pageSize: '100' },
  },
  '/api/v1/lugares': { consulta: { ciudad: 'La Paz', familia: 'FARMACIA', pageSize: '100' } },
  '/api/v1/prensa': { consulta: { anio: '2026', pageSize: '50' } },
  '/api/v1/empresas': { consulta: { buscar: 'farmacia', pageSize: '50' } },
  '/api/v1/catalogos': { consulta: { pageSize: '20' } },
  '/api/v1/catalogos/{nombre}': { ruta: { nombre: 'familias' }, consulta: { pageSize: '20' } },
  '/api/v1/aduana': {
    consulta: { por: 'country', flujo: 'X', desde: '2020', hasta: '2024', pageSize: '50' },
  },
};

export const POSTMAN_SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';

/** «/api/v1/series/{codigo}» como segmentos de Postman: `:codigo` es una variable de ruta. */
function segmentos(ruta: string): string[] {
  return ruta
    .split('/')
    .filter((segmento) => segmento.length > 0)
    .map((segmento) => segmento.replace(/^\{(.+)\}$/u, ':$1'));
}

function peticion(ruta: string, operacion: OaOperation, ejemplo: EjemploDePeticion) {
  const parametros: OaParameter[] = operacion.parameters ?? [];
  const deRuta = parametros.filter((parametro) => parametro.in === 'path');
  const deConsulta = parametros.filter((parametro) => parametro.in === 'query');
  const consulta = deConsulta.map((parametro) => {
    const valor = ejemplo.consulta?.[parametro.name];
    const descripcion = [parametro.description, valoresDe(parametro.schema)]
      .filter((texto): texto is string => Boolean(texto))
      .join(' · ');
    return valor === undefined
      ? { key: parametro.name, value: '', description: descripcion, disabled: true }
      : { key: parametro.name, value: valor, description: descripcion };
  });
  const cruda = (valores: Record<string, string>): string =>
    segmentos(ruta)
      .map((segmento) => (segmento.startsWith(':') ? encodeURIComponent(valores[segmento.slice(1)] ?? '') : segmento))
      .join('/');
  const habilitados = consulta
    .filter((parametro) => !('disabled' in parametro))
    .map((parametro) => `${encodeURIComponent(parametro.key)}=${encodeURIComponent(parametro.value)}`)
    .join('&');
  const raw = `{{base_url}}/${cruda(ejemplo.ruta ?? {})}${habilitados ? `?${habilitados}` : ''}`;
  return {
    name: `${operacion.summary ?? ruta} (${ruta})`,
    request: {
      method: 'GET',
      header: [{ key: 'Accept', value: 'application/json' }],
      url: {
        raw,
        host: ['{{base_url}}'],
        path: segmentos(ruta),
        query: consulta,
        variable: deRuta.map((parametro) => ({
          key: parametro.name,
          value: ejemplo.ruta?.[parametro.name] ?? '',
          description: [parametro.description, valoresDe(parametro.schema)].filter(Boolean).join(' · '),
        })),
      },
      description: [operacion.summary, operacion.description].filter(Boolean).join('\n\n'),
    },
    response: [],
  };
}

/** La colección entera como objeto; `JSON.stringify` la deja lista para importar. */
export function coleccionPostman(doc: OaDocument, ejemplos: Readonly<Record<string, EjemploDePeticion>> = EJEMPLOS_POSTMAN) {
  const items = Object.entries(doc.paths).flatMap(([ruta, metodos]) =>
    metodos.get ? [peticion(ruta, metodos.get, ejemplos[ruta] ?? {})] : [],
  );
  return {
    info: {
      name: doc.info.title,
      description: `${doc.info.description ?? ''}\n\nVersión de la API: ${doc.info.version}. Defina la variable \`llave\` con la llave de su cuenta (se crea en /cuenta); \`base_url\` ya apunta al sitio. Contrato completo: ${origenDe(doc)}/api/v1/openapi.json`.trim(),
      schema: POSTMAN_SCHEMA,
    },
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{llave}}', type: 'string' }] },
    variable: [
      { key: 'base_url', value: origenDe(doc), type: 'string' },
      { key: 'llave', value: '', type: 'string' },
    ],
    item: items,
  };
}
