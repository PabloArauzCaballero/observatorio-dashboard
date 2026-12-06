/*
 * Los catálogos de /api/v1, la validación de valores, el CSV sin fórmulas y que
 * la documentación (la página y el OpenAPI) diga lo que las rutas hacen.
 *
 * Correr con: node --test tests/unit/api-v1-catalogos.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  CATALOG_NAMES,
  CITY_ALIASES,
  buildCatalogIndex,
  cityKey,
  plainKey,
  resolveOne,
  resolveValues,
  suggestValues,
} from '../../src/lib/api-v1/catalogo.ts';
import { MAX_PAGE_SIZE, csvField, toCsv } from '../../src/lib/api-v1/contrato.ts';

/* Las cinco grafías de Santa Cruz medidas en /api/familias (audit 2026-12-06). */
const CITIES = [
  { value: 'Santa Cruz de la Sierra', weight: 53_919 },
  { value: 'Santa Cruz', weight: 27 },
  { value: 'Municipio Santa Cruz de la Sierra', weight: 9 },
  { value: 'Santa Cruz de La Sierra', weight: 4 },
  { value: 'Santa Cruz De La Sierra', weight: 3 },
  { value: 'La Paz', weight: 23_000 },
  { value: 'Cochabamba', weight: 9_000 },
  { value: 'El Alto', weight: 4_000 },
];
const FAMILIES = [
  { value: 'FARMACIA', weight: 3_000 },
  { value: 'RESTAURANTE', weight: 2_000 },
  { value: 'RESTAURANTE__PIZZERIAS', weight: 300 },
  { value: 'HOSPITAL', weight: 100 },
];

const cities = buildCatalogIndex(CITIES, cityKey);
const families = buildCatalogIndex(FAMILIES, plainKey);

/* ------------------------------------------------------------------ claves */

test('plainKey no distingue mayúsculas, tildes, signos ni espacios repetidos', () => {
  assert.equal(plainKey('  Potosí '), 'potosi');
  assert.equal(plainKey('RESTAURANTE__PIZZERIAS'), 'restaurante pizzerias');
  assert.equal(plainKey('Ñuflo de  Chávez'), 'nuflo de chavez');
});

test('cityKey une las grafías de Santa Cruz y deja las demás ciudades en paz', () => {
  const key = cityKey('Santa Cruz de la Sierra');
  for (const spelling of CITIES.slice(0, 5))
    assert.equal(cityKey(spelling.value), key, spelling.value);
  assert.notEqual(cityKey('La Paz'), key);
  assert.equal(CITY_ALIASES['santa cruz'], 'santa cruz de la sierra');
  assert.equal(cityKey('Municipio de Cochabamba'), 'cochabamba');
});

/* ---------------------------------------------------------------- el índice */

test('las cinco grafías son un solo grupo con la de más lugares como canónica', () => {
  const group = cities.groups.get(cityKey('Santa Cruz'));
  assert.equal(group?.canonical, 'Santa Cruz de la Sierra');
  assert.equal(group?.variants.length, 5);
  assert.equal(group?.weight, 53_919 + 27 + 9 + 4 + 3);
  assert.deepEqual(group?.variants.slice(0, 3), [
    'Santa Cruz de la Sierra',
    'Santa Cruz',
    'Municipio Santa Cruz de la Sierra',
  ]);
  assert.equal(cities.canonicalOf.get('Santa Cruz De La Sierra'), 'Santa Cruz de la Sierra');
  assert.equal(cities.groups.size, 4);
});

test('a igual peso gana la grafía que se ordena primero: la canónica es estable', () => {
  const tied = buildCatalogIndex(
    [
      { value: 'b', weight: 1 },
      { value: 'B', weight: 1 },
    ],
    plainKey,
  );
  assert.equal(tied.groups.get('b')?.canonical, 'B');
});

/* ---------------------------------------------------------------- resolución */

test('cualquier grafía de Santa Cruz lee todas, y pedir varias no duplica', () => {
  for (const asked of [
    'Santa Cruz',
    'santa cruz de la sierra',
    'Municipio Santa Cruz de la Sierra',
    'SANTA CRUZ DE LA SIERRA',
  ]) {
    const result = resolveValues(
      cities,
      [asked],
      'una ciudad conocida',
      '/api/v1/catalogos/ciudades',
    );
    assert.ok(result.ok, asked);
    assert.deepEqual(result.canonical, ['Santa Cruz de la Sierra']);
    assert.equal(result.variants.length, 5);
    assert.equal(new Set(result.variants).size, 5);
  }
  const several = resolveValues(
    cities,
    ['Santa Cruz', 'Santa Cruz de la Sierra', 'la paz'],
    'una ciudad conocida',
    '/api/v1/catalogos/ciudades',
  );
  assert.ok(several.ok);
  assert.deepEqual(several.canonical, ['Santa Cruz de la Sierra', 'La Paz']);
  assert.equal(several.variants.length, 6);
});

test('la familia se resuelve sin importar mayúsculas y las sintéticas valen', () => {
  const lower = resolveValues(families, ['farmacia'], 'una familia', '/api/v1/catalogos/familias');
  assert.ok(lower.ok);
  assert.deepEqual(lower.variants, ['FARMACIA']);
  const pizza = resolveValues(
    families,
    ['restaurante__pizzerias'],
    'una familia',
    '/api/v1/catalogos/familias',
  );
  assert.ok(pizza.ok);
  assert.deepEqual(pizza.canonical, ['RESTAURANTE__PIZZERIAS']);
});

test('«Farmacias» (el ejemplo que daba vacío) es un 400 que sugiere FARMACIA', () => {
  const result = resolveValues(
    families,
    ['Farmacias'],
    'una familia de lugares conocida',
    '/api/v1/catalogos/familias',
  );
  assert.equal(result.ok, false);
  assert.match(result.rule, /^«Farmacias» no es una familia de lugares conocida/u);
  assert.match(result.rule, /¿quisiste decir «FARMACIA»\?/u);
  assert.match(result.rule, /\/api\/v1\/catalogos\/familias$/u);
});

test('un valor sin parecido no sugiere nada y manda al catálogo', () => {
  const result = resolveValues(
    cities,
    ['Atlantis'],
    'una ciudad conocida',
    '/api/v1/catalogos/ciudades',
  );
  assert.equal(result.ok, false);
  assert.doesNotMatch(result.rule, /quisiste decir/u);
  assert.match(result.rule, /\/api\/v1\/catalogos\/ciudades$/u);
});

test('las sugerencias se ordenan por cercanía y se limitan a tres', () => {
  assert.deepEqual(suggestValues(cities, 'Cochabamaba'), ['Cochabamba']);
  assert.deepEqual(suggestValues(cities, 'cochabmba'), ['Cochabamba']);
  assert.equal(suggestValues(cities, 'santa cruz de la sierr')[0], 'Santa Cruz de la Sierra');
  const many = buildCatalogIndex(
    ['Alpha', 'Alphb', 'Alphc', 'Alphd', 'Alphe'].map((value, at) => ({ value, weight: at })),
  );
  assert.equal(suggestValues(many, 'Alph').length, 3);
  assert.deepEqual(suggestValues(cities, ''), []);
});

test('dos valores desconocidos: el 400 nombra el primero', () => {
  const result = resolveValues(cities, ['La Paz', 'Oruroo', 'Zzz'], 'una ciudad', '/x');
  assert.equal(result.ok, false);
  assert.match(result.rule, /^«Oruroo»/u);
});

test('con el catálogo vacío no se rechaza nada: pasan tal cual', () => {
  const none = buildCatalogIndex([]);
  const result = resolveValues(none, ['Lo que sea'], 'una ciudad', '/x');
  assert.ok(result.ok);
  assert.deepEqual(result.canonical, ['Lo que sea']);
  assert.deepEqual(result.variants, ['Lo que sea']);
});

test('un sinónimo (el nombre largo de un término) lleva al mismo valor sin ser otro', () => {
  const terms = buildCatalogIndex([{ value: 'IPC', weight: 5 }], plainKey, [
    ['Índice de Precios al Consumidor', 'IPC'],
  ]);
  const byLabel = resolveValues(terms, ['índice de precios al consumidor'], 'un término', '/x');
  assert.ok(byLabel.ok);
  assert.deepEqual(byLabel.canonical, ['IPC']);
  assert.equal(terms.groups.size, 1);
});

test('resolveOne: vacío es sin filtro; lo demás, la grafía del dato', () => {
  const departments = buildCatalogIndex(
    [
      { value: 'La Paz', weight: 5 },
      { value: 'Cochabamba', weight: 4 },
    ],
    plainKey,
  );
  assert.deepEqual(resolveOne(departments, '', 'un departamento', '/x'), { ok: true, value: '' });
  assert.deepEqual(resolveOne(departments, 'la paz', 'un departamento', '/x'), {
    ok: true,
    value: 'La Paz',
  });
  const bad = resolveOne(departments, 'Cochabamaba', 'un departamento', '/x');
  assert.equal(bad.ok, false);
  assert.match(bad.rule, /¿quisiste decir «Cochabamba»\?/u);
});

test('los nueve catálogos que publica la API', () => {
  assert.deepEqual(
    [...CATALOG_NAMES],
    [
      'ciudades',
      'familias',
      'tonos',
      'temas',
      'regiones',
      'medios',
      'terminos',
      'departamentos',
      'municipios',
    ],
  );
});

/* ---------------------------------------------------------------------- CSV */

test('el CSV neutraliza las fórmulas de texto de terceros', () => {
  assert.equal(csvField('=HYPERLINK("http://x","y")'), '"\'=HYPERLINK(""http://x"",""y"")"');
  assert.equal(csvField('+cmd|calc'), "'+cmd|calc");
  assert.equal(csvField('-2+3'), "'-2+3");
  assert.equal(csvField('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(csvField('\t=1'), "'\t=1");
  assert.equal(csvField('- viñeta'), "'- viñeta");
});

test('el CSV no toca los números ni el texto común', () => {
  assert.equal(csvField(-16.5101), '-16.5101');
  assert.equal(csvField('-16.5101'), '-16.5101');
  assert.equal(csvField(0), '0');
  assert.equal(csvField(true), 'true');
  assert.equal(csvField(null), '');
  assert.equal(csvField(undefined), '');
  assert.equal(csvField('Av. 6 de Agosto'), 'Av. 6 de Agosto');
  assert.equal(csvField('a=b'), 'a=b');
  assert.equal(csvField('una, coma'), '"una, coma"');
});

test('toCsv aplica la neutralización a filas y encabezados', () => {
  const csv = toCsv([{ nombre: '=EVIL()', latitud: -16.5, direccion: 'Calle 1' }]);
  assert.equal(csv, "﻿nombre,latitud,direccion\r\n'=EVIL(),-16.5,Calle 1\r\n");
});

/* ------------------------------------------- los ejemplos y el OpenAPI vs rutas */

const ROOT = join(import.meta.dirname, '..', '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const V1 = join(ROOT, 'src', 'app', 'api', 'v1');

/** Todas las `route.ts` de /api/v1, como la ruta pública que sirven. */
function routeFiles(dir = V1, prefix = '/api/v1') {
  const found = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (!statSync(full).isDirectory()) continue;
    const dynamic = /^\[(.+)\]$/u.exec(name);
    const segment = `${prefix}/${dynamic ? `{${dynamic[1]}}` : name}`;
    if (readdirSync(full).includes('route.ts')) found.push(segment);
    found.push(...routeFiles(full, segment));
  }
  return found;
}

test('el OpenAPI describe exactamente las rutas que existen', () => {
  const source = read('src/app/api/v1/openapi.json/route.ts');
  const documented = [...source.matchAll(/^ {4}'(\/api\/v1\/[^']+)': \{/gmu)].map((one) => one[1]);
  // La ruta del propio documento no se documenta a sí misma.
  const real = routeFiles().filter((route) => route !== '/api/v1/openapi.json');
  assert.deepEqual([...documented].sort(), [...real].sort());
});

test('cada ruta documentada declara los errores reales: 400, 401, 402, 429 y 503', () => {
  const source = read('src/app/api/v1/openapi.json/route.ts');
  const errors = /const errors = \{([\s\S]*?)\n\};/u.exec(source)?.[1] ?? '';
  for (const code of ['401', '402', '429', '503'])
    assert.match(errors, new RegExp(`'${code}':`, 'u'));
  assert.match(source, /const badRequest = \{\s*'400':/u);
  const lugares = source.slice(
    source.indexOf("'/api/v1/lugares': {"),
    source.indexOf("'/api/v1/prensa': {"),
  );
  assert.match(lugares, /\.\.\.badRequest/u);
  assert.match(lugares, /\.\.\.errors/u);
});

/** Los parámetros que lee una ruta, por el texto de su archivo y del contrato común. */
function readsParam(route, name) {
  if (['pageSize', 'cursor', 'formato'].includes(name)) return true;
  const file = `src/app/api/v1/${route}/route.ts`;
  return new RegExp(`['"]${name}['"]`, 'u').test(read(file));
}

function parseQuery(query) {
  return [...new URLSearchParams(query)];
}

function checkExample(route, query) {
  const [first = '', second = ''] = route.split('/');
  if (first === 'catalogos') {
    assert.ok(CATALOG_NAMES.includes(second), `catálogo desconocido «${second}»`);
  } else {
    assert.ok(
      routeFiles().includes(`/api/v1/${first}`) ||
        routeFiles().includes(`/api/v1/${first}/{codigo}`),
      `ruta ${first}`,
    );
  }
  const folder =
    first === 'catalogos'
      ? 'catalogos/[nombre]'
      : first === 'series' && second
        ? 'series/[codigo]'
        : first;
  for (const [name, value] of parseQuery(query)) {
    assert.ok(readsParam(folder, name), `«${name}» no lo lee /${folder}`);
    if (name === 'pageSize')
      assert.ok(Number(value) >= 1 && Number(value) <= MAX_PAGE_SIZE, `pageSize ${value}`);
    if (name === 'formato') assert.ok(['json', 'csv'].includes(value), `formato ${value}`);
    // Las familias son nombres de la base en mayúsculas («FARMACIA»), no palabras sueltas.
    if (name === 'familia') assert.match(value, /^[A-Z][A-Z0-9_]*$/u, `familia ${value}`);
  }
}

test('cada curl de /servicios/api usa una ruta y parámetros que el contrato acepta', () => {
  const page = read('src/app/servicios/api/page.tsx');
  const curls = [...page.matchAll(/"\$\{BASE\}\/([^"?]+)\??([^"]*)"/gu)];
  assert.ok(curls.length >= 3, 'faltan ejemplos curl');
  for (const [, route = '', query = ''] of curls) checkExample(route, query);
  // El ejemplo que daba un archivo vacío ya no está.
  assert.doesNotMatch(page, /familia=Farmacias/u);
  assert.doesNotMatch(page, /"familia": "Farmacias"/u);
});

test('los ejemplos de Python y de Power Query piden parámetros válidos', () => {
  const page = read('src/app/servicios/api/page.tsx');
  const python = /todas_las_filas\("(\w+)",([^)]*)\)/u.exec(page);
  assert.ok(python, 'falta la llamada de Python');
  const kwargs = [...(python[2] ?? '').matchAll(/(\w+)=(?:"([^"]*)"|(\d+))/gu)].map(
    (one) => `${one[1]}=${encodeURIComponent(one[2] ?? one[3] ?? '')}`,
  );
  checkExample(python[1] ?? '', kwargs.join('&'));
  const power = /Consulta = \[([^\]]*)\]/u.exec(page);
  assert.ok(power, 'falta la consulta de Power Query');
  const pairs = [...(power[1] ?? '').matchAll(/(\w+) = "([^"]*)"/gu)].map(
    (one) => `${one[1]}=${encodeURIComponent(one[2] ?? '')}`,
  );
  checkExample('lugares', pairs.join('&'));
});

test('el JSON de muestra de lugares usa la familia real y el grupo de la base', () => {
  const page = read('src/app/servicios/api/page.tsx');
  const sample = /const LUGARES = `([\s\S]*?)`;/u.exec(page)?.[1] ?? '';
  assert.match(sample, /"familia": "FARMACIA"/u);
  assert.match(sample, /"grupo": "SALUD"/u);
});

test('las rutas validan contra el catálogo que documentan', () => {
  const lugares = read('src/app/api/v1/lugares/route.ts');
  assert.match(lugares, /catalogIndex\('ciudades'\)/u);
  assert.match(lugares, /catalogIndex\('familias'\)/u);
  const prensa = read('src/app/api/v1/prensa/route.ts');
  for (const name of ['tonos', 'temas', 'regiones', 'medios', 'terminos']) {
    assert.match(prensa, new RegExp(`'${name}'`, 'u'));
  }
  const empresas = read('src/app/api/v1/empresas/route.ts');
  assert.match(empresas, /'departamentos'/u);
  assert.match(empresas, /'municipios'/u);
});
