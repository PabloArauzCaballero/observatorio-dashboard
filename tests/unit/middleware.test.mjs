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

const fuente = readFileSync(new URL('../../src/middleware.ts', import.meta.url), 'utf8');

test('la firma admite una Response de la API (405 de /api/v1) además de NextResponse', () => {
  assert.match(fuente, /middleware\(request: NextRequest\): NextResponse \| Response/);
});

test('el 405 de /api/v1, si ya está integrado, es la PRIMERA sentencia y va antes del portal', () => {
  const cuerpo = fuente.slice(fuente.indexOf('export function middleware'));
  const alPortal = cuerpo.indexOf('portalDecisionFor');
  assert.ok(alPortal > 0, 'el middleware llama a portalDecisionFor');
  const el405 = cuerpo.indexOf('methodNotAllowedResponse(request.method)');
  if (el405 === -1) return; // #25 todavía no está integrada: solo rige la firma y el comentario del contrato.
  assert.ok(el405 < alPortal, 'el 405 de /api/v1 va antes de decidir lo del portal');
  const antes = cuerpo.slice(cuerpo.indexOf('{') + 1, el405);
  // Nada ejecutable entre la apertura de la función y el 405, salvo sacar la ruta.
  assert.doesNotMatch(antes.replace(/const \{ pathname: path \} = request\.nextUrl;/u, ''), /portalDecisionFor|NextResponse\./u);
});

test('el comentario documenta el contrato para quien integre las dos ramas', () => {
  assert.match(fuente, /CONTRATO con la rama `fix\/api-v1-limites`/);
  assert.match(fuente, /PRIMERA\s+\* sentencia/);
});
