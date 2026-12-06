/*
 * La lectura de ADMIN_OPERATORS: una lista mal escrita deja el portal sin
 * operadores, pero ya no en silencio. El veredicto dice qué pasó y nunca
 * incluye el contenido (sales y digests).
 *
 * Correr con: node --test tests/unit/operadores.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseOperators } from '../../src/lib/admin/operators-puro.ts';

const operador = (extra = {}) => ({
  subject: 'pablo',
  name: 'Pablo',
  roles: ['SUBSCRIPTION_ADMIN'],
  salt: 'aa'.repeat(16),
  digest: 'bb'.repeat(64),
  ...extra,
});

test('una lista correcta se lee entera y cuenta los SUBSCRIPTION_ADMIN', () => {
  const { operators, report } = parseOperators(
    JSON.stringify([operador(), operador({ subject: 'ana', roles: ['ADMIN_READER'] })]),
  );
  assert.equal(operators.length, 2);
  assert.equal(report.state, 'ok');
  assert.equal(report.count, 2);
  assert.equal(report.subscriptionAdmins, 1);
  assert.deepEqual(report.rejected, []);
});

test('sin variable o en blanco: sin operadores y lo dice', () => {
  for (const raw of [undefined, '', '   ']) {
    const { operators, report } = parseOperators(raw);
    assert.deepEqual(operators, []);
    assert.equal(report.state, 'missing');
    assert.match(report.message, /ADMIN_OPERATORS no está definida/);
  }
});

test('JSON roto: roster vacío, estado malformed y mensaje claro', () => {
  const { operators, report } = parseOperators("[{'subject':'pablo'}]");
  assert.deepEqual(operators, []);
  assert.equal(report.state, 'malformed');
  assert.match(report.message, /no es JSON válido/);
  assert.match(report.message, /SIN operadores/);
});

test('JSON que no es una lista', () => {
  const { operators, report } = parseOperators(JSON.stringify(operador()));
  assert.deepEqual(operators, []);
  assert.equal(report.state, 'not-a-list');
});

test('entradas incompletas se descartan y se cuentan por posición', () => {
  const { operators, report } = parseOperators(
    JSON.stringify([
      operador(),
      { subject: 'sin-digest', name: 'X', roles: [], salt: 's' },
      null,
      operador({ subject: 'b' }),
    ]),
  );
  assert.equal(operators.length, 2);
  assert.equal(report.state, 'partial');
  assert.deepEqual(report.rejected, [2, 3]);
  assert.match(report.message, /posición 2, 3/);
});

test('ninguna entrada válida: estado empty; una lista vacía también', () => {
  const todasMalas = parseOperators(JSON.stringify([{ subject: 'x' }, 7]));
  assert.equal(todasMalas.report.state, 'empty');
  assert.deepEqual(todasMalas.report.rejected, [1, 2]);
  assert.equal(todasMalas.operators.length, 0);

  const vacia = parseOperators('[]');
  assert.equal(vacia.report.state, 'empty');
  assert.match(vacia.report.message, /lista vacía/);
});

test('un rol que no es cadena invalida la entrada', () => {
  const { report } = parseOperators(
    JSON.stringify([operador({ roles: ['SUBSCRIPTION_ADMIN', 3] })]),
  );
  assert.equal(report.state, 'empty');
});

test('el veredicto nunca repite sales ni digests', () => {
  const secreto = operador();
  const casos = [
    JSON.stringify([secreto, { ...secreto, roles: 5 }]),
    JSON.stringify([{ ...secreto, roles: 5 }]),
    `${JSON.stringify([secreto])}}`,
  ];
  for (const raw of casos) {
    const { report } = parseOperators(raw);
    assert.ok(!report.message.includes(secreto.salt));
    assert.ok(!report.message.includes(secreto.digest));
  }
});
