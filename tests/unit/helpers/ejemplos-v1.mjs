/*
 * Los ejemplos de la documentación de la API contra el contrato real de cada ruta.
 *
 * Los usan `api-v1-catalogos.test.mjs` (los de la página `/servicios/api`) y
 * `guia-api.test.mjs` (los de la guía y la colección de Postman): un valor que
 * la API rechazaría no puede publicarse en ninguno de los dos sitios. Solo
 * importa módulos sin dependencias de Next, para correr con `node --test` a secas.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { CATALOG_NAMES } from '../../../src/lib/api-v1/catalogo.ts';
// `contrato.ts` importa `@/lib/csv-seguro`: se carga dinamico, con los ganchos de quien importa este
// archivo (`_api-v1-harness.mjs` o `helpers/cargar.mjs`) ya registrados. Una importacion estatica se
// resolveria antes de que corran.
const {
  SERIES_SOURCES,
  parseDateParam,
  parseFormat,
  parseListParam,
  parsePageSize,
  parseTextParam,
  parseYearParam,
} = await import('../../../src/lib/api-v1/contrato.ts');
import { DIMENSIONS } from '../../../src/lib/trade-records-query.ts';

export const ROOT = join(import.meta.dirname, '..', '..', '..');
export const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const V1 = join(ROOT, 'src', 'app', 'api', 'v1');

/**
 * Todas las `route.ts` de /api/v1, como la ruta pública que sirven. Los
 * comodines (`[...ruta]`, `[[...ruta]]`: el 404 de la API) no son una ruta
 * documentable y se saltan.
 */
export function routeFiles(dir = V1, prefix = '/api/v1') {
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

/**
 * El código que lee los parámetros de una ruta: su `route.ts` y, cuando la ruta
 * delega la lectura (el catálogo de series), el módulo al que delega.
 */
export function fuenteDeRuta(archivo) {
  const delegados = {
    'src/app/api/v1/series/route.ts': ['src/lib/api-v1/series.ts'],
    'src/app/api/v1/series/[codigo]/route.ts': ['src/lib/api-v1/series.ts'],
  };
  return [archivo, ...(delegados[archivo] ?? [])].map((ruta) => read(ruta)).join('\n');
}

export function rowsOf(query) {
  return [...new URLSearchParams(query)];
}

/** Un parámetro con el contrato real de la ruta (los mismos lectores y topes), o un error de qué falla. */
export function checkValue(folder, name, value) {
  const limits = (route) => {
    const file = read(`src/app/api/v1/${route}/route.ts`);
    const num = (constant) => Number(new RegExp(`const ${constant} = (\\d+)`, 'u').exec(file)?.[1]);
    return { cities: num('MAX_CITIES'), families: num('MAX_FAMILIES'), values: num('MAX_VALUES') };
  };
  const ok = (parsed) => assert.ok(parsed.ok, `${folder}?${name}=${value}: ${parsed.error}`);
  if (folder === 'aduana' && name === 'por') return assert.ok(DIMENSIONS.includes(value), `aduana?por=${value} no es una dimensión`);
  if (folder === 'aduana' && name === 'flujo') return assert.ok(['X', 'M'].includes(value), `aduana?flujo=${value}`);
  if (folder === 'aduana' && (name === 'desde' || name === 'hasta')) return ok(parseYearParam(name, value, 1990, 2100));
  if (folder === 'series' && name === 'fuente') return assert.ok(SERIES_SOURCES.includes(value), `series?fuente=${value}`);
  if (folder === 'series' && name === 'buscar') return ok(parseTextParam(name, value, 120));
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

export function checkExample(route, query) {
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
      const file = fuenteDeRuta(`src/app/api/v1/${folder}/route.ts`);
      assert.match(file, new RegExp(`['"]${name}['"]`, 'u'), `«${name}» no lo lee /${folder}`);
    }
    checkValue(first, name, value);
  }
}

/**
 * Los ejemplos de un texto de documentación (la guía, por ejemplo): cada `curl`
 * con una dirección de la API, la llamada de Python y la consulta de Power
 * Query. Devuelve cuántos de cada uno encontró, para que la prueba exija que
 * los haya.
 */
export function comprobarEjemplos(texto) {
  const curls = [...texto.matchAll(/"https:\/\/datosbolivia\.com\/api\/v1\/([^"?]+)\??([^"]*)"/gu)];
  for (const [, route = '', query = ''] of curls) checkExample(route, query);

  const python = /todas_las_filas\("(\w+)",([^)]*)\)/u.exec(texto);
  if (python) {
    const kwargs = [...(python[2] ?? '').matchAll(/(\w+)=(?:"([^"]*)"|(\d+))/gu)].map(
      (one) => `${one[1]}=${encodeURIComponent(one[2] ?? one[3] ?? '')}`,
    );
    checkExample(python[1] ?? '', kwargs.join('&'));
  }

  const power = /Consulta = \[([^\]]*)\]/u.exec(texto);
  if (power) {
    const pairs = [...(power[1] ?? '').matchAll(/(\w+) = "([^"]*)"/gu)].map(
      (one) => `${one[1]}=${encodeURIComponent(one[2] ?? '')}`,
    );
    checkExample('lugares', pairs.join('&'));
  }
  return { curls: curls.length, python: Boolean(python), power: Boolean(power) };
}
