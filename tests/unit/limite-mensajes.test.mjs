/*
 * Qué dicen los paneles cuando una ruta responde 429 (tope por dirección) o 402
 * (puerta de planes): estado + cuerpo + Retry-After -> aviso. Pura.
 *
 * Correr con: node --test tests/unit/limite-mensajes.test.mjs
 */
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
register(
  'data:text/javascript,' +
    encodeURIComponent(`
import { pathToFileURL } from 'node:url';
const SRC = ${JSON.stringify(SRC)};
export async function resolve(specifier, context, next) {
  if (specifier.startsWith('@/')) return next(pathToFileURL(SRC + specifier.slice(2) + '.ts').href, context);
  return next(specifier, context);
}`),
);

const { avisoDeLimite, avisoDeError, leerAvisoDeLimite, LimiteError, RUTA_DE_PLANES } =
  await import('../../src/lib/limite-mensajes.ts');

test('429 de una ruta del rodeo: usa su mensaje, que ya dice la espera, y la espera en segundos', () => {
  const aviso = avisoDeLimite(
    429,
    {
      error: 'Demasiadas consultas (900 por hora). Vuelva a intentar en 10 minutos.',
      reintentarEnSegundos: 600,
      servicios: '/servicios',
    },
    '600',
  );
  assert.equal(aviso.tipo, 'tope');
  assert.equal(aviso.esperaSegundos, 600);
  assert.equal(aviso.mensaje, 'Demasiadas consultas (900 por hora). Vuelva a intentar en 10 minutos.');
  assert.equal(aviso.planes, '/servicios');
});

test('429 del mapa de lugares (sin espera en el cuerpo): se añade el tiempo del Retry-After', () => {
  const aviso = avisoDeLimite(
    429,
    { error: 'Se alcanzó el límite de consultas al mapa por hora.', servicios: '/servicios' },
    '900',
  );
  assert.equal(aviso.tipo, 'tope');
  assert.equal(aviso.esperaSegundos, 900);
  assert.match(aviso.mensaje, /límite de consultas al mapa por hora/u);
  assert.match(aviso.mensaje, /Vuelva a intentar en 15 minutos\./u);
});

test('429 sin cuerpo ni Retry-After: mensaje genérico de tope, sin inventar una espera', () => {
  const aviso = avisoDeLimite(429, null, null);
  assert.equal(aviso.tipo, 'tope');
  assert.equal(aviso.esperaSegundos, null);
  assert.match(aviso.mensaje, /límite gratuito de consultas por hora/u);
  assert.doesNotMatch(aviso.mensaje, /Vuelva a intentar en/u);
  assert.equal(aviso.planes, RUTA_DE_PLANES);
});

test('429 con una espera de horas se dice en horas', () => {
  const aviso = avisoDeLimite(429, { error: 'Tope diario.' }, '72000');
  assert.match(aviso.mensaje, /20 horas/u);
});

test('402 de «todos»: es el aviso de planes, sin espera', () => {
  const aviso = avisoDeLimite(
    402,
    { error: 'Ver todos los lugares es parte de los planes.', servicios: '/servicios' },
    null,
  );
  assert.equal(aviso.tipo, 'planes');
  assert.equal(aviso.esperaSegundos, null);
  assert.match(aviso.mensaje, /parte de los planes/u);
  assert.match(avisoDeLimite(402, {}, null).mensaje, /planes de DatosBolivia\.com/u);
});

test('las caídas no son un tope: 5xx, 404, 400 y 200 no dan aviso', () => {
  for (const estado of [200, 400, 404, 500, 502, 503]) {
    assert.equal(avisoDeLimite(estado, { error: 'x' }, '60'), null, String(estado));
  }
});

test('un Retry-After que no es un número de segundos se ignora', () => {
  assert.equal(avisoDeLimite(429, {}, 'Wed, 21 Oct 2026 07:28:00 GMT').esperaSegundos, null);
  assert.equal(avisoDeLimite(429, {}, '0').esperaSegundos, null);
  assert.equal(avisoDeLimite(429, {}, '-5').esperaSegundos, null);
});

test('leerAvisoDeLimite lee estado, cuerpo y encabezado de un Response; un cuerpo roto no lanza', async () => {
  const con429 = Response.json(
    { error: 'Tope.', reintentarEnSegundos: 120 },
    { status: 429, headers: { 'Retry-After': '120' } },
  );
  const aviso = await leerAvisoDeLimite(con429);
  assert.equal(aviso.esperaSegundos, 120);
  const roto = new Response('<html>', { status: 429, headers: { 'Retry-After': '30' } });
  const avisoRoto = await leerAvisoDeLimite(roto);
  assert.equal(avisoRoto.tipo, 'tope');
  assert.equal(avisoRoto.esperaSegundos, 30);
  assert.equal(await leerAvisoDeLimite(new Response('x', { status: 500 })), null);
});

test('LimiteError lleva el aviso hasta el catch de un panel; otros errores no', () => {
  const aviso = avisoDeLimite(429, { error: 'Tope.' }, '60');
  assert.equal(avisoDeError(new LimiteError(aviso)), aviso);
  assert.equal(avisoDeError(new Error('HTTP 500')), null);
  assert.equal(avisoDeError('texto'), null);
});
