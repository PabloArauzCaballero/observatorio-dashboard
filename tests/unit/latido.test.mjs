/*
 * El latido de los avisos y de Resend: qué se alerta y cuándo. Relojes fijos.
 *
 * Correr con: node --test tests/unit/latido.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  STALE_AFTER_MS,
  agoLabel,
  evaluateHeartbeat,
  mailFindings,
  totalsOf,
  worstLevel,
} from '../../src/lib/cuenta/latido-puro.ts';

const AHORA = new Date(Date.UTC(2026, 11, 6, 15, 0, 0));
const hace = (ms) => new Date(AHORA.getTime() - ms).toISOString();
const HORA = 60 * 60 * 1000;
const TODO_BIEN = { secret: true, core: true, mail: true };

const corrida = (extra = {}) => ({
  at: hace(20 * 60 * 1000),
  ok: true,
  httpStatus: 200,
  errorCode: null,
  durationMs: 1200,
  totals: { candidates: 4, due: 2, alreadySent: 0, sent: 2, mailFailed: 0, claimFailed: 0 },
  ...extra,
});

const foto = (extra = {}) => ({
  processStartedAt: hace(10 * HORA),
  lastRun: corrida(),
  mail: { lastFailure: null, failuresSinceStart: 0, lastSuccessAt: null },
  ...extra,
});

const niveles = (findings) => findings.map((f) => f.level);

test('corrida reciente y sin fallos: todo en orden', () => {
  const findings = evaluateHeartbeat(foto(), TODO_BIEN, AHORA);
  assert.deepEqual(niveles(findings), ['ok']);
  assert.match(findings[0].message, /hace 20 min/);
  assert.equal(worstLevel(findings), 'ok');
});

test('más de 3 h sin corrida alerta; justo en el límite no', () => {
  const vieja = foto({ lastRun: corrida({ at: hace(STALE_AFTER_MS + 60_000) }) });
  const findings = evaluateHeartbeat(vieja, TODO_BIEN, AHORA);
  assert.equal(worstLevel(findings), 'bad');
  assert.match(findings[0].message, /más de 3 h/);

  const enElLimite = foto({ lastRun: corrida({ at: hace(STALE_AFTER_MS) }) });
  assert.equal(worstLevel(evaluateHeartbeat(enElLimite, TODO_BIEN, AHORA)), 'ok');
});

test('sin corrida anotada el reloj parte del arranque del proceso', () => {
  const recienArrancado = foto({ lastRun: null, processStartedAt: hace(30 * 60 * 1000) });
  assert.equal(worstLevel(evaluateHeartbeat(recienArrancado, TODO_BIEN, AHORA)), 'warn');

  const viejo = foto({ lastRun: null, processStartedAt: hace(5 * HORA) });
  const findings = evaluateHeartbeat(viejo, TODO_BIEN, AHORA);
  assert.equal(worstLevel(findings), 'bad');
  assert.match(findings[0].message, /Ninguna corrida de avisos/);
});

test('falta AVISOS_SECRET, núcleo o correo: cada uno es un hallazgo visible, no un 503 mudo', () => {
  const findings = evaluateHeartbeat(foto(), { secret: false, core: false, mail: false }, AHORA);
  const textos = findings.map((f) => f.message).join('\n');
  assert.match(textos, /AVISOS_SECRET no está fijada/);
  assert.match(textos, /CORE_API_URL/);
  assert.match(textos, /RESEND_API_KEY/);
  assert.equal(worstLevel(findings), 'bad');
});

test('una corrida que terminó en error lo dice con su código', () => {
  const caida = foto({
    lastRun: corrida({ ok: false, httpStatus: 502, errorCode: 'CORE_UNAVAILABLE', totals: null }),
  });
  const findings = evaluateHeartbeat(caida, TODO_BIEN, AHORA);
  assert.equal(worstLevel(findings), 'bad');
  assert.match(findings[0].message, /HTTP 502, CORE_UNAVAILABLE/);
});

test('correos que no salieron en la última corrida: aviso, no caída', () => {
  const rebotes = foto({
    lastRun: corrida({
      totals: { candidates: 3, due: 3, alreadySent: 0, sent: 1, mailFailed: 2, claimFailed: 0 },
    }),
  });
  const findings = evaluateHeartbeat(rebotes, TODO_BIEN, AHORA);
  assert.equal(worstLevel(findings), 'warn');
  assert.match(findings[0].message, /2 correo\(s\)/);
});

test('Resend rechazó un envío y nada salió bien después: alerta con código y fecha, sin destinatario', () => {
  const at = hace(2 * HORA);
  const findings = mailFindings(
    {
      ...foto(),
      mail: { lastFailure: { at, status: 401 }, failuresSinceStart: 3, lastSuccessAt: null },
    },
    AHORA,
  );
  assert.equal(findings.length, 1);
  assert.equal(findings[0].level, 'bad');
  assert.match(findings[0].message, /HTTP 401/);
  assert.ok(findings[0].message.includes(at));
  assert.doesNotMatch(findings[0].message, /@/);
});

test('Resend sin respuesta se distingue de un rechazo', () => {
  const [f] = mailFindings(
    {
      ...foto(),
      mail: {
        lastFailure: { at: hace(HORA), status: null },
        failuresSinceStart: 1,
        lastSuccessAt: null,
      },
    },
    AHORA,
  );
  assert.match(f.message, /no contestó/);
  assert.equal(f.level, 'bad');
});

test('un envío bueno posterior baja el fallo a aviso; uno viejo sin recuperación también', () => {
  const recuperado = mailFindings(
    {
      ...foto(),
      mail: {
        lastFailure: { at: hace(3 * HORA), status: 429 },
        failuresSinceStart: 2,
        lastSuccessAt: hace(HORA),
      },
    },
    AHORA,
  );
  assert.equal(recuperado[0].level, 'warn');
  assert.match(recuperado[0].message, /posterior salió bien/);

  const antiguo = mailFindings(
    {
      ...foto(),
      mail: {
        lastFailure: { at: hace(30 * HORA), status: 402 },
        failuresSinceStart: 1,
        lastSuccessAt: null,
      },
    },
    AHORA,
  );
  assert.equal(antiguo[0].level, 'warn');
});

test('sin fallos de Resend no hay hallazgos de correo', () => {
  assert.deepEqual(mailFindings(foto(), AHORA), []);
});

test('totalsOf colapsa el desglose por tipo de aviso a cifras', () => {
  const totals = totalsOf({
    candidates: 5,
    due: { USAGE_80: 1, EXPIRY_5D: 2, GRACE: 0 },
    alreadySent: { USAGE_80: 0, EXPIRY_5D: 1, GRACE: 0 },
    sent: { USAGE_80: 1, EXPIRY_5D: 1, GRACE: 0 },
    mailFailed: { USAGE_80: 0, EXPIRY_5D: 0, GRACE: 1 },
    claimFailed: { USAGE_80: 0, EXPIRY_5D: 0, GRACE: 0 },
  });
  assert.deepEqual(totals, {
    candidates: 5,
    due: 3,
    alreadySent: 1,
    sent: 2,
    mailFailed: 1,
    claimFailed: 0,
  });
});

test('agoLabel', () => {
  assert.equal(agoLabel(10_000), 'hace menos de un minuto');
  assert.equal(agoLabel(5 * 60_000), 'hace 5 min');
  assert.equal(agoLabel(4 * HORA + 10 * 60_000), 'hace 4 h 10 min');
  assert.equal(agoLabel(3 * HORA), 'hace 3 h');
  assert.equal(agoLabel(72 * HORA), 'hace 3 días');
});

/* ----------------- 401 contados y origen no seguro (revisión R6) ----------------- */

const SIN_CORRIDA = { processStartedAt: hace(5 * HORA), lastRun: null, mail: { lastFailure: null, failuresSinceStart: 0, lastSuccessAt: null } };

test('sin corrida pero con 401: dice que la tarea llega con otra clave, no que «no llega»', () => {
  const sin = evaluateHeartbeat(SIN_CORRIDA, TODO_BIEN, AHORA);
  assert.match(sin[0].message, /no existe, no corre o no llega/);
  const con = evaluateHeartbeat(
    { ...SIN_CORRIDA, unauthorized: { count: 7, lastAt: hace(10 * 60 * 1000) } },
    TODO_BIEN,
    AHORA,
  );
  assert.equal(con[0].level, 'bad');
  assert.match(con[0].message, /SÍ recibió 7 petición/);
  assert.match(con[0].message, /AVISOS_SECRET no coincide/);
  assert.doesNotMatch(con[0].message, /no llega a la ruta/);
});

test('con una corrida buena y 401 sueltos: solo una advertencia, sin bajar a falla', () => {
  const findings = evaluateHeartbeat(
    { ...SIN_CORRIDA, lastRun: corrida(), unauthorized: { count: 3, lastAt: hace(HORA) } },
    TODO_BIEN,
    AHORA,
  );
  assert.equal(worstLevel(findings), 'warn');
  assert.match(findings.find((f) => f.level === 'warn').message, /rechazó 3 petición/);
});

test('origin: false frena la corrida y se dice; ausente o true no dice nada', () => {
  const base = { ...SIN_CORRIDA, lastRun: corrida() };
  const frenada = evaluateHeartbeat(base, { ...TODO_BIEN, origin: false }, AHORA);
  assert.equal(frenada[0].level, 'bad');
  assert.match(frenada[0].message, /SITE_ORIGIN/);
  assert.equal(worstLevel(evaluateHeartbeat(base, TODO_BIEN, AHORA)), 'ok');
  assert.equal(worstLevel(evaluateHeartbeat(base, { ...TODO_BIEN, origin: true }, AHORA)), 'ok');
});
