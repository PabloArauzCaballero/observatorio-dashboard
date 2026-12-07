/*
 * El cableado del middleware: el archivo REAL `src/middleware.ts`, con
 * `NextRequest` de verdad, y no solo la decisión pura de `portal-host.ts`.
 *
 * También fija el CONTRATO con la rama `fix/api-v1-limites`: el 405 de los
 * métodos que `/api/v1` no admite va ANTES del bloque del portal.
 *
 * Correr con: node --test tests/unit/middleware.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

await import('./_resolver-ts.mjs');
const { middleware, config } = await import('../../src/middleware.ts');
const { NextRequest } = await import('next/server');

const PORTAL = 'portal.test.datosbolivia.com';
const pedir = (ruta, headers = {}, method = 'GET') =>
  new NextRequest(`http://localhost:3000${ruta}`, { method, headers });
const enElPortal = (extra = {}) => ({ 'x-forwarded-host': PORTAL, 'x-forwarded-proto': 'https', ...extra });

const conPortal = (valor, fn) => {
  const antes = process.env.ADMIN_HOST;
  if (valor === undefined) delete process.env.ADMIN_HOST;
  else process.env.ADMIN_HOST = valor;
  try {
    return fn();
  } finally {
    if (antes === undefined) delete process.env.ADMIN_HOST;
    else process.env.ADMIN_HOST = antes;
  }
};

test('sin ADMIN_HOST el middleware no hace nada', () => {
  const res = conPortal(undefined, () => middleware(pedir('/', enElPortal())));
  assert.equal(res.headers.get('x-middleware-next'), '1');
  assert.equal(res.headers.get('location'), null);
});

test('en el host del portal, la raíz redirige al login con el host y el esquema públicos', () => {
  const res = conPortal(PORTAL, () => middleware(pedir('/', enElPortal())));
  assert.equal(res.status, 307);
  assert.equal(res.headers.get('location'), `https://${PORTAL}/admin/login`);
});

test('en el host del portal, /admin y los enlaces de cliente siguen su camino', () => {
  for (const ruta of ['/admin/login', '/api/admin/jwks', '/cuenta/activar?token=abc', '/api/cuenta/recuperar']) {
    const res = conPortal(PORTAL, () => middleware(pedir(ruta, enElPortal())));
    assert.equal(res.headers.get('x-middleware-next'), '1', ruta);
  }
});

test('el sitio público no se toca aunque ADMIN_HOST esté fijada', () => {
  const res = conPortal(PORTAL, () => middleware(pedir('/', { 'x-forwarded-host': 'datosbolivia.com' })));
  assert.equal(res.headers.get('x-middleware-next'), '1');
});

test('cabeceras basura (proto inventado, puerto fuera de rango) no lanzan: sin 500', () => {
  const conProtoRaro = conPortal(PORTAL, () => middleware(pedir('/', enElPortal({ 'x-forwarded-proto': 'javascript' }))));
  assert.equal(conProtoRaro.headers.get('location'), `https://${PORTAL}/admin/login`);
  const conPuertoRaro = conPortal(PORTAL, () =>
    middleware(pedir('/', { 'x-forwarded-host': `${PORTAL}:99999`, 'x-forwarded-proto': 'https' })),
  );
  assert.equal(conPuertoRaro.headers.get('x-middleware-next'), '1');
});

test('el matcher excluye los estáticos de Next', () => {
  assert.deepEqual(config.matcher, ['/((?!_next/static|_next/image).*)']);
});

/* ---------------------------- Contrato con #25 ---------------------------- */

// Se EJECUTA el middleware real: lo que importa es qué responde, no cómo está escrito.

test('/api/v1 con un método que no lee: 405 JSON con Allow, sea cual sea el host', () => {
  for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    const res = conPortal(undefined, () => middleware(pedir('/api/v1/series', {}, metodo)));
    assert.equal(res.status, 405, metodo);
    assert.equal(res.headers.get('allow'), 'GET, HEAD, OPTIONS', metodo);
    assert.match(res.headers.get('content-type') ?? '', /application\/json/u, metodo);
  }
  // `/api/v1` a secas también.
  assert.equal(conPortal(undefined, () => middleware(pedir('/api/v1', {}, 'POST'))).status, 405);
});

test('el 405 de /api/v1 va ANTES de decidir lo del portal: en el host del portal sigue siendo 405, no un redirect', () => {
  const res = conPortal(PORTAL, () => middleware(pedir('/api/v1/series', enElPortal(), 'POST')));
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('location'), null);
  // Control: el mismo camino con GET en el host del portal SÍ lo decide el portal (no es ruta del portal).
  const lectura = conPortal(PORTAL, () => middleware(pedir('/api/v1/series', enElPortal(), 'GET')));
  assert.equal(lectura.status, 307);
  assert.equal(lectura.headers.get('location'), `https://${PORTAL}/admin/login`);
});

test('/api/v1 con GET, HEAD y OPTIONS no se toca fuera del portal; y otras rutas no reciben el 405', () => {
  for (const metodo of ['GET', 'HEAD', 'OPTIONS']) {
    const res = conPortal(undefined, () => middleware(pedir('/api/v1/series', {}, metodo)));
    assert.equal(res.headers.get('x-middleware-next'), '1', metodo);
  }
  // Un POST a otra ruta (la cuenta, el portal) no es asunto del 405 de la API.
  const otra = conPortal(undefined, () => middleware(pedir('/api/cuenta/recuperar', {}, 'POST')));
  assert.equal(otra.headers.get('x-middleware-next'), '1');
});

// El comentario del contrato no se puede ejecutar: es lectura del archivo, y es la única prueba de texto que queda.
const fuente = readFileSync(new URL('../../src/middleware.ts', import.meta.url), 'utf8');

test('el comentario documenta el contrato para quien integre las dos ramas', () => {
  assert.match(fuente, /CONTRATO con la rama `fix\/api-v1-limites`/);
  assert.match(fuente, /PRIMERA\s+\* sentencia/);
});
