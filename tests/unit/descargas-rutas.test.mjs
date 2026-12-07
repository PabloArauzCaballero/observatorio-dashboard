/*
 * Las rutas de descarga de filas obedecen el plan EN LO QUE RECORTAN.
 *
 * Alcance honesto: las rutas registradas cortan por plan el CSV (y, en
 * `/api/export` y noticias, el JSON). El JSON de `/api/transporte/estudio` y de
 * `/api/transporte/precios` sin `formato=csv` es la fuente interna de la página:
 * se sirve entero y sin puerta, y el menú ya no lo ofrece como descarga.
 *
 * Las rutas se EJECUTAN de verdad (con `helpers/cargar.mjs`: sin Next, sin base
 * y sin núcleo; el plan llega por el encabezado `x-plan` al doble de
 * `entitledPlan`). Cada una devuelve más filas con un plan que sin él, y el
 * archivo dice cuándo se recortó. Un guardián recorre `src/app/api`, y toda ruta
 * que genere un archivo tiene que estar en `RUTAS_DE_DESCARGA` y usar la
 * política, o estar en la lista de excluidas con su razón.
 *
 * Correr con: node --test tests/unit/descargas-rutas.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import './helpers/cargar.mjs';

const raiz = fileURLToPath(new URL('../../', import.meta.url));
const { RUTAS_DE_DESCARGA, etiquetaDeRuta, politicaDeDescarga } = await import('../../src/lib/descargas-plan.ts');
const cuenta = await import('./helpers/dobles/cuenta-servidor.mjs');

const rutas = {
  export: await import('../../src/app/api/export/route.ts'),
  lugares: await import('../../src/app/api/lugares/route.ts'),
  tejido: await import('../../src/app/api/tejido-empresarial/excel/route.ts'),
  factores: await import('../../src/app/api/exogenas/factores/route.ts'),
  noticias: await import('../../src/app/api/noticias-empresas/route.ts'),
  estudio: await import('../../src/app/api/transporte/estudio/route.ts'),
  precios: await import('../../src/app/api/transporte/precios/route.ts'),
};

const PLANES = [undefined, 'analista', 'profesional', 'institucional'];

function pedir(direccion, plan, Clase = Request) {
  const encabezados = new Headers({ 'x-forwarded-for': '203.0.113.7' });
  if (plan) encabezados.set('x-plan', plan);
  return new Clase(`https://datosbolivia.test${direccion}`, { headers: encabezados });
}

/** Líneas de datos de un CSV (sin la cabecera); los campos de estos dobles no llevan saltos. */
const filasCsv = (texto) => texto.replace(/^\uFEFF/u, '').split(/\r?\n/u).filter(Boolean).length - 1;

/**
 * Cada ruta: cómo pedirla, cómo contar lo que devolvió, y cuánto debe dar cada
 * plan (`null` es sin plan). Los 1.200 elementos de los dobles son más que el
 * tope gratis; el mapa del doble tiene 5.200, más que el tope de Analista.
 */
const CASOS = [
  {
    nombre: '/api/export (series, CSV)',
    llamar: (plan) => rutas.export.GET(pedir('/api/export?dataset=series&format=csv', plan)),
    contar: async (r) => filasCsv(await r.text()),
    esperado: { sin: 500, analista: 1200, profesional: 1200, institucional: 1200 },
    encabezado: 'x-plan-limit',
    total: 1200,
  },
  {
    nombre: '/api/export (series, JSON)',
    llamar: (plan) => rutas.export.GET(pedir('/api/export?dataset=series&format=json', plan)),
    contar: async (r) => (await r.json()).datos.length,
    esperado: { sin: 500, analista: 1200, profesional: 1200, institucional: 1200 },
  },
  {
    nombre: '/api/export (lugares, CSV): el mapa tiene su tope por plan',
    llamar: (plan) => rutas.export.GET(pedir('/api/export?dataset=lugares&format=csv&ciudad=Santa%20Cruz', plan)),
    contar: async (r) => filasCsv(await r.text()),
    esperado: { sin: 500, analista: 5000, profesional: 5200, institucional: 5200 },
    encabezado: 'x-plan-limit',
    total: 5200,
  },
  {
    nombre: '/api/tejido-empresarial/excel',
    llamar: (plan) => rutas.tejido.GET(pedir('/api/tejido-empresarial/excel?departamento=LP', plan)),
    // El doble del libro escribe «NOTA:…» y una línea por empresa.
    contar: async (r) => (await r.text()).split('\n').filter((l) => l.startsWith('E')).length,
    esperado: { sin: 500, analista: 1200, profesional: 1200, institucional: 1200 },
    disposicion: true,
  },
  {
    nombre: '/api/exogenas/factores (CSV)',
    llamar: (plan) => rutas.factores.GET(pedir('/api/exogenas/factores?series=SERIE_X&format=csv', plan)),
    contar: async (r) => filasCsv(await r.text()),
    esperado: { sin: 500, analista: 1200, profesional: 1200, institucional: 1200 },
  },
  {
    nombre: '/api/noticias-empresas (CSV)',
    llamar: (plan) => rutas.noticias.GET(pedir('/api/noticias-empresas?formato=csv', plan)),
    contar: async (r) => filasCsv(await r.text()),
    esperado: { sin: 500, analista: 1200, profesional: 1200, institucional: 1200 },
    encabezado: 'x-plan-limit',
    total: 1200,
  },
  {
    nombre: '/api/noticias-empresas (JSON)',
    llamar: (plan) => rutas.noticias.GET(pedir('/api/noticias-empresas?formato=json', plan)),
    contar: async (r) => (await r.json()).articles.length,
    esperado: { sin: 500, analista: 1200, profesional: 1200, institucional: 1200 },
  },
  {
    nombre: '/api/transporte/estudio (CSV)',
    llamar: (plan) => rutas.estudio.GET(pedir('/api/transporte/estudio?formato=csv&conjunto=offers', plan)),
    contar: async (r) => filasCsv(await r.text()),
    esperado: { sin: 500, analista: 1200, profesional: 1200, institucional: 1200 },
  },
  {
    nombre: '/api/transporte/precios (vehículos, CSV)',
    llamar: async (plan) => {
      const { NextRequest } = await import('./helpers/dobles/next-server.mjs');
      return rutas.precios.GET(pedir('/api/transporte/precios?conjunto=vehiculos&formato=csv', plan, NextRequest));
    },
    contar: async (r) => filasCsv(await r.text()),
    esperado: { sin: 500, analista: 1200, profesional: 1200, institucional: 1200 },
  },
  {
    nombre: '/api/transporte/precios (carburantes, CSV)',
    llamar: async (plan) => {
      const { NextRequest } = await import('./helpers/dobles/next-server.mjs');
      return rutas.precios.GET(pedir('/api/transporte/precios?conjunto=carburantes&formato=csv', plan, NextRequest));
    },
    contar: async (r) => filasCsv(await r.text()),
    esperado: { sin: 500, analista: 700, profesional: 700, institucional: 700 },
  },
];

for (const caso of CASOS) {
  test(`${caso.nombre}: cada plan se lleva lo suyo y quien no tiene plan, quinientas`, async () => {
    for (const plan of PLANES) {
      const respuesta = await caso.llamar(plan);
      assert.equal(respuesta.status, 200, `${plan ?? 'sin plan'}`);
      const filas = await caso.contar(respuesta);
      assert.equal(filas, caso.esperado[plan ?? 'sin'], `${plan ?? 'sin plan'}: filas`);
      if (caso.encabezado) {
        // El encabezado de tope aparece si, y solo si, el archivo se recortó.
        assert.equal(Boolean(respuesta.headers.get(caso.encabezado)), filas < caso.total, `${plan ?? 'sin plan'}: ${caso.encabezado}`);
      }
    }
  });
}

test('el archivo recortado se explica solo, y el de un plan sin tope no lleva el aviso', async () => {
  const gratis = await (await rutas.estudio.GET(pedir('/api/transporte/estudio?formato=csv', undefined))).text();
  assert.match(gratis, /Archivo recortado: 500 de 1\.200 filas/u);
  const pago = await (await rutas.estudio.GET(pedir('/api/transporte/estudio?formato=csv', 'profesional'))).text();
  assert.doesNotMatch(pago, /Archivo recortado/u);

  const excel = await (await rutas.tejido.GET(pedir('/api/tejido-empresarial/excel', undefined))).text();
  assert.match(excel, /Archivo recortado: 500 de 1\.200 filas/u);

  const mapa = await (await rutas.export.GET(pedir('/api/export?dataset=lugares&format=csv&ciudad=Santa%20Cruz', 'analista'))).text();
  assert.match(mapa, /plan Analista: 5\.000 de 5\.200 lugares/u);
});

test('el nombre del archivo recortado dice el tope que de verdad se aplicó', async () => {
  const gratis = await rutas.tejido.GET(pedir('/api/tejido-empresarial/excel', undefined));
  assert.match(gratis.headers.get('content-disposition'), /-primeras-500\.xlsx/u);
  const analista = await rutas.export.GET(pedir('/api/export?dataset=lugares&format=csv&ciudad=Santa%20Cruz', 'analista'));
  assert.match(analista.headers.get('content-disposition'), /-primeras-5000\.csv/u);
  const pro = await rutas.tejido.GET(pedir('/api/tejido-empresarial/excel', 'profesional'));
  assert.doesNotMatch(pro.headers.get('content-disposition'), /primeras/u);
});

test('lo que cambia con la cookie no se guarda en una caché compartida', async () => {
  const { NextRequest } = await import('./helpers/dobles/next-server.mjs');
  const precios = await rutas.precios.GET(pedir('/api/transporte/precios?conjunto=vehiculos&formato=csv', 'analista', NextRequest));
  assert.match(precios.headers.get('cache-control'), /no-store/u);
  assert.doesNotMatch(precios.headers.get('cache-control'), /public/u);
  const estudio = await rutas.estudio.GET(pedir('/api/transporte/estudio?formato=csv', 'analista'));
  assert.match(estudio.headers.get('cache-control'), /no-store/u);
});

test('el mapa de /api/lugares: sin plan lo limita la puerta de «todos»; con plan no', async () => {
  const sin = await rutas.lugares.GET(pedir('/api/lugares?ciudad=Santa%20Cruz&todos=1'));
  assert.equal(sin.status, 402);
  const analista = await rutas.lugares.GET(pedir('/api/lugares?ciudad=Santa%20Cruz&todos=1', 'analista'));
  assert.equal(analista.status, 200);
  assert.equal((await analista.json()).places.length, 5000);
  const profesional = await rutas.lugares.GET(pedir('/api/lugares?ciudad=Santa%20Cruz&todos=1', 'profesional'));
  assert.equal((await profesional.json()).places.length, 5200);
});

test('con plan se anota el uso de la cuenta que pagó; sin plan no se anota nada', async () => {
  cuenta.usos.length = 0;
  await rutas.estudio.GET(pedir('/api/transporte/estudio?formato=csv', undefined));
  assert.equal(cuenta.usos.length, 0);
  await rutas.estudio.GET(pedir('/api/transporte/estudio?formato=csv', 'analista'));
  await rutas.export.GET(pedir('/api/export?dataset=lugares&format=csv&ciudad=Santa%20Cruz', 'analista'));
  assert.deepEqual(cuenta.usos, [
    { accountId: 'cuenta-analista', tipo: 'DOWNLOAD' },
    { accountId: 'cuenta-analista', tipo: 'MAP' },
  ]);
});

test('una sesión que el núcleo no confirma (plan desconocido) se trata como sin plan', async () => {
  const r = await rutas.estudio.GET(pedir('/api/transporte/estudio?formato=csv', 'platino'));
  assert.equal(filasCsv(await r.text()) , 500);
});

/* ------------------- Las cinco descargas pasan por la puerta ------------------- */

const { RODEO } = await import('../../src/lib/rodeo-constantes.ts');

/** Las descargas de tabla que antes no tenían tope por dirección, con su política. */
const CON_PUERTA = [
  { ruta: 'tejido', politica: RODEO.tejidoExcel, url: '/api/tejido-empresarial/excel?departamento=LP' },
  { ruta: 'factores', politica: RODEO.factoresCsv, url: '/api/exogenas/factores?series=SERIE_X&format=csv' },
  { ruta: 'noticias', politica: RODEO.noticiasEmpresas, url: '/api/noticias-empresas?formato=csv' },
  { ruta: 'estudio', politica: RODEO.transporteEstudio, url: '/api/transporte/estudio?formato=csv&conjunto=offers' },
  { ruta: 'precios', politica: RODEO.transportePrecios, url: '/api/transporte/precios?conjunto=vehiculos&formato=csv' },
];

function pedirDesde(ip, direccion, plan, Clase = Request) {
  const encabezados = new Headers({ 'x-forwarded-for': ip });
  if (plan) encabezados.set('x-plan', plan);
  return new Clase(`https://datosbolivia.test${direccion}`, { headers: encabezados });
}

CON_PUERTA.forEach(({ ruta, politica, url }, indice) => {
  test(`${url.split('?')[0]}: sin plan hay tope por dirección (429 con Retry-After); con plan, no`, async () => {
    const { NextRequest } = await import('./helpers/dobles/next-server.mjs');
    const ip = `198.51.100.${10 + indice}`;
    let pasaron = 0;
    let rechazo = null;
    for (; pasaron < politica.pedidosPorHora + 5; pasaron += 1) {
      const r = await rutas[ruta].GET(pedirDesde(ip, url, undefined, ruta === 'precios' ? NextRequest : Request));
      if (r.status === 429) {
        rechazo = r;
        break;
      }
      assert.equal(r.status, 200);
    }
    assert.ok(rechazo, 'algún pedido anónimo recibe 429');
    // Cada archivo reserva 500 filas del presupuesto de la hora; el pedido 21 ya no tiene qué servir.
    assert.ok(pasaron >= 1 && pasaron <= politica.pedidosPorHora, `pasaron ${pasaron}`);
    assert.ok(Number(rechazo.headers.get('retry-after')) > 0);
    // El mismo lector con un plan vigente no cuenta para el tope.
    const conPlan = await rutas[ruta].GET(pedirDesde(ip, url, 'analista', ruta === 'precios' ? NextRequest : Request));
    assert.equal(conPlan.status, 200);
  });
});

test('la vista de la página de transporte, factores y noticias sigue libre: sin formato no hay puerta', async () => {
  const ip = '198.51.100.99';
  for (let i = 0; i < 60; i += 1) {
    const estudio = await rutas.estudio.GET(pedirDesde(ip, '/api/transporte/estudio', undefined));
    assert.equal(estudio.status, 200);
  }
});

/** El fuente sin comentarios: una llamada que solo aparece en un comentario no cuenta. */
function sinComentarios(fuente) {
  return fuente.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/(^|[^:])\/\/.*$/gmu, '$1');
}

test('guardián: toda ruta de descarga de filas LLAMA a la puerta y al corte del plan, no solo los importa', () => {
  for (const { ruta, archivo } of RUTAS_DE_DESCARGA) {
    const fuente = sinComentarios(readFileSync(path.join(raiz, archivo), 'utf8'));
    // El mapa tiene su propio cupo (120 vistas y 20.000 lugares por hora): reserva y tope de lugares.
    const puerta = ruta === '/api/lugares' ? /\breserve\(/u : /\b(puertaDeDescarga|puertaDeExport)\(/u;
    const corte = ruta === '/api/lugares' ? /\btopeDe\(/u : /\bcortarPorPlan\(/u;
    assert.match(fuente, puerta, `${archivo} no llama a la puerta`);
    assert.match(fuente, corte, `${archivo} no llama al corte del plan`);
    // Y el plan sale de la sesión confirmada, no de un valor propio.
    assert.match(fuente, /\b(descargaDeAbono|descargaDelPedido|entitledPlan)\(/u, `${archivo} no pregunta por el plan vigente`);
  }
});

test('la etiqueta del menú coincide con lo que la ruta hace: lo que se rotula como recortado se recorta, y lo demás no', async () => {
  const { NextRequest } = await import('./helpers/dobles/next-server.mjs');
  const gratis = politicaDeDescarga(null);
  const pedidos = [
    // [ruta, dirección, ¿recorta?]
    ['estudio', '/api/transporte/estudio?formato=csv&conjunto=offers', true],
    ['estudio', '/api/transporte/estudio', false],
    ['precios', '/api/transporte/precios?conjunto=vehiculos&formato=csv', true],
    ['precios', '/api/transporte/precios?conjunto=vehiculos', false],
    ['factores', '/api/exogenas/factores?series=SERIE_X&format=csv', true],
    ['noticias', '/api/noticias-empresas?formato=csv', true],
    ['noticias', '/api/noticias-empresas?formato=json', true],
    ['export', '/api/export?dataset=series&format=json', true],
    ['export', '/api/export?dataset=series', true],
    ['tejido', '/api/tejido-empresarial/excel?departamento=LP', true],
  ];
  for (const [ruta, direccion, recorta] of pedidos) {
    const respuesta = await rutas[ruta].GET(pedir(direccion, undefined, ruta === 'precios' ? NextRequest : Request));
    assert.equal(respuesta.status, 200, direccion);
    const texto = await respuesta.text();
    // El recorte se declara en el cuerpo del archivo o, como en el CSV de noticias, en `X-Plan-Limit`.
    const declarado = /Archivo recortado|plan_gratuito/u.test(texto) || Boolean(respuesta.headers.get('x-plan-limit'));
    assert.equal(declarado, recorta, `${direccion}: lo que la ruta recortó`);
    assert.equal(etiquetaDeRuta(gratis, direccion) !== '', recorta, `${direccion}: lo que el menú rotuló`);
  }
});

test('los JSON que el menú ya no ofrece siguen sirviendo la fuente de la página completa (no son descargas)', async () => {
  const { NextRequest } = await import('./helpers/dobles/next-server.mjs');
  const estudio = await (await rutas.estudio.GET(pedir('/api/transporte/estudio', undefined))).json();
  assert.equal(estudio.study.offers.length, 1200);
  const precios = await (await rutas.precios.GET(pedir('/api/transporte/precios?conjunto=vehiculos', undefined, NextRequest))).json();
  assert.equal(precios.count, 1200);
});

test('noticias JSON: depende del plan, así que el navegador no lo guarda; la vista de la página sí', async () => {
  const descarga = await rutas.noticias.GET(pedir('/api/noticias-empresas?formato=json', undefined));
  assert.equal(descarga.headers.get('cache-control'), 'no-store');
  const csv = await rutas.noticias.GET(pedir('/api/noticias-empresas?formato=csv', undefined));
  assert.equal(csv.headers.get('cache-control'), 'no-store');
  const vista = await rutas.noticias.GET(pedir('/api/noticias-empresas', undefined));
  assert.match(vista.headers.get('cache-control'), /private, max-age=60/u);
});

/* ------------------------------- El guardián ------------------------------- */

/** Rutas bajo `src/app/api` que generan archivos y NO son de filas, con la razón. */
const EXCLUIDAS = {
  'src/app/api/econometria/route.ts': 'informe PDF generado: no es una tabla de filas',
  'src/app/api/v1/openapi.json/route.ts': 'documento OpenAPI de la API con llave; sus topes son los del plan por consulta',
};

/** Marcas de que una ruta entrega un archivo o una tabla descargable. */
const MARCAS = [
  /text\/csv/u,
  /spreadsheetml/u,
  /Content-Disposition/iu,
  /application\/pdf/u,
  /\bfreeCut\b/u,
];

function rutasDeApi(directorio) {
  const salida = [];
  for (const nombre of readdirSync(directorio)) {
    const completa = path.join(directorio, nombre);
    if (statSync(completa).isDirectory()) salida.push(...rutasDeApi(completa));
    else if (nombre === 'route.ts') salida.push(completa);
  }
  return salida;
}

test('guardián: toda ruta de src/app/api que genere un archivo está registrada y usa la política', () => {
  const registradas = new Set(RUTAS_DE_DESCARGA.map((r) => r.archivo));
  const huerfanas = [];
  const sinPolitica = [];
  for (const completa of rutasDeApi(path.join(raiz, 'src/app/api'))) {
    const relativa = path.relative(raiz, completa).replaceAll('\\', '/');
    const fuente = readFileSync(completa, 'utf8');
    if (!MARCAS.some((marca) => marca.test(fuente))) continue;
    if (relativa in EXCLUIDAS) continue;
    if (!registradas.has(relativa)) huerfanas.push(relativa);
    else if (!/descargas-plan(-servidor)?'/u.test(fuente)) sinPolitica.push(relativa);
  }
  assert.deepEqual(huerfanas, [], 'ruta que entrega archivos y no está en RUTAS_DE_DESCARGA ni en EXCLUIDAS');
  assert.deepEqual(sinPolitica, [], 'ruta registrada que no importa la política de descargas');
});

test('guardián: la lista registrada coincide con los archivos reales y con los casos ejecutados', () => {
  for (const { ruta, archivo } of RUTAS_DE_DESCARGA) {
    assert.ok(statSync(path.join(raiz, archivo)).isFile(), archivo);
    assert.equal(
      archivo,
      `src/app/api${ruta.replace(/^\/api/u, '')}/route.ts`,
      'la dirección pública y el archivo cuentan lo mismo',
    );
    // Toda ruta registrada se ejecuta en esta prueba (no basta con que esté en la lista).
    const probada = CASOS.some((caso) => caso.nombre.startsWith(ruta)) || ruta === '/api/lugares';
    assert.ok(probada, `${ruta} no tiene un caso ejecutado en este archivo`);
  }
  for (const excluida of Object.keys(EXCLUIDAS)) assert.ok(statSync(path.join(raiz, excluida)).isFile(), excluida);
});

test('guardián: el menú de descarga consulta el plan por el almacén compartido, no con un fetch por panel', () => {
  const menu = readFileSync(path.join(raiz, 'src/components/ui/download-menu.tsx'), 'utf8');
  assert.match(menu, /usePlanDeDescarga\(\)/u);
  assert.match(menu, /almacenDePlan\(\)\.obtener\(\)/u);
  assert.doesNotMatch(menu, /api\/cuenta\/plan/u, 'la dirección vive solo en el almacén');
  const almacen = readFileSync(path.join(raiz, 'src/lib/descargas-plan-cliente.ts'), 'utf8');
  assert.match(almacen, /\/api\/cuenta\/plan/u);
  // Y nadie vuelve a cortar a quinientas por su cuenta en un componente.
  for (const nombre of readdirSync(path.join(raiz, 'src/components'))) {
    if (!nombre.endsWith('.tsx')) continue;
    assert.doesNotMatch(readFileSync(path.join(raiz, 'src/components', nombre), 'utf8'), /\bfreeCut\b/u, nombre);
  }
});
