/*
 * El middleware REAL (`src/middleware.ts`) ejecutado con `NextRequest` de verdad:
 * el 405 JSON de `/api/v1` para los métodos que la API no lee, y que sale ANTES
 * de decidir lo del portal. Sustituye a una prueba que leía el fuente con
 * expresiones regulares (V2-25).
 *
 * Correr con: node --test tests/unit/api-v1-middleware.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import './_api-v1-harness.mjs';

const { middleware } = await import('../../src/middleware.ts');
const { NextRequest } = await import('next/server');

const PORTAL = 'portal.datosbolivia.test';
const pedir = (ruta, method = 'GET', headers = {}) =>
  new NextRequest(`http://localhost:3000${ruta}`, { method, headers });

/** Corre `fn` con ADMIN_HOST fijada (o sin ella) y la deja como estaba. */
function conPortal(valor, fn) {
  const antes = process.env.ADMIN_HOST;
  if (valor === undefined) delete process.env.ADMIN_HOST;
  else process.env.ADMIN_HOST = valor;
  try {
    return fn();
  } finally {
    if (antes === undefined) delete process.env.ADMIN_HOST;
    else process.env.ADMIN_HOST = antes;
  }
}

test('un método que /api/v1 no lee recibe un 405 en JSON con `Allow`, también en /api/v1 y /api/v1/ a secas', async () => {
  for (const ruta of ['/api/v1/series', '/api/v1', '/api/v1/', '/api/v1/aduana']) {
    for (const metodo of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const respuesta = conPortal(undefined, () => middleware(pedir(ruta, metodo)));
      assert.equal(respuesta.status, 405, `${metodo} ${ruta}`);
      assert.equal(respuesta.headers.get('allow'), 'GET, HEAD, OPTIONS', `${metodo} ${ruta}`);
      assert.match(respuesta.headers.get('content-type') ?? '', /^application\/json/u);
      const cuerpo = await respuesta.json();
      assert.equal(typeof cuerpo.error, 'string');
    }
  }
});

test('el 405 sale ANTES de decidir lo del portal: en el host del portal sigue siendo 405 y no una redirección', () => {
  const enElPortal = { 'x-forwarded-host': PORTAL, 'x-forwarded-proto': 'https' };
  const respuesta = conPortal(PORTAL, () => middleware(pedir('/api/v1/series', 'POST', enElPortal)));
  assert.equal(respuesta.status, 405);
  assert.equal(respuesta.headers.get('location'), null);
  // Control: la misma ruta con GET en ese host SÍ la decide el portal (no es una ruta suya): redirige al acceso.
  const lectura = conPortal(PORTAL, () => middleware(pedir('/api/v1/series', 'GET', enElPortal)));
  assert.equal(lectura.status, 307);
  assert.equal(lectura.headers.get('location'), `https://${PORTAL}/admin/login`);
});

test('GET, HEAD y OPTIONS de /api/v1 pasan de largo; un POST a otra ruta tampoco recibe el 405 de la API', () => {
  for (const metodo of ['GET', 'HEAD', 'OPTIONS']) {
    const respuesta = conPortal(undefined, () => middleware(pedir('/api/v1/series', metodo)));
    assert.equal(respuesta.headers.get('x-middleware-next'), '1', metodo);
  }
  const otra = conPortal(undefined, () => middleware(pedir('/api/cuenta/recuperar', 'POST')));
  assert.equal(otra.headers.get('x-middleware-next'), '1');
  // Un camino que solo empieza igual no es de la API.
  const parecido = conPortal(undefined, () => middleware(pedir('/api/v10/series', 'POST')));
  assert.equal(parecido.headers.get('x-middleware-next'), '1');
});
