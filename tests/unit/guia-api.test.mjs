/*
 * La guía descargable de la API: Markdown, PDF y colección de Postman.
 *
 * Pruebas puras (y un proceso hijo para las rutas, que cargan el compositor de
 * PDF): la guía contiene cada ruta del OpenAPI, cada parámetro, los precios y
 * los cupos de `plans.ts`; ningún ejemplo usa un valor que el contrato
 * rechace; la colección de Postman tiene una petición por ruta; el JSON-LD de
 * precios y la guía cuentan lo mismo; y nada parece una llave real ni un correo.
 *
 * Correr con: node --test tests/unit/guia-api.test.mjs
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { inflateSync } from 'node:zlib';
import { test } from 'node:test';

import { CATALOG_NAMES } from '../../src/lib/api-v1/catalogo.ts';
import './helpers/cargar.mjs';
import { ROOT, checkExample, comprobarEjemplos, fuenteDeRuta, read, routeFiles } from './helpers/ejemplos-v1.mjs';

// contrato.ts importa `@/lib/csv-seguro`: dinamico, tras registrar los ganchos de cargar.mjs.
const { API_KEY_PATTERN, DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, parseSeriesCode } = await import('../../src/lib/api-v1/contrato.ts');

const plans = await import('../../src/lib/plans.ts');
const guiaMod = await import('../../src/lib/api-v1/guia.ts');
const fuentes = await import('../../src/lib/api-v1/guia-fuentes.ts');
const postmanMod = await import('../../src/lib/api-v1/guia-postman.ts');
const textoPdf = await import('../../src/lib/api-v1/guia-pdf-texto.ts');
const contrato = await import('../../src/app/api/v1/openapi.json/route.ts');

const { PLANS, PRECIO_MENSUAL_BOB, bolivianos, miles, planesJsonLd, tablaDePrecios } = plans;
const { DESCARGAS, construirGuia, guiaMarkdown, etiquetaDeVersion, tamanoLegible, tipoDe, valoresDe } = guiaMod;
const { EJEMPLOS_POSTMAN, coleccionPostman } = postmanMod;

const doc = await contrato.GET().json();
const guia = construirGuia(doc);
const md = guiaMarkdown(guia);
const rutasDelContrato = Object.keys(doc.paths);
const conApi = PLANS.filter((plan) => plan.apiPorMes > 0);

/** El texto de una ruta en la guía: desde su título hasta el siguiente. */
function seccionDeRuta(ruta) {
  const inicio = md.indexOf(`### GET ${ruta}\n`);
  assert.ok(inicio >= 0, `la guía no tiene la ruta ${ruta}`);
  const fin = md.indexOf('\n### ', inicio + 1);
  const siguienteH2 = md.indexOf('\n## ', inicio + 1);
  const cortes = [fin, siguienteH2].filter((corte) => corte >= 0);
  return md.slice(inicio, cortes.length ? Math.min(...cortes) : undefined);
}

/* ------------------------------------------------------------- Markdown */

test('el Markdown tiene una sección por cada ruta del OpenAPI, y ninguna de más', () => {
  assert.ok(rutasDelContrato.length >= 9, 'el OpenAPI describe al menos las nueve rutas conocidas');
  const encabezados = [...md.matchAll(/^### GET (\S+)$/gmu)].map((uno) => uno[1]);
  assert.deepEqual(encabezados, rutasDelContrato);
  // Y el contrato describe las rutas que existen (la ruta del propio documento no se documenta).
  const reales = routeFiles().filter((ruta) => ruta !== '/api/v1/openapi.json');
  assert.deepEqual([...rutasDelContrato].sort(), [...reales].sort());
});

test('cada parámetro del contrato aparece en la sección de su ruta, con su descripción', () => {
  let revisados = 0;
  for (const [ruta, metodos] of Object.entries(doc.paths)) {
    const seccion = seccionDeRuta(ruta);
    for (const parametro of metodos.get.parameters ?? []) {
      assert.ok(seccion.includes(`| ${parametro.name} |`), `${ruta}: falta el parámetro ${parametro.name}`);
      const primeraFrase = (parametro.description ?? '').slice(0, 40).replace(/\|/gu, '\\|');
      assert.ok(seccion.includes(primeraFrase), `${ruta}: falta la descripción de ${parametro.name}`);
      revisados += 1;
    }
  }
  assert.ok(revisados > 20, `se revisaron ${revisados} parámetros`);
});

test('cada parámetro del OpenAPI lo lee de verdad el código de su ruta', () => {
  const comunes = new Set(['pageSize', 'cursor', 'formato']);
  for (const [ruta, metodos] of Object.entries(doc.paths)) {
    const archivo = `src/app${ruta.replace(/\{(\w+)\}/gu, '[$1]')}/route.ts`;
    const fuente = fuenteDeRuta(archivo);
    for (const parametro of metodos.get.parameters ?? []) {
      if (comunes.has(parametro.name) || parametro.in === 'path') continue;
      assert.match(fuente, new RegExp(`['"]${parametro.name}['"]`, 'u'), `${archivo} no lee «${parametro.name}»`);
    }
  }
});

test('los parámetros comunes (pageSize, cursor, formato) y el rango de pageSize son los del contrato', () => {
  for (const [nombre] of fuentes.PAGINA) assert.ok(md.includes(`| ${nombre} |`), nombre);
  assert.ok(md.includes(`de 1 a ${miles(MAX_PAGE_SIZE)}`));
  assert.ok(md.includes(`Por omisión, ${miles(DEFAULT_PAGE_SIZE)}`));
  const tamano = doc.paths['/api/v1/series'].get.parameters.find((parametro) => parametro.name === 'pageSize');
  assert.equal(tamano.schema.maximum, MAX_PAGE_SIZE);
  assert.equal(tamano.schema.default, DEFAULT_PAGE_SIZE);
});

test('los precios y los cupos de plans.ts están en la guía, y sin cifras que plans.ts no tenga', () => {
  for (const fila of tablaDePrecios()) {
    const nombre = PLANS.find((plan) => plan.code === fila.code).nombre;
    const linea = md.split('\n').find((texto) => texto.startsWith(`| ${nombre} | ${bolivianos(fila.mensual)} |`));
    assert.ok(linea, `la fila de precios de ${nombre}`);
    for (const monto of [fila.mensual, fila.anual, fila.ahorro]) assert.ok(linea.includes(bolivianos(monto)), `${nombre}: ${monto}`);
    assert.equal(fila.mensual, PRECIO_MENSUAL_BOB[fila.code]);
  }
  for (const plan of conApi) {
    const linea = md.split('\n').find((texto) => texto.startsWith(`| ${plan.nombre} | ${miles(plan.apiPorMes)} |`));
    assert.ok(linea, `la fila de cupos de ${plan.nombre}`);
    for (const cifra of [miles(plan.apiPorMes), miles(plan.apiPorMinuto), miles(plan.llaves)]) {
      assert.ok(linea.includes(`| ${cifra} |`), `${plan.nombre}: ${cifra}`);
    }
    assert.ok(linea.includes(fuentes.lugaresPorConsulta(plan.lugaresPorDescarga)), `${plan.nombre}: lugares`);
  }
  // El plan gratis no tiene API y la guía lo dice.
  assert.ok(md.includes('El plan Gratis no incluye API.'));
  assert.equal(PLANS.find((plan) => plan.code === 'gratis').apiPorMes, 0);
});

test('el JSON-LD de precios y la guía cuentan lo mismo', () => {
  const ld = planesJsonLd('https://datosbolivia.com');
  assert.equal(ld.itemListElement.length, 3);
  for (const item of ld.itemListElement) {
    const nombre = item.item.name.replace(/^Plan /u, '');
    const [mensual, anual] = item.item.offers;
    const linea = md.split('\n').find((texto) => texto.startsWith(`| ${nombre} | `) && texto.includes('Bs '));
    assert.ok(linea, `${nombre} no está en la tabla de precios de la guía`);
    assert.ok(linea.includes(`| ${bolivianos(mensual.price)} |`), `${nombre}: mensual ${mensual.price}`);
    assert.ok(linea.includes(`| ${bolivianos(anual.price)} |`), `${nombre}: anual ${anual.price}`);
    assert.equal(mensual.priceCurrency, 'BOB');
    assert.ok(md.includes('en bolivianos'));
  }
});

test('las descargas con plan salen de plans.ts', () => {
  for (const plan of PLANS) {
    const filas = plans.limitesDelPlan(plan);
    const archivo = filas.find((fila) => fila.rotulo === 'Filas por archivo').valor;
    const mapa = filas.find((fila) => fila.rotulo === 'Lugares por descarga del mapa').valor;
    assert.ok(md.includes(`| ${plan.nombre} | ${archivo} | ${mapa} |`), `descargas de ${plan.nombre}`);
  }
  assert.ok(md.includes(`hasta ${miles(plans.FREE_ROW_CAP)} filas`));
  assert.ok(md.includes('No existe una cuota mensual de descargas'));
});

test('solo Yape: ningún medio de pago más ni promesas de reembolso', () => {
  assert.ok(md.includes('El único medio de pago es Yape'));
  const prohibido =
    /transferencia|dep[oó]sito|cuenta bancaria|tarjeta de (?:cr[eé]dito|d[eé]bito)|stripe|paypal|efectivo|formas? de pago|PAGO_BANCO|\bglosa\b|reembolso|devoluci[oó]n|garant[ií]a de/iu;
  const linea = md.split('\n').findIndex((texto) => prohibido.test(texto));
  assert.equal(linea, -1, md.split('\n')[linea]);
  for (const ruta of ['src/lib/api-v1/guia.ts', 'src/lib/api-v1/guia-fuentes.ts', 'src/lib/api-v1/guia-postman.ts']) {
    assert.doesNotMatch(read(ruta), prohibido, ruta);
  }
});

test('los errores 400, 401, 402, 404, 405, 429 y 503 están, con cuándo cuentan', () => {
  for (const codigo of ['400', '401', '402', '404', '405', '429', '503']) {
    assert.ok(md.includes(`| ${codigo} | `), `falta el ${codigo}`);
  }
  assert.equal(fuentes.ERRORES.length, 7);
  assert.ok(md.includes('sí cuentan una consulta'), 'el 400 que se descubre al leer sí cuenta');
  assert.ok(md.includes('no cuentan cupo'), 'los errores de forma no cuentan');
});

test('los encabezados X-Cupo-*, el cursor, los catálogos y los términos están', () => {
  for (const nombre of ['X-Cupo-Limite', 'X-Cupo-Restante', 'X-Cupo-Reinicio', 'Retry-After', 'X-Siguiente']) {
    assert.ok(md.includes(`| ${nombre} |`), nombre);
  }
  assert.ok(md.includes('cursor='));
  for (const nombre of CATALOG_NAMES) assert.ok(md.includes(`/api/v1/catalogos/${nombre}`), nombre);
  assert.ok(md.includes('https://datosbolivia.com/terminos'));
  assert.ok(md.includes(`versión ${guia.version} de la API`));
});

test('el Markdown no deja huecos: ni undefined, ni NaN, ni objetos sin escribir', () => {
  assert.doesNotMatch(md, /undefined|NaN|\[object Object\]|\$\{/u);
  assert.ok(md.startsWith('# Guía de la API de DatosBolivia.com\n'));
  assert.ok(md.endsWith('\n') && !md.endsWith('\n\n'));
});

test('una celda con barra vertical o salto de línea no rompe la tabla', () => {
  const texto = guiaMarkdown({
    ...guia,
    datos: [],
    bloques: [{ t: 'tabla', columnas: ['A', 'B'], filas: [['a|b', 'c\nd']] }],
  });
  assert.ok(texto.includes('| a\\|b | c d |'));
});

/* -------------------------------------------------------------- ejemplos */

test('ningún ejemplo de la guía usa un valor que el contrato rechace', () => {
  const encontrados = comprobarEjemplos(md);
  assert.ok(encontrados.curls >= 3 && encontrados.python && encontrados.power, JSON.stringify(encontrados));
  assert.doesNotMatch(md, /familia=Farmacias/u);
  assert.doesNotMatch(md, /"familia": "Farmacias",/u);
  assert.match(md, /familia=FARMACIA/u);
});

test('la página y la guía comparten los ejemplos: la página los importa y no los repite', () => {
  const pagina = read('src/app/servicios/api/page.tsx');
  assert.match(pagina, /from '@\/lib\/api-v1\/guia-fuentes'/u);
  for (const constante of ['CURL', 'PYTHON', 'POWER_QUERY', 'ERRORES', 'ENCABEZADOS', 'PAGINA']) {
    assert.doesNotMatch(pagina, new RegExp(`const ${constante}\b`, 'u'), `la página define ${constante}`);
  }
  for (const ejemplo of [fuentes.CURL, fuentes.PYTHON, fuentes.POWER_QUERY, fuentes.USO, fuentes.LUGARES]) {
    assert.ok(md.includes(ejemplo), 'un ejemplo de la página falta en la guía');
  }
  for (const fila of fuentes.ERRORES) assert.ok(md.includes(`| ${fila.codigo} | ${fila.cuando} | ${fila.que} |`), fila.codigo);
  for (const [nombre, que] of [...fuentes.ENCABEZADOS, ...fuentes.PAGINA]) assert.ok(md.includes(`| ${nombre} | ${que} |`), nombre);
});

test('ninguna cadena de la guía parece una llave real ni un correo', () => {
  const texto = `${md}\n${JSON.stringify(coleccionPostman(doc))}`;
  assert.doesNotMatch(texto, /obs_live_[A-Za-z0-9_-]{43}/u);
  assert.equal(API_KEY_PATTERN.test(fuentes.LLAVE), false, 'el marcador de llave no tiene la forma de una llave');
  assert.doesNotMatch(texto, /[\w.+-]+@[\w-]+\.[\w.-]+/u, 'hay algo con forma de correo');
  // Cada Bearer lleva el marcador o la variable de Postman, nunca otra cosa.
  for (const [, valor] of texto.matchAll(/Bearer ([^\s"\\]+)/gu)) {
    assert.ok([fuentes.LLAVE, '{{llave}}', 'obs_live_…'].includes(valor) || /^obs_live_…/u.test(valor), `Bearer ${valor}`);
  }
  for (const [, texto2] of md.matchAll(/obs_live_(\S+)/gu)) assert.ok(texto2.length < 43, texto2);
});

/* ---------------------------------------------------------------- Postman */

test('la colección de Postman tiene una petición por ruta, con variables y Bearer', () => {
  const coleccion = JSON.parse(JSON.stringify(coleccionPostman(doc)));
  assert.equal(coleccion.info.schema, 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json');
  assert.equal(coleccion.item.length, rutasDelContrato.length);
  assert.deepEqual(
    coleccion.item.map((item) => `/${item.request.url.path.join('/').replace(/:(\w+)/gu, '{$1}')}`),
    rutasDelContrato,
  );
  const nombres = coleccion.item.map((item) => item.name);
  assert.equal(new Set(nombres).size, nombres.length, 'nombres repetidos');
  assert.deepEqual(coleccion.variable.map((variable) => variable.key), ['base_url', 'llave']);
  assert.equal(coleccion.variable[0].value, 'https://datosbolivia.com');
  assert.equal(coleccion.variable[1].value, '', 'la colección no lleva ninguna llave');
  assert.deepEqual(coleccion.auth, { type: 'bearer', bearer: [{ key: 'token', value: '{{llave}}', type: 'string' }] });
  for (const item of coleccion.item) {
    assert.equal(item.request.method, 'GET');
    assert.ok(item.request.url.raw.startsWith('{{base_url}}/api/v1'), item.request.url.raw);
    assert.deepEqual(item.request.url.host, ['{{base_url}}']);
  }
});

test('cada ruta del contrato tiene su ejemplo de Postman, y solo esas', () => {
  assert.deepEqual(Object.keys(EJEMPLOS_POSTMAN).sort(), [...rutasDelContrato].sort());
});

test('los parámetros habilitados de Postman son valores que el contrato admite', () => {
  const coleccion = coleccionPostman(doc);
  let habilitados = 0;
  for (const item of coleccion.item) {
    const consulta = item.request.url.query.filter((parametro) => !parametro.disabled);
    const variables = Object.fromEntries(item.request.url.variable.map((variable) => [variable.key, variable.value]));
    for (const variable of item.request.url.variable) assert.notEqual(variable.value, '', `${item.name}: ${variable.key} sin valor`);
    const segmentos = item.request.url.path.slice(2).map((segmento) => (segmento.startsWith(':') ? variables[segmento.slice(1)] : segmento));
    const ruta = segmentos.join('/');
    const query = consulta.map((parametro) => `${encodeURIComponent(parametro.key)}=${encodeURIComponent(parametro.value)}`).join('&');
    checkExample(ruta, query);
    habilitados += consulta.length;
    // Los deshabilitados existen en el contrato y no llevan valor inventado.
    for (const parametro of item.request.url.query.filter((uno) => uno.disabled)) assert.equal(parametro.value, '');
    // La dirección cruda trae exactamente los parámetros habilitados.
    assert.equal(item.request.url.raw.includes('?'), consulta.length > 0, item.name);
  }
  assert.ok(habilitados >= 12, `${habilitados} parámetros de ejemplo`);
  const serie = coleccion.item.find((item) => item.request.url.path.includes(':codigo'));
  assert.ok(parseSeriesCode(serie.request.url.variable[0].value), 'el código de serie del ejemplo');
  const catalogo = coleccion.item.find((item) => item.request.url.path.includes(':nombre'));
  assert.ok(CATALOG_NAMES.includes(catalogo.request.url.variable[0].value));
});

test('una ruta nueva sin ejemplo sale en la colección sin parámetros habilitados', () => {
  const ampliado = structuredClone(doc);
  ampliado.paths['/api/v1/nueva'] = { get: { summary: 'Nueva', parameters: [{ name: 'x', in: 'query', schema: { type: 'string' } }], responses: {} } };
  const item = coleccionPostman(ampliado).item.at(-1);
  assert.equal(item.request.url.query[0].disabled, true);
  assert.equal(item.request.url.raw, '{{base_url}}/api/v1/nueva');
});

/* --------------------------------------------------------------- utilidades */

test('tipoDe y valoresDe dicen los tipos y los valores admitidos en palabras', () => {
  assert.equal(tipoDe({ type: ['string', 'null'] }), 'texto o null');
  assert.equal(tipoDe({ type: 'integer' }), 'entero');
  assert.equal(tipoDe({ type: 'string', format: 'date' }), 'fecha (AAAA-MM-DD)');
  assert.equal(
    valoresDe({ type: 'integer', minimum: 1, maximum: 5000, default: 1000 }),
    'entero; de 1 a 5.000; por omisión: 1000',
  );
  assert.equal(valoresDe({ type: 'string', enum: ['json', 'csv'], default: 'json' }), 'texto; uno de: json, csv; por omisión: json');
  assert.equal(valoresDe({ type: 'string', maxLength: 120 }), 'texto; hasta 120 caracteres');
  assert.equal(valoresDe(undefined), '');
});

test('la versión sale del OpenAPI y la compilación solo si el despliegue la declara', () => {
  assert.equal(guia.version, doc.info.version);
  assert.equal(etiquetaDeVersion('1.0.0'), 'Versión 1.0.0');
  assert.equal(etiquetaDeVersion('1.0.0', null), 'Versión 1.0.0');
  assert.equal(etiquetaDeVersion('1.0.0', 'no es un commit'), 'Versión 1.0.0');
  assert.equal(etiquetaDeVersion('1.0.0', 'ABCDEF0123456789'), 'Versión 1.0.0 · compilación abcdef0');
  // Ninguna fecha escrita a mano en los textos de la guía.
  assert.doesNotMatch(read('src/lib/api-v1/guia.ts'), /new Date\(|Date\.now\(/u);
});

test('la compilación que muestra la página llega del Dockerfile: ARG y ENV de SOURCE_COMMIT antes del build', () => {
  // La página se prerenderiza en `npm run build`: lo que no esté declarado ahí, la guía no lo ve (era código muerto).
  const dockerfile = read('Dockerfile');
  const arg = dockerfile.search(/^ARG SOURCE_COMMIT=""\s*$/mu);
  const env = dockerfile.search(/^ENV SOURCE_COMMIT=\$SOURCE_COMMIT\s*$/mu);
  const build = dockerfile.search(/npm run build/u);
  assert.ok(arg >= 0 && env > arg && build > env, 'ARG, ENV y luego el build');
  // Vacío o con basura, la etiqueta no inventa una compilación.
  assert.equal(etiquetaDeVersion('1.0.0', ''), 'Versión 1.0.0');
  assert.equal(etiquetaDeVersion('1.0.0', undefined), 'Versión 1.0.0');
  assert.equal(etiquetaDeVersion('1.0.0', '9f2c1ab3d4e5f60718293a4b5c6d7e8f90a1b2c3'), 'Versión 1.0.0 · compilación 9f2c1ab');
});

test('tamanoLegible escribe bytes, KB y MB con coma decimal', () => {
  assert.equal(tamanoLegible(900), '900 B');
  assert.equal(tamanoLegible(2048), '2,0 KB');
  assert.equal(tamanoLegible(36_000), '35 KB');
  assert.equal(tamanoLegible(1_572_864), '1,5 MB');
});

test('las cuatro descargas apuntan a rutas que existen, públicas y fuera de /api/v1', () => {
  assert.deepEqual(DESCARGAS.map((descarga) => descarga.id), ['pdf', 'markdown', 'openapi', 'postman']);
  for (const descarga of DESCARGAS) {
    assert.match(descarga.ruta, /^\//u);
    assert.ok(descarga.contentType.length > 0 && descarga.formato.length > 0 && descarga.para.length > 0);
    const carpeta = `src/app${descarga.ruta}/route.ts`;
    assert.doesNotThrow(() => read(carpeta), `no existe ${carpeta}`);
  }
  assert.equal(new Set(DESCARGAS.map((descarga) => descarga.archivo)).size, 4);
  assert.equal(DESCARGAS[1].archivo, 'guia-api-datosbolivia.md');
});

test('las rutas de la guía no pasan por authorize ni cuentan cupo, y el comodín de la API no las captura', () => {
  for (const ruta of ['guia.md', 'guia.pdf', 'postman.json']) {
    const fuente = read(`src/app/servicios/api/${ruta}/route.ts`);
    assert.doesNotMatch(fuente, /from '@\/lib\/api-v1\/(?:auth|responder|limites|errores|series|bcb)'|serve\(|callCore/u, ruta);
    assert.match(fuente, /export async function GET/u);
    assert.doesNotMatch(fuente, /export (?:async )?function (?:POST|PUT|PATCH|DELETE)/u);
  }
  // Ni los módulos que las componen tocan la cuenta, el núcleo o la base.
  for (const modulo of ['guia', 'guia-fuentes', 'guia-pdf', 'guia-postman', 'guia-documentos']) {
    assert.doesNotMatch(
      read(`src/lib/api-v1/${modulo}.ts`),
      /from '@\/lib\/api-v1\/(?:auth|responder|limites|errores|series|bcb)'|callCore|cuenta\/servidor|from 'pg'|server-only/u,
      modulo,
    );
  }
  // `[[...ruta]]` vive dentro de /api/v1: la guía está en /servicios/api.
  assert.ok(routeFiles().every((ruta) => ruta.startsWith('/api/v1')));
  for (const descarga of DESCARGAS.filter((uno) => uno.id !== 'openapi')) assert.ok(descarga.ruta.startsWith('/servicios/api/'));
});

test('la página /servicios/api tiene el bloque «Descargar la guía» con los cuatro enlaces accesibles', () => {
  const pagina = read('src/app/servicios/api/page.tsx');
  assert.match(pagina, /id="guia"/u);
  assert.match(pagina, /Descargar la guía/u);
  assert.match(pagina, /href="#guia"/u);
  assert.match(pagina, /descargasDeLaPagina\(\)/u);
  // Enlaces nativos (se alcanzan con el teclado), con el nombre de archivo y el formato y tamaño a la vista.
  assert.match(pagina, /<a className=\{api\.descarga\} href=\{descarga\.ruta\} download=\{descarga\.archivo\}>/u);
  assert.match(pagina, /descarga\.formato/u);
  assert.match(pagina, /descarga\.tamano/u);
  assert.match(read('src/app/servicios/api/api.module.css'), /\.descarga:focus-visible/u);
  // La fecha de la versión sale del contrato o del despliegue, no de un reloj.
  assert.doesNotMatch(pagina, /new Date\(/u);
});

/* ---------------------------------------------------------------- el PDF */

/** Un PDF por dentro: cabecera, objetos, tabla de referencias y páginas. */
function leerPdf(bytes) {
  const texto = Buffer.from(bytes).toString('latin1');
  assert.ok(texto.startsWith('%PDF-1.4\n'), 'cabecera');
  assert.ok(texto.trimEnd().endsWith('%%EOF'), 'fin de archivo');
  const inicio = Number(/startxref\n(\d+)\n%%EOF\s*$/u.exec(texto)?.[1]);
  assert.equal(texto.slice(inicio, inicio + 4), 'xref', 'startxref apunta a la tabla');
  const tabla = /xref\n0 (\d+)\n/u.exec(texto.slice(inicio));
  const cuenta = Number(tabla[1]);
  const posiciones = [...texto.slice(inicio).matchAll(/^(\d{10}) 00000 n $/gmu)].map((uno) => Number(uno[1]));
  assert.equal(posiciones.length, cuenta - 1, 'una posición por objeto');
  posiciones.forEach((posicion, indice) => {
    assert.ok(texto.startsWith(`${indice + 1} 0 obj\n`, posicion), `el objeto ${indice + 1} está donde dice la tabla`);
  });
  const paginas = Number(/\/Type \/Pages \/Kids \[[^\]]*\] \/Count (\d+)/u.exec(texto)?.[1]);
  assert.equal([...texto.matchAll(/\/Type \/Page \/Parent/gu)].length, paginas);
  return { texto, paginas, objetos: cuenta - 1 };
}

test('el PDF es un PDF válido, de varias hojas, con el membrete y por debajo de un megabyte', () => {
  const bytes = Buffer.from(respuestas['guia.pdf'].base64, 'base64');
  assert.ok(bytes.byteLength > 20_000 && bytes.byteLength < 1_000_000, `${bytes.byteLength} bytes`);
  const pdf = leerPdf(bytes);
  assert.ok(pdf.paginas >= 8, `${pdf.paginas} páginas`);
  // El texto de las páginas va comprimido: se descomprime cada flujo y se busca lo que debe decir.
  const flujos = [...pdf.texto.matchAll(/stream\n([\s\S]*?)\nendstream/gu)].map((uno) => {
    try {
      return inflateSync(Buffer.from(uno[1], 'latin1')).toString('latin1');
    } catch {
      return '';
    }
  });
  const contenido = flujos.join('\n');
  assert.ok(flujos.length > pdf.paginas, 'un flujo por página y los del papel');
  // Folio «Página n de N» en cada hoja: el texto viaja en hexadecimal dentro de <...> Tj.
  const visible = [...contenido.matchAll(/<([0-9a-f]+)> Tj/gu)].map((uno) => Buffer.from(uno[1], 'hex').toString('latin1')).join('');
  for (let pagina = 1; pagina <= pdf.paginas; pagina += 1) {
    assert.ok(visible.includes(`Página ${pagina} de ${pdf.paginas}`), `folio ${pagina}`);
  }
  assert.ok(visible.includes('Guía de la API de DatosBolivia.com'));
  assert.ok(visible.includes('Versión'));
  assert.ok(visible.includes('DatosBolivia'));
  // Los precios y las rutas de la guía están en el PDF.
  for (const fila of tablaDePrecios()) assert.ok(visible.includes(bolivianos(fila.mensual)), `Bs ${fila.mensual}`);
  for (const ruta of rutasDelContrato) assert.ok(visible.includes(`GET ${ruta}`), ruta);
  assert.doesNotMatch(visible, /obs_live_[A-Za-z0-9_-]{43}/u);
});

test('paraPapel y anchos: sin comillas de código y con columnas que suman uno', () => {
  assert.equal(textoPdf.paraPapel('`a` ≈ Bs 417'), 'a aprox.  Bs 417');
  const columnas = ['Parámetro', 'En', 'Obligatorio', 'Valores admitidos', 'Qué hace'];
  const filas = [['pageSize', 'consulta', 'no', 'entero; de 1 a 5.000', 'Filas por página '.repeat(8)]];
  const fracciones = textoPdf.anchos(columnas, filas);
  assert.ok(Math.abs(fracciones.reduce((suma, fraccion) => suma + fraccion, 0) - 1) < 1e-9);
  assert.ok(fracciones.every((fraccion) => fraccion > 0.05));
  assert.ok(fracciones[1] >= (8 * 3.9 + 10) / 463 - 1e-9, '«consulta» cabe en una línea');
  assert.deepEqual(textoPdf.partirCodigo('abc', 10), ['abc']);
  assert.deepEqual(textoPdf.partirCodigo('a'.repeat(25), 10), [
    'a'.repeat(10),
    `    ${'a'.repeat(6)}`,
    `    ${'a'.repeat(6)}`,
    `    ${'a'.repeat(3)}`,
  ]);
});

/* ------------------------------------------------------------- las rutas */

const hijo = spawnSync(
  process.execPath,
  ['--experimental-transform-types', '--no-warnings', 'tests/unit/helpers/guia-hijo.mjs'],
  { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
);
const respuestas = hijo.status === 0 ? JSON.parse(hijo.stdout) : null;

test('las rutas responden con el tipo, el nombre de archivo, UTF-8 y la caché corta que se pidió', () => {
  assert.equal(hijo.status, 0, hijo.stderr);
  const esperado = {
    'guia.md': ['text/markdown; charset=utf-8', 'guia-api-datosbolivia.md'],
    'guia.pdf': ['application/pdf', 'guia-api-datosbolivia.pdf'],
    'postman.json': ['application/json; charset=utf-8', 'datosbolivia-api.postman_collection.json'],
  };
  for (const [ruta, [tipo, archivo]] of Object.entries(esperado)) {
    const respuesta = respuestas[ruta];
    const cuerpo = Buffer.from(respuesta.base64, 'base64');
    assert.equal(respuesta.status, 200, ruta);
    assert.equal(respuesta.headers['content-type'], tipo, ruta);
    assert.equal(respuesta.headers['content-disposition'], `attachment; filename="${archivo}"`, ruta);
    assert.equal(respuesta.headers['content-length'], String(cuerpo.length), `${ruta}: Content-Length`);
    assert.match(respuesta.headers['cache-control'], /^public, max-age=\d+, s-maxage=(\d+)$/u, ruta);
    const segundos = Number(/s-maxage=(\d+)/u.exec(respuesta.headers['cache-control'])[1]);
    assert.ok(segundos > 0 && segundos <= 600, `${ruta}: s-maxage corto (${segundos})`);
    assert.equal(respuesta.headers['x-content-type-options'], 'nosniff', ruta);
    assert.ok(!('set-cookie' in respuesta.headers) && !('authorization' in respuesta.headers), ruta);
    assert.ok(cuerpo.length < 1_000_000, `${ruta}: ${cuerpo.length} bytes`);
  }
});

test('lo que entregan las rutas es lo de la guía: Markdown idéntico, PDF válido, Postman que parsea', () => {
  const markdown = Buffer.from(respuestas['guia.md'].base64, 'base64').toString('utf8');
  assert.equal(markdown, md);
  assert.ok(markdown.includes('«Crear llave»'), 'las tildes y las comillas latinas sobreviven al UTF-8');
  const pdf = leerPdf(Buffer.from(respuestas['guia.pdf'].base64, 'base64'));
  assert.ok(pdf.paginas >= 8);
  const coleccion = JSON.parse(Buffer.from(respuestas['postman.json'].base64, 'base64').toString('utf8'));
  assert.deepEqual(coleccion, JSON.parse(JSON.stringify(coleccionPostman(doc))));
});

/* ----------------------------------------------- el camino de fallo -------- */

const hijoFallo = spawnSync(
  process.execPath,
  ['--experimental-transform-types', '--no-warnings', 'tests/unit/helpers/guia-hijo-fallo.mjs'],
  { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
);
const fallo = hijoFallo.status === 0 ? JSON.parse(hijoFallo.stdout) : null;

test('con el contrato caído, las tres rutas responden 503 en texto plano y sin caché', () => {
  assert.equal(hijoFallo.status, 0, hijoFallo.stderr);
  for (const ruta of ['guia.md', 'guia.pdf', 'postman.json']) {
    const respuesta = fallo.caidas[ruta];
    assert.equal(respuesta.status, 503, ruta);
    assert.equal(respuesta.headers['content-type'], 'text/plain; charset=utf-8', ruta);
    assert.equal(respuesta.headers['cache-control'], 'no-store', ruta);
    assert.ok(!('content-disposition' in respuesta.headers), `${ruta}: un error no se baja como archivo`);
    assert.match(respuesta.texto, /^No fue posible generar la (guía|colección)\. Intentar de nuevo en unos minutos\.\n$/u, ruta);
    // Sin el detalle interno: ni la pila ni el mensaje del fallo.
    assert.doesNotMatch(respuesta.texto, /contrato no disponible|Error|at /u, ruta);
  }
});

test('un fallo al componer no se queda en la memoria: cada pedido lo intenta de nuevo y el siguiente que puede, responde', () => {
  // Cada una de las tres rutas caídas volvió a leer el contrato (no reutilizó el fallo).
  assert.equal(fallo.lecturasTrasLasCaidas, 3);
  assert.equal(fallo.recuperada.status, 200);
  assert.equal(fallo.recuperada.headers['content-type'], 'text/markdown; charset=utf-8');
  assert.equal(fallo.recuperada.bytes, Buffer.byteLength(md, 'utf8'));
  // Ya compuesta se queda en la memoria: ni la página ni otra ruta vuelven a leer el contrato.
  // Tres rutas caídas + el bloque de la página caído + la composición que sí salió; la página recuperada no lee más.
  assert.equal(fallo.lecturasTrasRecuperar, fallo.lecturasTrasLasCaidas + 1 + 1);
  assert.equal(fallo.otraVez.status, 200, 'el PDF sale de la memoria aunque el contrato vuelva a fallar');
  assert.equal(fallo.lecturasFinales, fallo.lecturasTrasRecuperar, 'la guía en memoria no relee el contrato');
  assert.ok(fallo.errores >= 4, 'cada fallo queda en el registro del servidor');
});

test('el bloque «Descargar la guía» sin la guía: los cuatro enlaces salen igual, sin tamaño ni versión', () => {
  assert.equal(fallo.paginaCaida.version, null);
  assert.deepEqual(fallo.paginaCaida.descargas.map((descarga) => descarga.id), ['pdf', 'markdown', 'openapi', 'postman']);
  for (const descarga of fallo.paginaCaida.descargas) {
    assert.equal(descarga.tamano, null, descarga.id);
    assert.match(descarga.ruta, /^\//u, descarga.id);
    assert.ok(descarga.archivo && descarga.formato, descarga.id);
  }
  // Recuperada, la misma página ya trae versión y tamaños.
  assert.equal(fallo.paginaRecuperada.version, 'Versión 1.0.0');
  for (const descarga of fallo.paginaRecuperada.descargas) assert.match(descarga.tamano, /^\d+(,\d)? (B|KB|MB)$/u, descarga.id);
});
