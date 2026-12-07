/*
 * Los catálogos de /api/v1, la validación de valores, el CSV sin fórmulas y que
 * la documentación (la página y el OpenAPI) diga lo que las rutas hacen.
 *
 * Correr con: node --test tests/unit/api-v1-catalogos.test.mjs
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  CATALOG_NAMES,
  CATALOG_ROWS,
  CITY_ALIASES,
  CatalogUnreadable,
  ECONOMIC_TOPIC,
  MERGE_SANTA_CRUZ_DEPARTMENT,
  boundedDistance,
  buildCatalogIndex,
  cityKey,
  createCatalogs,
  exactKey,
  plainKey,
  resolveFilter,
  resolveOne,
  resolveOneFilter,
  resolveValues,
  suggestValues,
} from '../../src/lib/api-v1/catalogo.ts';
import {
  MAX_PAGE_SIZE,
  csvField,
  parseDateParam,
  parseFormat,
  parseListParam,
  parsePageSize,
  parseTextParam,
  toCsv,
} from '../../src/lib/api-v1/contrato.ts';
import { campoCsv } from '../../src/lib/export/datos.ts';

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
  // PENDIENTE DE MEDIR contra Postgres (catalogo.ts, MERGE_SANTA_CRUZ_DEPARTMENT): esta prueba fija
  // el comportamiento actual, no lo da por bueno. Si se apaga, «Santa Cruz» vuelve a ser una grafía propia.
  assert.equal(MERGE_SANTA_CRUZ_DEPARTMENT, true);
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

/* ------------------------------------------- CSV: la versión de la API vs la del tablero */

test('el CSV de la API neutraliza todo lo que campoCsv del tablero neutraliza, y más', () => {
  const corpus = [
    '=HYPERLINK("x")', '+cmd|calc', '-2+3', '@SUM(A1)', '\t=1', '\r=1', '- viñeta', '=1+1', '-cmd',
    '-1+cmd|calc', '+5', '-1e5', '-.5', '-16.5', 'Av. 6 de Agosto', 'a=b', 'una, coma', 'punto;coma',
  ];
  const quoted = (out) => out.startsWith("'") || out.startsWith(`"'`);
  for (const text of corpus) {
    if (quoted(campoCsv(text))) assert.ok(quoted(csvField(text)), `campoCsv neutraliza «${text}» y csvField no`);
    assert.equal(csvField(text).includes(';') && !csvField(text).startsWith('"'), false, `«${text}» con ; sin comillas`);
  }
  // Donde el tablero deja pasar una fórmula tras un número inicial, la API no.
  assert.equal(quoted(campoCsv('-1+cmd|calc')), false);
  assert.equal(csvField('-1+cmd|calc'), "'-1+cmd|calc");
  // Y los números de verdad, escritos como texto o no, no se tocan.
  for (const plain of ['-16.5', '-1e5', '0', '-0.001'])
    assert.equal(csvField(plain), plain, plain);
  assert.equal(csvField(-1e5), '-100000');
  // Igual que el tablero: «+5» y «-.5» (y un teléfono «+591…») salen con apóstrofo.
  for (const text of ['+5', '-.5', '+591 7000000']) assert.equal(csvField(text).replace(/^"/u, '')[0], "'", text);
});

/* ------------------------------------------------- distancia acotada y sugerencias */

/** La distancia de edición completa, de referencia (la que había antes de acotarla). */
function fullDistance(left, right) {
  if (left === right) return 0;
  let previous = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (let i = 1; i <= left.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = row;
  }
  return previous[right.length];
}

/** Las sugerencias de antes (Levenshtein completo sobre todo el catálogo): la referencia de comportamiento. */
function referenceSuggestions(index, input, max = 3) {
  const key = index.normalize(input.slice(0, 80));
  if (key === '') return [];
  const found = [];
  for (const [candidate, group] of index.lookup) {
    const gap = fullDistance(key, candidate);
    const reach = Math.max(2, Math.floor(Math.max(key.length, candidate.length) * 0.3));
    const near = key.length >= 3 && candidate.length >= 3 && (candidate.includes(key) || key.includes(candidate));
    if (gap > reach && !near) continue;
    found.push({ canonical: group.canonical, score: near ? Math.min(gap, 1.5) : gap, weight: group.weight });
  }
  found.sort((l, r) => l.score - r.score || r.weight - l.weight);
  return [...new Set(found.map((one) => one.canonical))].slice(0, max);
}

/** Un generador pseudoaleatorio fijo: la prueba no depende del azar. */
function seeded(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}
const ALPHABET = 'abcdefghilmnoprstuz ';
function randomWord(next, min, max) {
  const length = min + Math.floor(next() * (max - min + 1));
  return Array.from({ length }, () => ALPHABET[Math.floor(next() * ALPHABET.length)]).join('').trim() || 'a';
}

test('boundedDistance es la distancia de edición hasta el tope y limit+1 más allá', () => {
  const next = seeded(7);
  for (let n = 0; n < 600; n += 1) {
    const left = randomWord(next, 0, 14);
    const right = next() < 0.5 ? randomWord(next, 0, 14) : left.slice(1) + randomWord(next, 0, 2);
    for (const limit of [0, 1, 2, 4, 9]) {
      assert.equal(
        boundedDistance(left, right, limit),
        Math.min(fullDistance(left, right), limit + 1),
        `${left}|${right}|${limit}`,
      );
    }
  }
});

test('suggestValues da lo mismo que el Levenshtein completo de antes (1.700 candidatos)', () => {
  const next = seeded(42);
  const entries = Array.from({ length: 1_700 }, (_, at) => ({
    value: `${randomWord(next, 4, 22)} ${at}`,
    weight: Math.floor(next() * 1_000),
  }));
  entries.push({ value: 'Cochabamba', weight: 9_000 }, { value: 'FARMACIA', weight: 3_000 });
  const index = buildCatalogIndex(entries, plainKey);
  const inputs = ['Cochabamaba', 'farmacias', 'cochab', 'zzzz', ...Array.from({ length: 60 }, () => randomWord(next, 3, 20))];
  for (const input of inputs) {
    assert.deepEqual(suggestValues(index, input), referenceSuggestions(index, input), input);
  }
});

test('suggestValues recuerda lo ya calculado y no cambia el resultado entre llamadas', () => {
  const index = buildCatalogIndex([{ value: 'Cochabamba', weight: 5 }, { value: 'Oruro', weight: 2 }]);
  const first = suggestValues(index, 'Cochabamaba');
  first.push('contaminado');
  assert.deepEqual(suggestValues(index, 'Cochabamaba'), ['Cochabamba']);
  for (let n = 0; n < 200; n += 1) suggestValues(index, `xx${n}`);
  assert.deepEqual(suggestValues(index, 'Cochabamaba'), ['Cochabamba']);
});

/* ----------------------------------------- los catálogos con lecturas y held de mentira */

/** Un `held` de mentira: una promesa por clave, compartida, y los fallos no se recuerdan. */
function fakeHold() {
  const cache = new Map();
  const built = [];
  const hold = (key, build) => {
    const hit = cache.get(key);
    if (hit) return hit;
    built.push(key);
    const promise = build();
    cache.set(key, promise);
    promise.catch(() => {
      if (cache.get(key) === promise) cache.delete(key);
    });
    return promise;
  };
  return { hold, built };
}

const FAMILY_ROWS = [
  { city: 'Santa Cruz de la Sierra', entityGroup: 'GRUPO_A', entityFamily: 'FARMACIA', places: 300 },
  { city: 'Santa Cruz', entityGroup: 'GRUPO_A', entityFamily: 'FARMACIA', places: 3 },
  { city: 'La Paz', entityGroup: 'GRUPO_A', entityFamily: 'FARMACIA', places: 200 },
  { city: 'La Paz', entityGroup: 'GRUPO_B', entityFamily: 'RESTAURANTE', places: 90 },
];
const CUBE = {
  years: ['2025'],
  tones: ['Neutral', 'NEUTRAL', 'Negativo'],
  topics: ['POLITICA', 'OTROS'],
  regions: ['La Paz'],
  outlets: ['Medio Uno'],
  terms: [{ term: 'IPC', label: 'Índice de Precios al Consumidor', family: 'PRECIOS' }],
  cells: [
    [0, 0, 0, 0, 0, 10],
    [0, 1, 0, 0, 0, 4],
    [0, 2, 1, 0, 0, 6],
  ],
  termCells: [[0, 0, 0, 0, 0, 0, 7]],
};
const BUSINESS_ROWS = [
  { department: 'Potosi', municipality: 'Potosi', companies: '10' },
  { department: 'POTOSI', municipality: 'Uyuni', companies: '4' },
  { department: 'La Paz', municipality: 'La Paz', companies: '50' },
  { department: null, municipality: 'Sin depto', companies: '1' },
];

function makeCatalogs(overrides = {}) {
  const { hold, built } = fakeHold();
  const calls = { families: 0, cube: 0, business: 0 };
  const warnings = [];
  const catalogs = createCatalogs({
    placeFamilies: async () => {
      calls.families += 1;
      return FAMILY_ROWS;
    },
    pressCube: async () => {
      calls.cube += 1;
      return CUBE;
    },
    businessCounts: async () => {
      calls.business += 1;
      return BUSINESS_ROWS;
    },
    hold,
    warn: (message) => warnings.push(message),
    ...overrides,
  });
  return { catalogs, calls, warnings, built };
}

test('cada grupo de catálogos se lee una vez aunque lo pidan muchos a la vez', async () => {
  const { catalogs, calls, built } = makeCatalogs();
  await Promise.all([
    catalogs.catalogIndex('ciudades'),
    catalogs.catalogIndex('familias'),
    catalogs.readCatalog('ciudades'),
    catalogs.catalogIndex('ciudades'),
  ]);
  assert.equal(calls.families, 1);
  assert.deepEqual(built, ['apiV1:catalogo:lugares']);
  assert.equal(calls.cube, 0, 'prensa no se lee si nadie la pidió');
  assert.equal(calls.business, 0);
});

test('el catálogo de ciudades lista la canónica con sus variantes y las más pobladas primero', async () => {
  const { catalogs } = makeCatalogs();
  const { rows, index } = await catalogs.readCatalog('ciudades');
  assert.deepEqual(rows, [
    { valor: 'Santa Cruz de la Sierra', lugares: 303, variantes: 'Santa Cruz' },
    { valor: 'La Paz', lugares: 290, variantes: '' },
  ]);
  assert.equal(index.canonicalOf.get('Santa Cruz'), 'Santa Cruz de la Sierra');
  const families = await catalogs.readCatalog('familias');
  assert.deepEqual(families.rows[0], { valor: 'FARMACIA', grupo: 'GRUPO_A', lugares: 503, ciudades: 3 });
});

test('una lectura que falla: el filtro pasa sin validar, /catalogos da error y el fallo no se recuerda', async () => {
  let broken = true;
  const { catalogs, calls, warnings } = makeCatalogs({
    placeFamilies: async () => {
      calls.families += 1;
      if (broken) throw new Error('connect ECONNREFUSED 10.0.0.9:5432');
      return FAMILY_ROWS;
    },
  });
  const lenient = await catalogs.catalogIndex('ciudades');
  assert.equal(lenient.groups.size, 0);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /«ciudades» ilegible/u);
  await assert.rejects(catalogs.readCatalog('ciudades'), /ECONNREFUSED/u);
  // Sin catálogo no se rechaza nada.
  const pass = resolveValues(lenient, ['Lo que sea'], 'una ciudad', '/x');
  assert.ok(pass.ok);
  // Repuesta la base, la siguiente petición lee de nuevo (no se sostuvo el fallo).
  broken = false;
  const healed = await catalogs.readCatalog('ciudades');
  assert.equal(healed.index.groups.size, 2);
  assert.equal(calls.families, 3);
});

test('un catálogo vacío porque la lectura no encontró nada es un fallo: ni 200 vacío ni cinco minutos', async () => {
  let empty = true;
  const { catalogs, calls, warnings } = makeCatalogs({
    placeFamilies: async () => (empty ? [] : FAMILY_ROWS),
    pressCube: async () => ({ ...CUBE, cells: [], termCells: [] }),
    businessCounts: async () => [],
  });
  await assert.rejects(catalogs.readCatalog('ciudades'), CatalogUnreadable);
  await assert.rejects(catalogs.readCatalog('tonos'), CatalogUnreadable);
  await assert.rejects(catalogs.readCatalog('departamentos'), CatalogUnreadable);
  assert.equal((await catalogs.catalogIndex('familias')).groups.size, 0);
  assert.ok(warnings.length >= 1);
  empty = false;
  assert.equal((await catalogs.readCatalog('familias')).rows.length, 2, 'no quedó sostenido el vacío');
  assert.equal(calls.cube, 0 * calls.cube);
});

test('temas: ECONOMICOS se lista siempre, con o sin residuo OTROS en el dato', async () => {
  const withResidual = await makeCatalogs().catalogs.readCatalog('temas');
  assert.deepEqual(
    withResidual.rows.map((row) => [row.valor, row.notas]),
    [
      ['POLITICA', 14],
      ['OTROS', 6],
      [ECONOMIC_TOPIC, 14],
    ].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)),
  );
  const noResidual = await makeCatalogs({
    pressCube: async () => ({ ...CUBE, topics: ['POLITICA', 'DEPORTES'], cells: [[0, 0, 0, 0, 0, 10], [0, 0, 1, 0, 0, 5]] }),
  }).catalogs.readCatalog('temas');
  const economic = noResidual.rows.find((row) => row.valor === ECONOMIC_TOPIC);
  assert.ok(economic, 'ECONOMICOS falta cuando no hay OTROS');
  assert.equal(economic.notas, 15);
  assert.ok(resolveValues(noResidual.index, ['economicos'], 'un tema', '/x').ok);
});

test('prensa: las grafías que solo difieren en mayúsculas se leen todas (= ANY de las variantes)', async () => {
  const { index } = await makeCatalogs().catalogs.readCatalog('tonos');
  const tone = resolveValues(index, ['neutral'], 'un tono conocido', '/api/v1/catalogos/tonos');
  assert.ok(tone.ok);
  assert.deepEqual(tone.canonical, ['Neutral']);
  assert.deepEqual([...tone.variants].sort(), ['NEUTRAL', 'Neutral']);
  const terms = (await makeCatalogs().catalogs.readCatalog('terminos')).index;
  const byLabel = resolveValues(terms, ['Índice de Precios al Consumidor'], 'un término', '/x');
  assert.ok(byLabel.ok);
  assert.deepEqual(byLabel.variants, ['IPC']);
});

test('empresas: «Potosi» y «POTOSI» son dos valores; no se pierde ninguna grafía', async () => {
  const { catalogs } = makeCatalogs();
  const departments = await catalogs.readCatalog('departamentos');
  assert.deepEqual(
    departments.rows.map((row) => [row.valor, row.empresas]),
    [['La Paz', 50], ['Potosi', 10], ['POTOSI', 4]],
  );
  const asked = (text) => resolveOne(departments.index, text, 'un departamento conocido', '/api/v1/catalogos/departamentos');
  // La grafía exacta lleva a la suya y solo a la suya (el filtro de la base es de igualdad).
  assert.deepEqual(asked('POTOSI'), { ok: true, value: 'POTOSI' });
  assert.deepEqual(asked('Potosi'), { ok: true, value: 'Potosi' });
  // Escrita de otro modo coincide con las dos: ambigua, y el 400 pide la exacta en vez de elegir una y perder la otra.
  const ambiguous = asked('potosí');
  assert.equal(ambiguous.ok, false);
  assert.match(ambiguous.rule, /varias grafías del dato \(«Potosi», «POTOSI»\)/u);
  assert.match(ambiguous.rule, /\/api\/v1\/catalogos\/departamentos$/u);
  // Una grafía única sí se acepta sin importar mayúsculas ni tildes.
  assert.deepEqual(asked('la paz'), { ok: true, value: 'La Paz' });
  // Y un error de tipeo sugiere la grafía del dato.
  const typo = asked('Potossi');
  assert.equal(typo.ok, false);
  assert.match(typo.rule, /¿quisiste decir «(Potosi|POTOSI)»/u);
  assert.equal(exactKey('  La   Paz '), 'La Paz');
  assert.equal((await catalogs.readCatalog('municipios')).rows.length, 4);
});

test('sin filtro no se lee ni se espera ningún catálogo', async () => {
  let loads = 0;
  const load = async () => {
    loads += 1;
    return buildCatalogIndex([{ value: 'FARMACIA', weight: 1 }]);
  };
  const none = await resolveFilter(load, [], 'una familia', '/x');
  assert.deepEqual(none, { ok: true, canonical: [], variants: [] });
  assert.deepEqual(await resolveOneFilter(load, '', 'un departamento', '/x'), { ok: true, value: '' });
  assert.equal(loads, 0);
  const some = await resolveFilter(load, ['farmacia'], 'una familia', '/x');
  assert.ok(some.ok);
  assert.equal(loads, 1);
  const bad = await resolveOneFilter(load, 'Atlantis', 'un departamento', '/x');
  assert.equal(bad.ok, false);
  assert.equal(loads, 2);
});

test('warmCatalogs lee los tres grupos de a uno y nunca lanza', async () => {
  const order = [];
  const { catalogs, warnings } = makeCatalogs({
    placeFamilies: async () => {
      order.push('lugares');
      return FAMILY_ROWS;
    },
    pressCube: async () => {
      order.push('prensa');
      throw new Error('boom');
    },
    businessCounts: async () => {
      order.push('empresas');
      return BUSINESS_ROWS;
    },
  });
  const result = await catalogs.warmCatalogs();
  assert.deepEqual(order, ['lugares', 'prensa', 'empresas']);
  assert.deepEqual(result, { readable: ['ciudades', 'departamentos'], unreadable: ['tonos'] });
  assert.ok(warnings.some((message) => /calentamiento del catálogo «tonos»/u.test(message)));
});

/* ----------------------------------------------- las rutas y la documentación */

const ROOT = join(import.meta.dirname, '..', '..');
const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const V1 = join(ROOT, 'src', 'app', 'api', 'v1');

/**
 * Todas las `route.ts` de /api/v1, como la ruta pública que sirven. Los
 * comodines (`[...ruta]`, `[[...ruta]]`: el 404 de la API) no son una ruta
 * documentable y se saltan.
 */
function routeFiles(dir = V1, prefix = '/api/v1') {
  const found = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (!statSync(full).isDirectory()) continue;
    if (/^\[{1,2}\.\.\./u.test(name)) continue;
    const dynamic = /^\[(.+)\]$/u.exec(name);
    const segment = `${prefix}/${dynamic ? `{${dynamic[1]}}` : name}`;
    if (readdirSync(full).includes('route.ts')) found.push(segment);
    found.push(...routeFiles(full, segment));
  }
  return found;
}

test('routeFiles salta los comodines y conserva las rutas dinámicas', () => {
  const dir = mkdtempSync(join(tmpdir(), 'v1-rutas-'));
  try {
    for (const path of ['a', 'b/[id]', '[...ruta]', '[[...ruta]]', 'c/[...resto]']) {
      mkdirSync(join(dir, path), { recursive: true });
      writeFileSync(join(dir, path, 'route.ts'), '');
    }
    assert.deepEqual(routeFiles(dir).sort(), ['/api/v1/a', '/api/v1/b/{id}']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Las rutas documentadas en el OpenAPI, con la sangría que tengan. */
function documentedRoutes(source) {
  return [...source.matchAll(/^\s*'(\/api\/v1\/[^']+)': \{\s*$/gmu)].map((one) => one[1]);
}

test('el OpenAPI describe exactamente las rutas que existen (el índice de catálogos incluido)', () => {
  const source = read('src/app/api/v1/openapi.json/route.ts');
  // La ruta del propio documento no se documenta a sí misma.
  const real = routeFiles().filter((route) => route !== '/api/v1/openapi.json');
  assert.deepEqual(documentedRoutes(source).sort(), [...real].sort());
  assert.ok(real.includes('/api/v1/catalogos'));
  assert.ok(real.includes('/api/v1/catalogos/{nombre}'));
});

/** El texto de una ruta documentada, hasta la siguiente. */
function openapiPath(source, route) {
  const starts = documentedRoutes(source);
  const at = source.indexOf(`'${route}': {`);
  const next = starts[starts.indexOf(route) + 1];
  return source.slice(at, next ? source.indexOf(`'${next}': {`) : undefined);
}

test('cada ruta con filtros declara los errores reales, y la de catálogos también el 404', () => {
  const source = read('src/app/api/v1/openapi.json/route.ts');
  const errors = /const errors = \{([\s\S]*?)\n\};/u.exec(source)?.[1] ?? '';
  for (const code of ['401', '402', '429', '503']) assert.match(errors, new RegExp(`'${code}':`, 'u'));
  assert.match(source, /const badRequest = \{\s*'400':/u);
  for (const route of ['/api/v1/lugares', '/api/v1/prensa', '/api/v1/empresas', '/api/v1/catalogos', '/api/v1/catalogos/{nombre}']) {
    const text = openapiPath(source, route);
    assert.match(text, /\.\.\.errors/u, route);
    assert.match(text, /\.\.\.badRequest/u, route);
  }
  assert.match(openapiPath(source, '/api/v1/catalogos/{nombre}'), /'404': \{/u);
  assert.doesNotMatch(openapiPath(source, '/api/v1/catalogos/{nombre}'), /Otro nombre es un 400/u);
  // Dice la verdad sobre el cobro del 400 de catálogo.
  assert.match(source, /ese 400 sí cuenta una consulta/u);
});

test('el índice de catálogos describe los nueve, y cada filtro lo lee la ruta que dice', () => {
  assert.deepEqual(Object.keys(CATALOG_ROWS).sort(), [...CATALOG_NAMES].sort());
  const real = routeFiles();
  for (const [name, row] of Object.entries(CATALOG_ROWS)) {
    assert.ok(real.includes(row.ruta), `${name}: la ruta ${row.ruta} no existe`);
    const file = read(`src/app${row.ruta}/route.ts`);
    assert.match(file, new RegExp(`['"]${row.filtro}['"]`, 'u'), `${name}: ${row.ruta} no lee «${row.filtro}»`);
    assert.match(file, new RegExp(`['"]${name}['"]`, 'u'), `${name}: ${row.ruta} no valida contra «${name}»`);
  }
});

test('las rutas validan en dos pasos: parseQuery (sintaxis, síncrono) y resolución dentro de produce', () => {
  for (const route of ['lugares', 'prensa', 'empresas']) {
    const file = read(`src/app/api/v1/${route}/route.ts`);
    assert.match(file, /const parseQuery = \(params: URLSearchParams\)/u, route);
    assert.doesNotMatch(file, /parseQuery = async/u, route);
    // `serve` (#25) corre la sintaxis ANTES de `authorize`: parseQuery es su `validate`, y produce no la repite.
    assert.match(file, /\}, parseQuery\);/u, `${route}: serve debe recibir parseQuery como validate`);
    assert.doesNotMatch(file, /= parseQuery\(params\)/u, `${route}: produce no vuelve a validar la sintaxis`);
    // La resolución es asíncrona y usa el catálogo: nunca en parseQuery.
    const syntax = file.slice(file.indexOf('const parseQuery'), file.indexOf('export function GET'));
    assert.doesNotMatch(syntax, /catalogIndex|await/u, `${route}: parseQuery no puede esperar catálogos`);
    // Y nada de la ruta pide más catálogo del que el pedido nombró.
    assert.doesNotMatch(file, /Promise\.all\(\[catalogIndex/u, route);
  }
});

/* ------------------------------------------------- los ejemplos de la página */

function rowsOf(query) {
  return [...new URLSearchParams(query)];
}

/** Un parámetro con el contrato real de la ruta (los mismos lectores y topes), o un error de qué falla. */
function checkValue(folder, name, value) {
  const limits = (route) => {
    const file = read(`src/app/api/v1/${route}/route.ts`);
    const num = (constant) => Number(new RegExp(`const ${constant} = (\\d+)`, 'u').exec(file)?.[1]);
    return { cities: num('MAX_CITIES'), families: num('MAX_FAMILIES'), values: num('MAX_VALUES') };
  };
  const ok = (parsed) => assert.ok(parsed.ok, `${folder}?${name}=${value}: ${parsed.error}`);
  if (name === 'pageSize') return ok(parsePageSize(value));
  if (name === 'formato') return ok(parseFormat(value));
  if (name === 'desde' || name === 'hasta') return ok(parseDateParam(name, value));
  if (folder === 'lugares' && name === 'ciudad')
    return ok(parseListParam(name, value, { limit: limits('lugares').cities, maxLength: 60 }));
  if (folder === 'lugares' && name === 'familia') {
    assert.match(value, /^[A-Za-z0-9_,]+$/u, `la familia «${value}» es un nombre de la base, no una frase`);
    return ok(parseListParam(name, value, { limit: limits('lugares').families, maxLength: 60 }));
  }
  if (folder === 'prensa' && name === 'anio')
    return ok(parseListParam(name, value, { limit: limits('prensa').values, pattern: /^\d{4}$/u }));
  if (folder === 'prensa' || folder === 'empresas') return ok(parseTextParam(name, value, 120));
}

function checkExample(route, query) {
  const [first = '', second = ''] = route.split('/');
  const real = routeFiles();
  let folder = first;
  if (first === 'catalogos' && second) {
    assert.ok(CATALOG_NAMES.includes(second), `catálogo desconocido «${second}»`);
    folder = 'catalogos/[nombre]';
    assert.ok(real.includes('/api/v1/catalogos/{nombre}'));
  } else if (first === 'series' && second) {
    folder = 'series/[codigo]';
    assert.ok(real.includes('/api/v1/series/{codigo}'), `ruta ${route}`);
  } else {
    assert.ok(real.includes(`/api/v1/${first}`), `ruta ${first}`);
  }
  for (const [name, value] of rowsOf(query)) {
    if (!['pageSize', 'cursor', 'formato'].includes(name)) {
      const file = read(`src/app/api/v1/${folder}/route.ts`);
      assert.match(file, new RegExp(`['"]${name}['"]`, 'u'), `«${name}» no lo lee /${folder}`);
    }
    checkValue(first, name, value);
  }
}

test('cada curl de /servicios/api usa una ruta y valores que el contrato admite', () => {
  const page = read('src/app/servicios/api/page.tsx');
  const curls = [...page.matchAll(/"\$\{BASE\}\/([^"?]+)\??([^"]*)"/gu)];
  assert.ok(curls.length >= 3, 'faltan ejemplos curl');
  for (const [, route = '', query = ''] of curls) checkExample(route, query);
  // El ejemplo que daba un archivo vacío ya no está.
  assert.doesNotMatch(page, /familia=Farmacias/u);
  assert.doesNotMatch(page, /"familia": "Farmacias"/u);
});

test('los ejemplos de Python y de Power Query piden valores que el contrato admite', () => {
  const page = read('src/app/servicios/api/page.tsx');
  const python = /todas_las_filas\("(\w+)",([^)]*)\)/u.exec(page);
  assert.ok(python, 'falta la llamada de Python');
  const kwargs = [...(python[2] ?? '').matchAll(/(\w+)=(?:"([^"]*)"|(\d+))/gu)].map(
    (one) => `${one[1]}=${encodeURIComponent(one[2] ?? one[3] ?? '')}`,
  );
  assert.ok(kwargs.length >= 2, 'no se leyeron los parámetros de Python');
  checkExample(python[1] ?? '', kwargs.join('&'));
  const power = /Consulta = \[([^\]]*)\]/u.exec(page);
  assert.ok(power, 'falta la consulta de Power Query');
  const pairs = [...(power[1] ?? '').matchAll(/(\w+) = "([^"]*)"/gu)].map(
    (one) => `${one[1]}=${encodeURIComponent(one[2] ?? '')}`,
  );
  assert.ok(pairs.length >= 2, 'no se leyeron los parámetros de Power Query');
  checkExample('lugares', pairs.join('&'));
});

test('el JSON de muestra de lugares usa la familia real y no afirma un grupo sin medir', () => {
  const page = read('src/app/servicios/api/page.tsx');
  const sample = /const LUGARES = `([\s\S]*?)`;/u.exec(page)?.[1] ?? '';
  assert.match(sample, /"familia": "FARMACIA"/u);
  // El grupo de cada familia lo da el catálogo; no se pone uno como cierto sin haberlo leído.
  assert.doesNotMatch(sample, /"grupo": "[A-Z]+"/u);
});

test('la página no manda a una ruta que no existe y cuenta bien el 404 de catálogos', () => {
  const page = read('src/app/servicios/api/page.tsx');
  assert.ok(routeFiles().includes('/api/v1/catalogos'), 'la página cita /api/v1/catalogos');
  assert.match(page, /ruta="\/api\/v1\/catalogos"/u);
  assert.match(page, /un nombre que no existe es un 404/u);
  assert.doesNotMatch(page, /nombre<\/code> es uno de[^.]*Otro nombre es un 400/u);
});
