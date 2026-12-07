/*
 * Los contratos del portal y de la cuenta con el núcleo (#155 pagos, #153
 * seguridad): el mensaje propio de cada rechazo, la forma del cuerpo de un pago,
 * el libro de pagos con sus reversos, el propósito de los enlaces y la respuesta
 * neutra de una invitación.
 *
 * Correr con: node --test tests/unit/admin-contratos.test.mjs
 *
 * Todo es puro: ninguna prueba abre red ni toca el núcleo. Lo que prueban es lo
 * que ESTE lado decide con lo que el núcleo contesta; que el núcleo conteste eso
 * lo prueba su propio CI.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  INVITATION_NEUTRAL,
  OPERATION_MIN,
  PAYMENT_METHOD,
  adminRefusal,
  amountText,
  buildLedger,
  buildPaymentBody,
  cleanReference,
  coverageOverrideProblem,
  eventLine,
  invitationAnswer,
  invitationToken,
  inviteRefusal,
  keyRefusal,
  linkWithPurpose,
  operationProblem,
  paymentSetupProblems,
  purposeFromBody,
  purposeFromParam,
  reasonOf,
  referenceKey,
} from '../../src/lib/cuenta/admin-puro.ts';
import { claveReferencia, formatAmount, PAGO_DEFAULTS } from '../../src/lib/cobro-puro.ts';
import { PLANS } from '../../src/lib/plans.ts';
import { ACCOUNT_FRESH_MS, createFreshMemory } from '../../src/lib/cuenta/memoria-puro.ts';

const failure = (status, details, code = 'X') => ({ status, code, message: 'English text from the core', details });
const planName = (code) => PLANS.find((plan) => plan.code === code)?.nombre ?? code;

/* ------------------------------------------------- rechazos del operador */

test('referencia repetida: 409 propio, con la cuenta y el pago que ya la tienen y nada más', () => {
  const refusal = adminRefusal(
    failure(409, {
      reason: 'PAYMENT_REFERENCE_DUPLICATE',
      existingPaymentId: '11111111-1111-4111-8111-111111111111',
      existingSubscriberAccountId: '22222222-2222-4222-8222-222222222222',
      leaked: 'dato que no debe salir',
    }),
  );
  assert.equal(refusal.status, 409);
  assert.equal(refusal.code, 'PAYMENT_REFERENCE_DUPLICATE');
  assert.match(refusal.message, /número de operación de Yape ya está registrado/u);
  assert.deepEqual(refusal.details, {
    existingPaymentId: '11111111-1111-4111-8111-111111111111',
    existingSubscriberAccountId: '22222222-2222-4222-8222-222222222222',
  });
  assert.doesNotMatch(refusal.message, /English text/u);
});

test('referencia repetida sin datos de la cuenta: igual se explica, sin inventar enlace', () => {
  const refusal = adminRefusal(failure(409, { reason: 'PAYMENT_REFERENCE_DUPLICATE' }));
  assert.equal(refusal.code, 'PAYMENT_REFERENCE_DUPLICATE');
  assert.deepEqual(refusal.details, {});
});

test('monto distinto del de lista: 422 propio con el precio de lista, el monto, el plan y el periodo', () => {
  const refusal = adminRefusal(
    failure(422, {
      reason: 'PAYMENT_AMOUNT_MISMATCH',
      amountBob: 1400,
      listPriceBob: '1500.00',
      planCode: 'profesional',
      billingPeriod: 'MONTHLY',
    }),
    { planName },
  );
  assert.equal(refusal.status, 422);
  assert.equal(refusal.code, 'PAYMENT_AMOUNT_MISMATCH');
  assert.match(refusal.message, /Bs 1\.400,00/u);
  assert.match(refusal.message, /Bs 1\.500,00/u);
  assert.match(refusal.message, /Profesional mensual/u);
  assert.match(refusal.message, /confirmar la diferencia/u);
  assert.deepEqual(refusal.details, {
    listPriceBob: 1500,
    amountBob: 1400,
    planCode: 'profesional',
    billingPeriod: 'MONTHLY',
  });
});

test('monto distinto: si faltan datos no se inventan cifras', () => {
  const refusal = adminRefusal(failure(422, { reason: 'PAYMENT_AMOUNT_MISMATCH' }));
  assert.equal(refusal.code, 'PAYMENT_AMOUNT_MISMATCH');
  assert.doesNotMatch(refusal.message, /Bs \d/u);
  assert.deepEqual(refusal.details, {});
});

test('coversUntil rechazada: 400 propio que manda a dejar el campo vacío', () => {
  const refusal = adminRefusal(failure(400, { coversUntil: 'The covered day is more than 13 months away' }));
  assert.equal(refusal.status, 400);
  assert.equal(refusal.code, 'COVERS_UNTIL_REJECTED');
  assert.match(refusal.message, /13 meses/u);
  assert.match(refusal.message, /vacía/u);
  assert.doesNotMatch(refusal.message, /more than/u);
  // Un 400 de otro campo sigue siendo un error de validación genérico.
  assert.equal(adminRefusal(failure(400, { amountBob: 'bad' })).code, 'VALIDATION_ERROR');
});

test('PATCH: pago requerido y transición inválida tienen su mensaje, no el de «recargar»', () => {
  const required = adminRefusal(failure(409, { reason: 'PAYMENT_REQUIRED', from: 'PENDING', to: 'ACTIVE' }));
  assert.equal(required.code, 'PAYMENT_REQUIRED');
  assert.match(required.message, /Registrar el pago/u);
  assert.doesNotMatch(required.message, /Recargar/u);

  const invalid = adminRefusal(failure(409, { reason: 'INVALID_STATUS_TRANSITION', from: 'ACTIVE', to: 'TRIAL' }));
  assert.equal(invalid.code, 'INVALID_STATUS_TRANSITION');
  assert.match(invalid.message, /«Activa» a «Prueba»/u);
  assert.doesNotMatch(invalid.message, /Recargar/u);
});

test('anular: no es el último, ya anulado, reverso y anterior al historial tienen cada uno su mensaje', () => {
  const notLatest = adminRefusal(failure(409, { reason: 'PAYMENT_NOT_LATEST', latestPaymentId: 'later' }));
  assert.match(notLatest.message, /cubre el último día vigente/u);
  assert.equal(notLatest.code, 'PAYMENT_NOT_LATEST');
  assert.deepEqual(notLatest.details, { latestPaymentId: 'later' });
  const predates = adminRefusal(failure(409, { reason: 'PAYMENT_PREDATES_SNAPSHOT' }));
  assert.equal(predates.code, 'PAYMENT_PREDATES_SNAPSHOT');
  assert.match(predates.message, /Plan y estado/u);
  assert.equal(adminRefusal(failure(409, { reason: 'PAYMENT_ALREADY_VOIDED' })).code, 'PAYMENT_ALREADY_VOIDED');
  assert.equal(adminRefusal(failure(409, { reason: 'NOT_A_PAYMENT' })).code, 'NOT_A_PAYMENT');
});

test('un motivo desconocido o puesto en otro estado HTTP cae en el mensaje de su estado', () => {
  assert.equal(adminRefusal(failure(409, { reason: 'ALGO_NUEVO' })).code, 'CONFLICT');
  assert.equal(adminRefusal(failure(409, { reason: 'ALGO_NUEVO' }), { conflict: 'Ese correo ya existe.' }).message, 'Ese correo ya existe.');
  // PAYMENT_REQUIRED solo vale como 409; un 422 con ese motivo es una validación.
  assert.equal(adminRefusal(failure(422, { reason: 'PAYMENT_REQUIRED' })).code, 'VALIDATION_ERROR');
  assert.equal(adminRefusal(failure(409, undefined)).code, 'CONFLICT');
});

test('estados sin motivo: 400/422, 401/403, 404, 503 y el resto, con mensaje propio', () => {
  assert.deepEqual(
    [400, 422, 401, 403, 404, 503, 500, 502].map((status) => adminRefusal(failure(status)).code),
    ['VALIDATION_ERROR', 'VALIDATION_ERROR', 'FORBIDDEN', 'FORBIDDEN', 'NOT_FOUND', 'CORE_UNAVAILABLE', 'CORE_ERROR', 'CORE_ERROR'],
  );
  for (const status of [400, 403, 404, 409, 422, 500, 503]) {
    assert.doesNotMatch(adminRefusal(failure(status)).message, /English text/u, `el mensaje del núcleo no se reenvía (${status})`);
  }
});

test('reasonOf lee details.reason y nada más', () => {
  assert.equal(reasonOf(failure(409, { reason: 'A' })), 'A');
  assert.equal(reasonOf(failure(409, { reason: 3 })), null);
  assert.equal(reasonOf(failure(409, undefined)), null);
  // El núcleo de #153 también lo dice en el code; sin motivo ese code basta.
  assert.equal(reasonOf(failure(422, undefined, 'ACCOUNT_NOT_ENTITLED')), 'ACCOUNT_NOT_ENTITLED');
  assert.equal(keyRefusal(failure(422, undefined, 'ACCOUNT_NOT_ENTITLED')).code, 'NOT_ENTITLED');
  assert.equal(inviteRefusal(failure(422, { reason: 'ACCOUNT_NOT_ENTITLED' }, 'ACCOUNT_NOT_ENTITLED')).code, 'NOT_ENTITLED');
});

/* ------------------------------------------------------ rechazos de cuenta */

test('crear llave: 422 ACCOUNT_NOT_ENTITLED y 409 de tope son mensajes distintos', () => {
  const notEntitled = keyRefusal(failure(422, { reason: 'ACCOUNT_NOT_ENTITLED' }, 'BUSINESS_RULE_VIOLATION'));
  const limit = keyRefusal(failure(409, { active: 1, maxActiveKeys: 1 }, 'CONFLICT'));
  assert.equal(notEntitled.status, 403);
  assert.equal(notEntitled.code, 'NOT_ENTITLED');
  assert.match(notEntitled.message, /plan vigente/u);
  assert.equal(limit.status, 409);
  assert.equal(limit.code, 'KEY_LIMIT');
  assert.notEqual(notEntitled.message, limit.message);
  // Un 422 por otra regla de negocio no se hace pasar por «sin plan».
  assert.equal(keyRefusal(failure(422, { reason: 'OTRA' })).code, 'CORE_REFUSED');
  assert.equal(keyRefusal(failure(503)).code, 'CORE_REFUSED');
});

test('invitar: sin plan vigente, tope de invitaciones del día y tope de usuarios son tres mensajes', () => {
  assert.equal(inviteRefusal(failure(422, { reason: 'ACCOUNT_NOT_ENTITLED' })).code, 'NOT_ENTITLED');
  const rate = inviteRefusal(failure(429, { reason: 'INVITE_RATE_LIMIT', limit: 10, windowHours: 24 }));
  assert.equal(rate.status, 429);
  assert.equal(rate.code, 'INVITE_RATE_LIMIT');
  assert.match(rate.message, /24 horas/u);
  const limit = inviteRefusal(failure(409, { reason: 'LIMIT_REACHED', active: 2, maxMembers: 2 }));
  assert.equal(limit.code, 'MEMBER_LIMIT');
  assert.doesNotMatch(limit.message, /correo/u, 'el tope de usuarios no habla del correo');
  assert.equal(new Set([rate.message, limit.message]).size, 2);
});

test('invitar con un núcleo anterior: el 409 sin motivo conserva el mensaje único de los dos casos', () => {
  const old = inviteRefusal(failure(409, undefined));
  assert.equal(old.code, 'MEMBER_CONFLICT');
  assert.match(old.message, /tiene todos sus usuarios o el correo ya está en uso/u);
  // Un 429 sin el motivo del núcleo no se presenta como «invitaciones del día».
  assert.equal(inviteRefusal(failure(429, undefined)).code, 'CORE_REFUSED');
});

test('invitar: la respuesta es neutra y la misma para un correo nuevo y para uno que ya era cliente', () => {
  const created = invitationToken({ accepted: true, inviteToken: 'real-token-0123456789', inviteExpiresAt: '2026-12-13T00:00:00Z' });
  const decoy = invitationToken({ accepted: true, inviteToken: 'decoy-token-0123456789', inviteExpiresAt: '2026-12-13T00:00:01Z' });
  assert.ok(created && decoy, 'con inviteToken siempre hay token que mandar por correo');
  // Lo que ve quien invitó no depende de nada de eso.
  assert.deepEqual(invitationAnswer(), invitationAnswer());
  assert.equal(invitationAnswer().mensaje, INVITATION_NEUTRAL);
  assert.deepEqual(Object.keys(invitationAnswer()).sort(), ['aceptado', 'mensaje']);
  assert.match(INVITATION_NEUTRAL, /^Si ese correo puede invitarse, le llegará la invitación/u);
  assert.doesNotMatch(INVITATION_NEUTRAL, /ya está en uso|ya es cliente|ya existe/u);
  // No promete lo que la lista del equipo desmiente (la fila «Sin activar» solo existe si el núcleo creó al miembro).
  assert.doesNotMatch(INVITATION_NEUTRAL, /por seguridad|no dice|no revela|ya ten[ií]a una cuenta/iu);
  assert.doesNotMatch(JSON.stringify(invitationAnswer()), /token|https?:|@/u);
});

test('invitationToken acepta el núcleo nuevo (inviteToken) y el anterior (activationToken)', () => {
  assert.deepEqual(invitationToken({ inviteToken: 'a'.repeat(20), inviteExpiresAt: 'E' }), { token: 'a'.repeat(20), expiresAt: 'E' });
  assert.deepEqual(invitationToken({ activationToken: 'b'.repeat(20), activationExpiresAt: 'F' }), { token: 'b'.repeat(20), expiresAt: 'F' });
  assert.equal(invitationToken({ accepted: true }), null);
  assert.equal(invitationToken(undefined), null);
  assert.equal(invitationToken({ inviteToken: '' }), null);
});

/* -------------------------------------------------- propósito de los enlaces */

test('el enlace lleva su propósito y la página y la ruta lo leen sin confiar en lo demás', () => {
  const link = 'https://datosbolivia.com/cuenta/activar?token=abc';
  assert.equal(linkWithPurpose(link, 'RESET'), `${link}&uso=reset`);
  assert.equal(linkWithPurpose(link, 'ACTIVATE'), `${link}&uso=activar`);
  assert.equal(linkWithPurpose('https://x.test/a', 'RESET'), 'https://x.test/a?uso=reset');
  assert.equal(purposeFromParam('reset'), 'RESET');
  assert.equal(purposeFromParam('activar'), 'ACTIVATE');
  assert.equal(purposeFromParam('RESET'), null);
  assert.equal(purposeFromParam(undefined), null);
  assert.equal(purposeFromParam(['reset']), null);
  // El cuerpo de /api/cuenta/activar solo admite los dos valores del núcleo; un enlace sin `uso` no manda propósito.
  assert.equal(purposeFromBody('RESET'), 'RESET');
  assert.equal(purposeFromBody('ACTIVATE'), 'ACTIVATE');
  assert.equal(purposeFromBody('reset'), null);
  assert.equal(purposeFromBody(undefined), null);
  assert.equal(purposeFromBody({}), null);
});

/* --------------------------------------------------------- cuerpo del pago */

test('el cuerpo del pago NO lleva coversUntil por defecto y sí method YAPE', () => {
  const body = buildPaymentBody({ amountBob: 150, reference: '  A  1234 5678 ' });
  assert.deepEqual(body, { amountBob: 150, reference: 'A 1234 5678', method: 'YAPE' });
  assert.equal(PAYMENT_METHOD, 'YAPE');
  assert.ok(!('coversUntil' in body));
  assert.ok(!('confirmAmountMismatch' in body));
  assert.ok(!('reason' in body));
  // Vacío o en blanco tampoco viaja.
  assert.ok(!('coversUntil' in buildPaymentBody({ amountBob: 1, reference: 'ABC12345', coversUntil: '  ' })));
});

test('el cuerpo del pago lleva coversUntil solo si el operador lo escribió, con su motivo, y confirm solo si lo confirmó', () => {
  const body = buildPaymentBody({
    amountBob: 1400,
    reference: 'ABC12345',
    coversUntil: '2027-12-31',
    reason: ' pagó   por adelantado ',
    confirmAmountMismatch: true,
  });
  assert.deepEqual(body, {
    amountBob: 1400,
    reference: 'ABC12345',
    method: 'YAPE',
    coversUntil: '2027-12-31',
    reason: 'pagó por adelantado',
    confirmAmountMismatch: true,
  });
  assert.ok(!('confirmAmountMismatch' in buildPaymentBody({ amountBob: 1, reference: 'ABC12345', confirmAmountMismatch: false })));
});

test('un motivo SIN fecha no viaja: el núcleo exige 5 a 300 letras y un motivo suelto de 1 a 4 sería un 400 sin explicación', () => {
  for (const reason of ['x', 'abc', 'ok', 'un motivo largo sin fecha que corregir']) {
    const body = buildPaymentBody({ amountBob: 150, reference: 'ABC12345', reason });
    assert.ok(!('reason' in body), `«${reason}»`);
    assert.ok(!('coversUntil' in body));
  }
  // Con fecha, el motivo sí viaja y la validación de 5 a 300 la hace coverageOverrideProblem ANTES de enviar.
  assert.equal(buildPaymentBody({ amountBob: 150, reference: 'ABC12345', coversUntil: '2027-01-31', reason: 'cinco' }).reason, 'cinco');
  assert.match(coverageOverrideProblem('2027-01-31', 'abc', '2026-12-06') ?? '', /al menos 5 letras/u);
  assert.equal(coverageOverrideProblem('2027-01-31', 'cinco', '2026-12-06'), null);
});

test('el número de operación pide al menos 6 letras o cifras tras normalizar, y solo avisa', () => {
  assert.equal(OPERATION_MIN, 6);
  assert.match(operationProblem('') ?? '', /número de operación de Yape/u);
  assert.match(operationProblem('12345') ?? '', /al menos 6/u);
  assert.match(operationProblem(' 1-2 3 4 5 ') ?? '', /al menos 6/u, 'los separadores no cuentan');
  assert.equal(operationProblem('123456'), null);
  assert.equal(operationProblem('ABC-123 456'), null);
  // La misma regla estricta que el núcleo (`referenceProblem`): ASCII, 3 distintos y una cifra; antes solo medía el largo.
  assert.match(operationProblem('ABCDEF') ?? '', /al menos una cifra/u);
  assert.match(operationProblem('000000') ?? '', /repite casi las mismas/u);
  assert.match(operationProblem('AB12É456') ?? '', /letras de la a a la z/u);
  assert.equal(operationProblem('１２３４５６'), null, 'el ancho completo se normaliza como en el núcleo');
  assert.equal(cleanReference('  a   b  '), 'a b');
  assert.equal(cleanReference('x'.repeat(300)).length, 200);
});

test('la vigencia escrita a mano pide fecha de hoy en adelante y motivo; vacía no pide nada', () => {
  const today = '2026-12-06';
  assert.equal(coverageOverrideProblem('', '', today), null);
  assert.equal(coverageOverrideProblem('   ', '', today), null);
  assert.match(coverageOverrideProblem('2026-12-05', 'corrijo', today) ?? '', /hoy en adelante/u);
  assert.match(coverageOverrideProblem('mañana', 'corrijo', today) ?? '', /hoy en adelante/u);
  assert.match(coverageOverrideProblem('2027-01-06', '', today) ?? '', /motivo/u);
  assert.match(coverageOverrideProblem('2027-01-06', 'abcd', today) ?? '', /al menos 5 letras/u);
  assert.equal(coverageOverrideProblem('2027-01-06', 'abcde', today), null);
  assert.equal(coverageOverrideProblem(today, 'abcde', today), null);
});

test('lo que se repite de cobro-puro coincide con él', () => {
  for (const sample of ['', 'ABC-123 456', '  yape 0099 8877  ', 'Ｆull-width ９９', 'a​b c.d', 'ñandú 123']) {
    assert.equal(referenceKey(sample), claveReferencia(sample), JSON.stringify(sample));
  }
  for (const value of [0, 0.5, 5, 350, 1250.5, 1500, 15000, 1234567.89]) {
    assert.equal(amountText(value), formatAmount(value), String(value));
  }
});

/* ---------------------------------------------------------- libro de pagos */

const pago = (id, monto, at, extra = {}) => ({
  subscriberPaymentId: id,
  amountBob: monto,
  coversUntil: '2027-01-06',
  reference: `REF${id}`,
  recordedBy: 'operador',
  recordedAt: at,
  kind: 'PAYMENT',
  reversesPaymentId: null,
  reversedByPaymentId: null,
  reason: null,
  ...extra,
});

test('un reverso se pinta como «Reverso» sin signo, el original queda anulado y la suma es neta', () => {
  const ledger = buildLedger([
    pago('p1', '150.00', '2026-11-01T10:00:00Z'),
    pago('r1', '-150.00', '2026-11-02T10:00:00Z', { kind: 'REVERSAL', reversesPaymentId: 'p1', reference: null, reason: 'Yape no llegó' }),
  ]);
  const [reversal, original] = ledger.lines;
  assert.equal(reversal.kind, 'REVERSAL');
  assert.equal(reversal.amountLabel, 'Bs 150,00');
  assert.doesNotMatch(reversal.amountLabel, /-/u);
  assert.equal(reversal.item.reason, 'Yape no llegó');
  assert.equal(original.kind, 'PAYMENT');
  assert.equal(original.voided, true);
  assert.equal(ledger.netCents, 0);
  assert.equal(ledger.netLabel, 'Bs 0,00');
  assert.equal(ledger.hasReversals, true);
});

test('la suma neta resta lo anulado y no cae en errores de coma flotante', () => {
  const ledger = buildLedger([
    pago('p1', '0.10', '2026-10-01T10:00:00Z'),
    pago('p2', '0.20', '2026-10-02T10:00:00Z'),
    pago('p3', '1500.00', '2026-11-01T10:00:00Z'),
    pago('r3', '-1500.00', '2026-11-02T10:00:00Z', { kind: 'REVERSAL', reversesPaymentId: 'p3', reference: null }),
    pago('p4', '1500.00', '2026-11-03T10:00:00Z'),
  ]);
  assert.equal(ledger.netCents, 30 + 150000);
  assert.equal(ledger.netLabel, 'Bs 1.500,30');
});

test('solo el último pago vigente ofrece «Anular»; uno anulado o un reverso no', () => {
  const ledger = buildLedger([
    pago('p1', '150.00', '2026-10-01T10:00:00Z'),
    pago('p2', '150.00', '2026-11-01T10:00:00Z'),
    pago('p3', '150.00', '2026-12-01T10:00:00Z'),
    pago('r3', '-150.00', '2026-12-02T10:00:00Z', { kind: 'REVERSAL', reversesPaymentId: 'p3', reference: null }),
  ]);
  const byId = Object.fromEntries(ledger.lines.map((line) => [line.item.subscriberPaymentId, line]));
  assert.equal(byId.p3.voided, true);
  assert.equal(byId.p3.canVoid, false, 'un pago anulado no se anula otra vez');
  assert.equal(byId.p2.canVoid, true, 'el último vigente es el anterior al anulado');
  assert.equal(byId.p1.canVoid, false);
  assert.equal(byId.r3.canVoid, false);
  assert.equal(ledger.lines.filter((line) => line.canVoid).length, 1);
});

test('el pago que se puede anular es el que cubre el último día, como en el núcleo, no el último registrado', () => {
  const ledger = buildLedger([
    pago('p1', '1500.00', '2026-10-01T10:00:00Z', { coversUntil: '2027-10-01' }),
    pago('p2', '150.00', '2026-11-01T10:00:00Z', { coversUntil: '2026-12-01' }),
  ]);
  const byId = Object.fromEntries(ledger.lines.map((line) => [line.item.subscriberPaymentId, line]));
  assert.equal(byId.p1.canVoid, true, 'cubre el día más lejano');
  assert.equal(byId.p2.canVoid, false);
});

test('el pago anulado también se reconoce por reversedByPaymentId de su propia fila', () => {
  const ledger = buildLedger([
    pago('p1', '150.00', '2026-10-01T10:00:00Z', { reversedByPaymentId: 'r1' }),
    pago('p2', '150.00', '2026-11-01T10:00:00Z'),
  ]);
  assert.equal(ledger.lines.find((line) => line.item.subscriberPaymentId === 'p1').voided, true);
  assert.equal(ledger.lines.find((line) => line.item.subscriberPaymentId === 'p2').canVoid, true);
});

test('el libro viene del más reciente al más antiguo y lo anterior a 0110 (sin kind) se lee como pago', () => {
  const ledger = buildLedger([
    { subscriberPaymentId: 'a', amountBob: '350.00', coversUntil: '2026-12-01', reference: 'old', recordedBy: 'x', recordedAt: '2026-09-01T00:00:00Z' },
    { subscriberPaymentId: 'b', amountBob: '350.00', coversUntil: '2027-01-01', reference: null, recordedBy: 'x', recordedAt: '2026-10-01T00:00:00Z' },
  ]);
  assert.deepEqual(ledger.lines.map((line) => line.item.subscriberPaymentId), ['b', 'a']);
  assert.equal(ledger.lines[0].kind, 'PAYMENT');
  assert.equal(ledger.lines[0].canVoid, true);
  assert.equal(ledger.hasReversals, false);
  assert.equal(ledger.netLabel, 'Bs 700,00');
});

test('un libro vacío no ofrece nada ni suma nada', () => {
  const ledger = buildLedger([]);
  assert.deepEqual(ledger.lines, []);
  assert.equal(ledger.netCents, 0);
  assert.equal(ledger.hasReversals, false);
});

test('un monto ilegible no rompe el libro', () => {
  const ledger = buildLedger([pago('p1', 'no-es-numero', '2026-10-01T10:00:00Z')]);
  assert.equal(ledger.lines[0].cents, 0);
  assert.equal(ledger.netCents, 0);
});

/* -------------------------------------------------------------- historial */

test('una entrada del historial se lee en español y no inventa lo que no sabe', () => {
  const base = { subscriberAccountEventId: 'e', actor: 'op', occurredAt: '2026-12-01T00:00:00Z' };
  assert.equal(
    eventLine({ ...base, kind: 'STATUS_CHANGED', oldValue: { status: 'ACTIVE' }, newValue: { status: 'SUSPENDED' } }),
    'Cambio de estado: Activa → Suspendida',
  );
  assert.equal(
    eventLine({ ...base, kind: 'PLAN_CHANGED', oldValue: { planCode: 'analista' }, newValue: { planCode: 'profesional' } }),
    'Cambio de plan: analista → profesional',
  );
  assert.equal(eventLine({ ...base, kind: 'PAYMENT_RECORDED', newValue: {} }), 'Pago registrado');
  assert.equal(eventLine({ ...base, kind: 'PAYMENT_REVERSED', newValue: {} }), 'Pago anulado');
  assert.equal(eventLine({ ...base, kind: 'ALGO_NUEVO', newValue: {} }), 'Cambio en la cuenta');
  assert.equal(eventLine({ ...base, kind: 'STATUS_CHANGED', newValue: {} }), 'Cambio de estado');
});

/* -------------------------------------------------------- aviso de cobro */

test('un QR que es un archivo del sitio y falta se nombra como archivo, no como variable inválida', () => {
  const local = paymentSetupProblems(['SERVICIOS_QR_URL'], PAGO_DEFAULTS.qrUrl);
  assert.equal(local.missingFile, PAGO_DEFAULTS.qrUrl);
  assert.deepEqual(local.variables, []);
  const mixed = paymentSetupProblems(['SERVICIOS_QR_URL', 'SERVICIOS_PAGO_MEDIO'], '/cobro/x.png?v=2');
  assert.equal(mixed.missingFile, '/cobro/x.png');
  assert.deepEqual(mixed.variables, ['SERVICIOS_PAGO_MEDIO']);
  // Una https inválida sí es un problema de variable.
  const remote = paymentSetupProblems(['SERVICIOS_QR_URL'], 'http://x.test/qr.png');
  assert.equal(remote.missingFile, null);
  assert.deepEqual(remote.variables, ['SERVICIOS_QR_URL']);
  // Sin faltantes de QR no se inventa un archivo.
  assert.equal(paymentSetupProblems(['SERVICIOS_PAGO_MEDIO'], PAGO_DEFAULTS.qrUrl).missingFile, null);
});

/* ------------------------------------------- memoria de la cuenta (permisos) */


// Una «cuenta del núcleo» que cambia: cada lectura cuenta cuántas veces se preguntó.
const nucleo = (initial) => {
  const state = { ...initial, reads: 0 };
  return {
    state,
    read: async () => {
      state.reads += 1;
      return { ok: true, value: { ...state } };
    },
  };
};
const sessionIsCurrent = (cookieVersion, account) => account.sessionVersion === cookieVersion;

test('la memoria de la cuenta vive pocos segundos: lo máximo que otra instancia acepta una sesión cerrada', () => {
  assert.ok(ACCOUNT_FRESH_MS <= 10_000, `vive ${ACCOUNT_FRESH_MS} ms`);
});

test('tras cerrar sesiones y olvidar la cuenta, la comprobación siguiente consulta de nuevo y rechaza la cookie vieja', async () => {
  const memory = createFreshMemory();
  const core = nucleo({ sessionVersion: 3, entitled: true });
  const first = await memory.through('A', core.read, 1_000);
  assert.equal(first.cached, false);
  assert.ok(sessionIsCurrent(3, first.value));
  // El portal cierra las sesiones: el núcleo sube la versión.
  core.state.sessionVersion = 4;
  // Sin olvido, dentro del TTL, aún se acepta (por eso el TTL es corto y el olvido existe).
  const stale = await memory.through('A', core.read, 1_000 + ACCOUNT_FRESH_MS - 1);
  assert.equal(stale.cached, true);
  assert.ok(sessionIsCurrent(3, stale.value));
  // Con el olvido, la siguiente lectura va al núcleo y la cookie vieja se rechaza.
  memory.forget('A');
  const after = await memory.through('A', core.read, 1_000 + 10);
  assert.equal(after.cached, false);
  assert.equal(core.state.reads, 2);
  assert.equal(sessionIsCurrent(3, after.value), false);
  assert.ok(sessionIsCurrent(4, after.value));
});

test('sin olvido, la lectura vence sola a los ACCOUNT_FRESH_MS: otra instancia no se queda con la cuenta vieja', async () => {
  const memory = createFreshMemory();
  const core = nucleo({ sessionVersion: 1, entitled: false });
  await memory.through('A', core.read, 0);
  core.state.entitled = true;
  assert.equal((await memory.through('A', core.read, ACCOUNT_FRESH_MS - 1)).value.entitled, false);
  const renewed = await memory.through('A', core.read, ACCOUNT_FRESH_MS);
  assert.equal(renewed.cached, false);
  assert.equal(renewed.value.entitled, true);
});

test('tras registrar un pago y olvidar la cuenta con sus miembros, el plan nuevo se ve sin esperar', async () => {
  const accounts = createFreshMemory();
  const members = createFreshMemory();
  const core = nucleo({ planCode: 'analista', entitled: false });
  const member = nucleo({ status: 'ACTIVE' });
  await accounts.through('A', core.read, 0);
  await members.through('A/m1', member.read, 0);
  await members.through('A/m2', member.read, 0);
  await members.through('B/m1', member.read, 0);
  core.state.planCode = 'profesional';
  core.state.entitled = true;
  // forgetWholeAccount('A'): la cuenta y todos sus miembros; la otra cuenta no se toca.
  accounts.forget('A');
  members.forgetPrefix('A/');
  assert.equal(members.size(), 1);
  const seen = await accounts.through('A', core.read, 5);
  assert.equal(seen.cached, false);
  assert.equal(seen.value.planCode, 'profesional');
  assert.equal(seen.value.entitled, true);
  assert.equal((await members.through('B/m1', member.read, 5)).cached, true);
  assert.equal((await members.through('A/m1', member.read, 5)).cached, false);
});

test('un olvido que llega MIENTRAS la lectura espera la red no deja reinstalada la cuenta vieja', async () => {
  const memory = createFreshMemory();
  const core = nucleo({ planCode: 'analista', entitled: false });
  // La lectura sale hacia el núcleo con la cuenta de ANTES del pago y tarda en volver.
  let release;
  const slow = async () => {
    const before = { ok: true, value: { ...core.state } };
    await new Promise((resolve) => (release = resolve));
    return before;
  };
  const pending = memory.through('A', slow, 0);
  // Mientras espera, se registra el pago y se olvida la cuenta.
  core.state.planCode = 'profesional';
  core.state.entitled = true;
  memory.forget('A');
  release();
  const late = await pending;
  assert.equal(late.ok, true);
  assert.equal(late.cached, false);
  assert.equal(memory.size(), 0, 'la lectura vieja se entrega a quien la pidió pero NO se guarda');
  // La siguiente lectura va al núcleo y ve el plan nuevo, no la cuenta vieja durante 5 s.
  const next = await memory.through('A', core.read, 10);
  assert.equal(next.cached, false);
  assert.equal(next.value.planCode, 'profesional');
  assert.equal(next.value.entitled, true);
  // Con forgetPrefix pasa lo mismo.
  const members = createFreshMemory();
  const pendingMember = members.through('A/m1', async () => {
    await new Promise((resolve) => (release = resolve));
    return { ok: true, value: { status: 'ACTIVE' } };
  }, 0);
  members.forgetPrefix('A/');
  release();
  await pendingMember;
  assert.equal(members.size(), 0);
  // Sin olvido de por medio, la lectura sí se guarda.
  const quiet = createFreshMemory();
  await quiet.through('A', core.read, 0);
  assert.equal(quiet.size(), 1);
});

test('una respuesta mala o sin forma no se guarda, y 404 se distingue de núcleo caído', async () => {
  const memory = createFreshMemory();
  assert.deepEqual(await memory.through('A', async () => ({ ok: false, status: 404 }), 0), { ok: false, status: 404 });
  assert.deepEqual(await memory.through('A', async () => ({ ok: true, value: null }), 0), { ok: false, status: 503 });
  assert.equal(memory.size(), 0);
});
