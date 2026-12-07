/*
 * El tablero frente a un NÚCLEO ANTERIOR (dependencia de despliegue: núcleo
 * primero, tablero después). Un núcleo viejo valida con `.strict()` y contesta
 * 400 `VALIDATION_ERROR` con `details.issues`:
 *  - al activar, `purpose` es un campo desconocido: el tablero reintenta UNA
 *    vez sin él y el enlace sigue sirviendo;
 *  - al registrar un pago, `method`/`reason` desconocidos o un pago sin
 *    `coversUntil` (obligatorio allí): el operador lee que hay que desplegar el
 *    núcleo primero, no «revisar los datos».
 *
 * `activateAccount` corre con el módulo REAL del servidor y el cliente real del
 * núcleo; solo `fetch` es simulado. Nada sale a la red.
 *
 * Correr con: node --test tests/unit/nucleo-viejo.test.mjs
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, test } from 'node:test';

await import('./_resolver-ts.mjs');
const { adminRefusal, outdatedCoreRefusal, refusesUnknownField, unknownFieldsOf, buildPaymentBody } = await import(
  '../../src/lib/cuenta/admin-puro.ts'
);
const { activateAccount } = await import('../../src/lib/cuenta/servidor.ts');

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const fetchOriginal = globalThis.fetch;
const consola = { warn: console.warn, error: console.error };
let llamadas;

beforeEach(() => {
  process.env.CORE_API_URL = 'http://nucleo.interno:3000';
  process.env.ADMIN_JWT_PRIVATE_KEY = PEM;
  llamadas = [];
  console.warn = () => {};
  console.error = () => {};
});
afterEach(() => {
  globalThis.fetch = fetchOriginal;
  Object.assign(console, consola);
});

/** El 400 que da el filtro de errores del núcleo para un cuerpo con campos que su esquema estricto no conoce. */
const desconocido = (...claves) => ({
  error: {
    code: 'VALIDATION_ERROR',
    message: 'Validation failed',
    details: {
      issues: [{ code: 'unrecognized_keys', path: [], message: `Unrecognized key${claves.length > 1 ? 's' : ''}: ${claves.map((c) => `"${c}"`).join(', ')}` }],
    },
  },
});
const falla = (status, cuerpo) => ({ ok: false, status, json: async () => cuerpo });
const bien = (cuerpo, status = 200) => ({ ok: true, status, json: async () => cuerpo });
const ACTIVADA = { data: { account: { subscriberAccountId: 'cuenta-1' }, member: null }, meta: {} };

/* ------------------------------------------------------ activar (purpose) */

test('activar con núcleo viejo: 400 por `purpose` desconocido y se reintenta UNA vez sin él', async () => {
  globalThis.fetch = async (url, init) => {
    llamadas.push({ url: String(url), cuerpo: JSON.parse(init.body) });
    return llamadas.length === 1 ? falla(400, desconocido('purpose')) : bien(ACTIVADA);
  };
  const resultado = await activateAccount('t'.repeat(43), 'una-clave-larga-1', '2026-12-06', 'RESET');
  assert.equal(resultado.ok, true, 'el enlace sirve aunque el núcleo sea viejo');
  assert.equal(llamadas.length, 2);
  assert.equal(llamadas[0].cuerpo.purpose, 'RESET', 'el primer intento lleva el propósito');
  assert.ok(!('purpose' in llamadas[1].cuerpo), 'el reintento no lo lleva');
  assert.deepEqual(Object.keys(llamadas[1].cuerpo).sort(), ['password', 'termsVersion', 'token']);
});

test('activar con núcleo nuevo: una sola llamada, con `purpose`', async () => {
  globalThis.fetch = async (url, init) => {
    llamadas.push({ cuerpo: JSON.parse(init.body) });
    return bien(ACTIVADA);
  };
  assert.equal((await activateAccount('t'.repeat(43), 'una-clave-larga-1', '2026-12-06', 'ACTIVATE')).ok, true);
  assert.equal(llamadas.length, 1);
  assert.equal(llamadas[0].cuerpo.purpose, 'ACTIVATE');
});

test('un 400 que NO es por `purpose` (token inválido) no se reintenta, y el reintento se hace una sola vez', async () => {
  globalThis.fetch = async () => {
    llamadas.push(1);
    return falla(400, { error: { code: 'VALIDATION_ERROR', details: { issues: [{ code: 'too_small', path: ['password'], message: 'Too small' }] } } });
  };
  const resultado = await activateAccount('t'.repeat(43), 'corta', '2026-12-06', 'RESET');
  assert.equal(resultado.ok, false);
  assert.equal(llamadas.length, 1, 'otro motivo de 400: sin reintento');

  llamadas = [];
  globalThis.fetch = async () => {
    llamadas.push(1);
    return falla(400, desconocido('purpose'));
  };
  assert.equal((await activateAccount('t'.repeat(43), 'una-clave-larga-1', '2026-12-06', 'RESET')).ok, false);
  assert.equal(llamadas.length, 2, 'si aun sin `purpose` falla, no hay un tercer intento');
});

test('sin propósito en el enlace no hay nada que quitar: un 400 desconocido no se reintenta', async () => {
  globalThis.fetch = async () => {
    llamadas.push(1);
    return falla(400, desconocido('otra'));
  };
  await activateAccount('t'.repeat(43), 'una-clave-larga-1', '2026-12-06');
  assert.equal(llamadas.length, 1);
});

/* ------------------------------------------------- registrar pago (nuevo) */

const rechazo = (status, cuerpo) => ({ status, code: cuerpo.error.code, message: cuerpo.error.message, details: cuerpo.error.details });

test('un pago con `method` desconocido para el núcleo: mensaje claro, «desplegar el núcleo primero»', () => {
  const rechazado = adminRefusal(rechazo(400, desconocido('method')));
  assert.equal(rechazado.code, 'CORE_OUTDATED');
  assert.equal(rechazado.status, 502);
  assert.match(rechazado.message, /El núcleo aún no soporta los campos «method»/u);
  assert.match(rechazado.message, /desplegar el núcleo primero/u);
  assert.doesNotMatch(rechazado.message, /Revisarlos/u);
});

test('`method` y `reason` juntos se nombran los dos; sin nombres se dice de todos modos', () => {
  const dos = adminRefusal(rechazo(400, desconocido('method', 'reason')));
  assert.match(dos.message, /«method», «reason»/u);
  const sinNombres = adminRefusal(
    rechazo(400, { error: { code: 'VALIDATION_ERROR', message: 'x', details: { issues: [{ code: 'unrecognized_keys', path: [], message: 'campos extra' }] } } }),
  );
  assert.equal(sinNombres.code, 'CORE_OUTDATED');
  assert.match(sinNombres.message, /los campos que este tablero manda/u);
});

test('un núcleo que exige coversUntil (el pago nuevo no lo manda): también CORE_OUTDATED', () => {
  const rechazado = adminRefusal(
    rechazo(400, {
      error: { code: 'VALIDATION_ERROR', message: 'x', details: { issues: [{ code: 'invalid_type', path: ['coversUntil'], message: 'Invalid input: expected string, received undefined' }] } },
    }),
  );
  assert.equal(rechazado.code, 'CORE_OUTDATED');
  assert.match(rechazado.message, /sin «Cubre hasta»/u);
  assert.match(rechazado.message, /desplegar el núcleo primero/u);
});

test('los otros 400 y 422 siguen con su mensaje de siempre', () => {
  const otro = adminRefusal(rechazo(400, { error: { code: 'VALIDATION_ERROR', message: 'x', details: { issues: [{ code: 'too_small', path: ['reference'], message: 'x' }] } } }));
  assert.equal(otro.code, 'VALIDATION_ERROR');
  assert.equal(outdatedCoreRefusal({ status: 400, code: 'VALIDATION_ERROR' }), null);
  assert.equal(unknownFieldsOf({ status: 409, code: 'X', details: desconocido('method').error.details }), null, 'solo 400 y 422');
  assert.equal(refusesUnknownField({ status: 400, code: 'X', details: desconocido('method').error.details }, 'purpose'), false);
  // El cuerpo que arma el tablero es justamente el que un núcleo viejo no entiende.
  assert.ok('method' in buildPaymentBody({ amountBob: 150, reference: 'ABC12345' }));
});
