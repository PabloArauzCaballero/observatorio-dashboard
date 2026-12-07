/*
 * Las protecciones de /api/v1: tope de concurrencia, tope de tiempo del pedido
 * y de la consulta, orden de las comprobaciones, cuenta de llaves rechazadas,
 * formato de los errores, lecturas compartidas y dirección del cliente.
 *
 * Correr con: node --test tests/unit/api-v1-limites.test.mjs
 *
 * `authorize` y `serve` corren con su código real: el arnés
 * (`_api-v1-harness.mjs`) solo reemplaza al núcleo (`callCore`) por un doble y
 * resuelve los alias de Next. Lo que NO hay aquí es una base de datos ni una
 * ráfaga real: que el tope aguante carga de verdad se prueba en un despliegue.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterEach, before, test } from 'node:test';

import './_api-v1-harness.mjs';

import {
  CORS_HEADERS,
  EXPOSED_HEADERS,
  apiError,
  methodNotAllowedResponse,
  notFoundResponse,
} from '../../src/lib/api-v1/errores.ts';
import {
  API_V1_LIMITS,
  ConcurrencyGate,
  RequestDeadline,
  gateRefusal,
  withDeadline,
} from '../../src/lib/api-v1/limites.ts';
import { PLANS } from '../../src/lib/plans.ts';
import {
  QuerySlots,
  ScopeAborted,
  ScopeBusy,
  currentScope,
  SHARED_READ_LIMITS,
  outsideScope,
  runInScope,
  scopedQuery,
  sharedRead,
} from '../../src/lib/db-scope.ts';

// contrato.ts importa la regla de CSV con el alias `@/`: se carga después del arnés.
const { FailureLedger, PlanMemory } = await import('../../src/lib/api-v1/contrato.ts');
const { authorize } = await import('../../src/lib/api-v1/auth.ts');
const { BadParam, NotFound, serve } = await import('../../src/lib/api-v1/responder.ts');
const { held } = await import('../../src/lib/hold.ts');

const source = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const lf = (text) => text.replace(/\r\n/gu, '\n');
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------------------------------------------- arnés */

const PLAN = PLANS.find((plan) => plan.apiPorMes > 0);
let counter = 0;

/** Una llave con la forma válida y una dirección, nuevas en cada prueba (los frenos son del proceso). */
function caller() {
  counter += 1;
  return {
    key: `obs_live_${String(counter).padStart(43, 'k')}`,
    ip: `198.51.100.${counter}`,
  };
}

function requestOf({ key, ip }, path = '/api/v1/prueba', init = {}) {
  return new Request(`https://datosbolivia.test${path}`, {
    ...init,
    headers: {
      ...(key ? { authorization: `Bearer ${key}` } : {}),
      'x-forwarded-for': `9.9.9.9, ${ip}`,
    },
  });
}

const account = (over = {}) => ({
  subscriberAccountId: 'cuenta-1',
  planCode: PLAN.code,
  effectiveStatus: 'ACTIVE',
  entitled: true,
  paidUntil: null,
  ...over,
});

/** Un núcleo de mentira que cuenta cuántas veces se le preguntó. */
function fakeCore(answer = () => ({ ok: true, body: { data: { account: account(), used: 1 } } })) {
  const state = { calls: 0 };
  globalThis.__coreDouble = async (path, session, init) => {
    state.calls += 1;
    return answer(path, session, init);
  };
  return state;
}

const gate = () => globalThis.__apiV1Gate;
const slots = () => globalThis.__apiV1Slots;

before(() => {
  // `serve` y `authorize` escriben al registro; no es lo que se prueba.
  for (const name of ['info', 'warn', 'error']) console[name] = () => undefined;
});

afterEach(() => {
  delete globalThis.__coreDouble;
});

/* ------------------------------------------------------------- concurrencia */

test('los valores de protección están juntos y son los acordados', () => {
  assert.equal(API_V1_LIMITS.concurrentPerKey, 1);
  assert.equal(API_V1_LIMITS.concurrentGlobal, 3);
  assert.equal(API_V1_LIMITS.concurrentQueries, 4);
  assert.ok(API_V1_LIMITS.queryTimeoutMs >= 8_000 && API_V1_LIMITS.queryTimeoutMs <= 10_000);
  // Lo que la API puede tener del pool de diez deja sitio al sitio.
  assert.ok(API_V1_LIMITS.concurrentQueries <= 4);
  assert.ok(API_V1_LIMITS.queryTimeoutMs < 30_000);
  // El tope del pedido es mayor que el de una sentencia y menor que lo que aguanta un cliente HTTP corriente.
  assert.ok(API_V1_LIMITS.requestTimeoutMs > API_V1_LIMITS.queryTimeoutMs);
  assert.ok(API_V1_LIMITS.requestTimeoutMs <= 30_000);
});

test('una llave admite un pedido pesado a la vez', () => {
  const lanes = new ConcurrencyGate();
  const first = lanes.tryAcquire('llave-a');
  assert.equal(first.ok, true);
  const second = lanes.tryAcquire('llave-a');
  assert.deepEqual(second, {
    ok: false,
    scope: 'key',
    retryAfter: API_V1_LIMITS.retryAfterPerKeyS,
  });
  // Otra llave no se entera.
  assert.equal(lanes.tryAcquire('llave-b').ok, true);
  first.release();
  assert.equal(lanes.tryAcquire('llave-a').ok, true);
});

test('toda la API admite tres pedidos pesados a la vez y el cuarto es un 503', () => {
  const lanes = new ConcurrencyGate();
  const taken = ['a', 'b', 'c'].map((key) => lanes.tryAcquire(key));
  assert.ok(taken.every((slot) => slot.ok));
  assert.equal(lanes.inFlight, 3);
  const fourth = lanes.tryAcquire('d');
  assert.deepEqual(fourth, {
    ok: false,
    scope: 'global',
    retryAfter: API_V1_LIMITS.retryAfterGlobalS,
  });
  taken[1].release();
  assert.equal(lanes.tryAcquire('d').ok, true);
});

test('un pedido rechazado por concurrencia no ocupa ni deja nada anotado', () => {
  const lanes = new ConcurrencyGate();
  const mine = lanes.tryAcquire('a');
  for (let i = 0; i < 50; i += 1) assert.equal(lanes.tryAcquire('a').ok, false);
  assert.equal(lanes.inFlight, 1);
  assert.equal(lanes.inFlightFor('a'), 1);
  mine.release();
  assert.equal(lanes.inFlight, 0);
  assert.equal(lanes.inFlightFor('a'), 0);
});

test('soltar un lugar dos veces no cuenta doble', () => {
  const lanes = new ConcurrencyGate();
  const one = lanes.tryAcquire('a');
  const other = lanes.tryAcquire('b');
  one.release();
  one.release();
  assert.equal(lanes.inFlight, 1);
  assert.equal(lanes.inFlightFor('b'), 1);
  other.release();
  assert.equal(lanes.inFlight, 0);
});

test('la llave al tope recibe 429; el servidor ocupado, 503; y solo dicen «no se contó» si es verdad', () => {
  const perKey = gateRefusal('key');
  const global = gateRefusal('global');
  assert.equal(perKey.status, 429);
  assert.equal(global.status, 503);
  assert.match(perKey.error, /esta no se contó/u);
  assert.match(global.error, /esta no se contó/u);
  // Después de que el núcleo sumó (primera consulta de una llave que no se recordaba), no.
  for (const scope of ['key', 'global']) {
    const counted = gateRefusal(scope, true);
    assert.doesNotMatch(counted.error, /esta no se contó/u);
    assert.match(counted.error, /sí se contó/u);
  }
});

test('si la llave y el servidor están al tope, se culpa primero a la llave', () => {
  const lanes = new ConcurrencyGate(1, 1);
  lanes.tryAcquire('a');
  const again = lanes.tryAcquire('a');
  assert.equal(again.ok, false);
  assert.equal(again.scope, 'key');
});

/* ------------------------------------------------- lugares de consulta (conexiones) */

test('QuerySlots reparte un número fijo de lugares por orden de llegada', async () => {
  const lugares = new QuerySlots(2);
  const a = await lugares.take(50);
  const b = await lugares.take(50);
  assert.equal(lugares.busy, 2);
  const order = [];
  const c = lugares.take(500).then((give) => {
    order.push('c');
    return give;
  });
  const d = lugares.take(500).then((give) => {
    order.push('d');
    return give;
  });
  await sleep(5);
  assert.deepEqual(order, []);
  a();
  const giveC = await c;
  assert.deepEqual(order, ['c']);
  b();
  const giveD = await d;
  assert.deepEqual(order, ['c', 'd']);
  // Soltar dos veces no regala un lugar de más.
  giveC();
  giveC();
  giveD();
  assert.equal(lugares.busy, 0);
});

test('sin lugar a tiempo es ScopeBusy y el que se rindió sale de la cola', async () => {
  const lugares = new QuerySlots(1);
  const only = await lugares.take(10);
  await assert.rejects(lugares.take(15), ScopeBusy);
  only();
  // Si el que se rindió siguiera en la cola, se llevaría este lugar.
  const next = await lugares.take(10);
  assert.equal(lugares.busy, 1);
  next();
  assert.equal(lugares.busy, 0);
});

test('con ámbito, las consultas simultáneas de un pedido no pasan del número de lugares', async () => {
  let open = 0;
  let peak = 0;
  const pool = {
    async connect() {
      open += 1;
      peak = Math.max(peak, open);
      return {
        processID: 1,
        async query(sql) {
          if (typeof sql === 'string' && /^(BEGIN|COMMIT)/u.test(sql)) return { rows: [] };
          await sleep(15);
          return { rows: [] };
        },
        release() {
          open -= 1;
        },
      };
    },
    async query() {
      return { rows: [] };
    },
  };
  const lugares = new QuerySlots(2);
  const scope = { timeoutMs: 8_000, acquireMs: 2_000, closed: false, slots: lugares };
  // Diez consultas a la vez (como varios pedidos con `Promise.all`): nunca más de dos conexiones.
  await Promise.all(Array.from({ length: 10 }, () => scopedQuery(pool, scope, ['SELECT 1'])));
  assert.equal(peak, 2);
  assert.equal(open, 0);
  assert.equal(lugares.busy, 0);
});

test('una consulta que no consigue lugar devuelve ScopeBusy y no toca el pool', async () => {
  let connects = 0;
  const pool = {
    async connect() {
      connects += 1;
      throw new Error('no debía conectar');
    },
    async query() {
      return { rows: [] };
    },
  };
  const lugares = new QuerySlots(1);
  const held1 = await lugares.take(10);
  await assert.rejects(
    scopedQuery(pool, { timeoutMs: 1_000, acquireMs: 10, closed: false, slots: lugares }, ['SELECT 1']),
    ScopeBusy,
  );
  assert.equal(connects, 0);
  held1();
});

/* ---------------------------------------------------- tope de tiempo del pedido */

test('withDeadline devuelve lo que `work` devuelve y no deja el temporizador vivo', async () => {
  const result = await withDeadline({ ms: 5_000 }, async (signal) => {
    assert.equal(signal.aborted, false);
    return 'listo';
  });
  assert.equal(result, 'listo');
});

test('withDeadline rechaza con RequestDeadline aunque `work` no termine, y corta la señal', async () => {
  let seen;
  const started = Date.now();
  await assert.rejects(
    withDeadline({ ms: 30 }, (signal) => {
      seen = signal;
      return new Promise(() => undefined);
    }),
    RequestDeadline,
  );
  assert.ok(Date.now() - started < 1_000);
  assert.equal(seen.aborted, true);
});

test('withDeadline propaga el corte del pedido a la señal de `work`', async () => {
  const controller = new AbortController();
  let seen;
  const running = withDeadline({ ms: 5_000, signal: controller.signal }, (signal) => {
    seen = signal;
    return new Promise((_resolve, reject) =>
      signal.addEventListener('abort', () => reject(new ScopeAborted())),
    );
  });
  controller.abort();
  await assert.rejects(running, ScopeAborted);
  assert.equal(seen.aborted, true);
});

/* --------------------------------------------- authorize: el orden y lo que cuenta */

test('sin llave o con una mal escrita es 401 y no se pregunta al núcleo ni se ocupa un lugar', async () => {
  const core = fakeCore();
  const who = caller();
  const missing = await authorize(requestOf({ ip: who.ip }), { heavy: true });
  assert.equal(missing.ok, false);
  assert.equal(missing.response.status, 401);
  const malformed = await authorize(requestOf({ key: 'obs_live_corta', ip: who.ip }), { heavy: true });
  assert.equal(malformed.response.status, 401);
  assert.equal(core.calls, 0);
  assert.equal(gate().inFlight, 0);
});

test('un `precheck` que rechaza (400) no gasta nada: ni núcleo, ni lugar, ni cupo', async () => {
  const core = fakeCore();
  const refusal = new Response('x', { status: 400 });
  const result = await authorize(requestOf(caller()), { heavy: true, precheck: () => refusal });
  assert.equal(result.ok, false);
  assert.equal(result.response, refusal);
  assert.equal(core.calls, 0);
  assert.equal(gate().inFlight, 0);
});

test('una llave aceptada ocupa un lugar hasta que la ruta lo suelta, y soltarlo dos veces es inocuo', async () => {
  const core = fakeCore();
  const result = await authorize(requestOf(caller()), { heavy: true });
  assert.equal(result.ok, true);
  assert.equal(core.calls, 1);
  assert.equal(gate().inFlight, 1);
  result.caller.release();
  result.caller.release();
  assert.equal(gate().inFlight, 0);
});

test('una llave que el núcleo aceptó pide su lugar ANTES de verificar: si no hay, 429 sin preguntar al núcleo', async () => {
  const core = fakeCore();
  const who = caller();
  const first = await authorize(requestOf(who), { heavy: true });
  assert.equal(first.ok, true);
  assert.equal(core.calls, 1);
  // La misma llave, con el primer pedido aún en curso.
  const second = await authorize(requestOf(who), { heavy: true });
  assert.equal(second.ok, false);
  assert.equal(second.response.status, 429);
  assert.match((await second.response.json()).error, /esta no se contó/u);
  assert.equal(core.calls, 1, 'el rechazo por concurrencia no llegó al núcleo');
  first.caller.release();
  const third = await authorize(requestOf(who), { heavy: true });
  assert.equal(third.ok, true);
  third.caller.release();
});

test('una llave inventada no ocupa un lugar mientras el núcleo la verifica', async () => {
  let answer;
  fakeCore(() => new Promise((resolve) => (answer = resolve)));
  const pending = authorize(requestOf(caller()), { heavy: true });
  await sleep(5);
  // El núcleo todavía no contestó: no se tomó ningún lugar.
  assert.equal(gate().inFlight, 0);
  answer({ ok: false, status: 404, code: 'NOT_FOUND', message: '' });
  const result = await pending;
  assert.equal(result.ok, false);
  assert.equal(result.response.status, 401);
  assert.equal(gate().inFlight, 0);
});

test('una llave nueva y buena toma su lugar al ser aceptada; si no queda, el rechazo dice que sí se contó', async () => {
  const core = fakeCore();
  const filled = ['a', 'b', 'c'].map((key) => gate().tryAcquire(`relleno-${counter}-${key}`));
  try {
    const result = await authorize(requestOf(caller()), { heavy: true });
    assert.equal(result.ok, false);
    assert.equal(result.response.status, 503);
    assert.equal(core.calls, 1, 'el núcleo ya la había sumado');
    const body = await result.response.json();
    assert.match(body.error, /sí se contó/u);
    assert.equal(result.response.headers.get('retry-after'), String(API_V1_LIMITS.retryAfterGlobalS));
    assert.equal(gate().inFlight, 3, 'el rechazo no dejó un lugar tomado');
  } finally {
    for (const slot of filled) slot.release();
  }
});

test('un rechazo del núcleo (402) devuelve el lugar que se había tomado', async () => {
  const who = caller();
  fakeCore();
  const first = await authorize(requestOf(who), { heavy: true });
  first.caller.release();
  // Ahora la llave está recordada: toma su lugar antes de preguntar, y el núcleo dice que el plan venció.
  fakeCore(() => ({ ok: true, body: { data: { account: account({ entitled: false }), used: 2 } } }));
  const refused = await authorize(requestOf(who), { heavy: true });
  assert.equal(refused.ok, false);
  assert.equal(refused.response.status, 402);
  assert.equal(gate().inFlight, 0);
});

test('el núcleo caído es 503 y no deja lugar tomado', async () => {
  const who = caller();
  fakeCore();
  (await authorize(requestOf(who), { heavy: true })).caller.release();
  fakeCore(() => ({ ok: false, status: 503, code: 'CORE_UNAVAILABLE', message: '' }));
  const down = await authorize(requestOf(who), { heavy: true });
  assert.equal(down.ok, false);
  assert.equal(down.response.status, 503);
  assert.equal(down.response.headers.get('retry-after'), '30');
  assert.equal(gate().inFlight, 0);
});

/* ------------------------------------------------ serve: lo que se rechaza y se libera */

const okPage = { data: [{ a: 1 }], siguiente: null, fuente: 'prueba', actualizado: null };

async function run(produce, { validate, path, init, who = caller(), core = true } = {}) {
  if (core) fakeCore();
  const response = await serve(requestOf(who, path ?? '/api/v1/prueba', init), 'prueba', produce, validate);
  return { response, who };
}

test('serve: un 200 devuelve la página y el lugar vuelve', async () => {
  const { response } = await run(async () => okPage);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).data, [{ a: 1 }]);
  assert.equal(gate().inFlight, 0);
  assert.equal(slots().busy, 0);
});

test('serve: un 400 de `validate` sale gratis y la ruta no se corre ni se consulta al núcleo', async () => {
  let produced = false;
  const core = fakeCore();
  const response = await serve(
    requestOf(caller()),
    'prueba',
    async () => {
      produced = true;
      return okPage;
    },
    () => {
      throw BadParam.invalid('desde', 'una fecha AAAA-MM-DD');
    },
  );
  assert.equal(response.status, 400);
  assert.equal((await response.json()).parametro, 'desde');
  assert.equal(produced, false);
  assert.equal(core.calls, 0);
  assert.equal(gate().inFlight, 0);
});

test('serve: un 404 de `validate` (código sin forma válida) también sale gratis', async () => {
  const core = fakeCore();
  const response = await serve(
    requestOf(caller()),
    'prueba',
    async () => okPage,
    () => {
      throw new NotFound('No hay una serie «x».');
    },
  );
  assert.equal(response.status, 404);
  assert.equal(core.calls, 0);
  assert.equal(gate().inFlight, 0);
  // Pero sin llave sigue siendo un 401: el 404 gratis no revela nada a quien no tiene llave.
  const anonymous = await serve(requestOf({ ip: '203.0.113.200' }), 'prueba', async () => okPage, () => {
    throw new NotFound('No hay una serie «x».');
  });
  assert.equal(anonymous.status, 401);
});

test('serve: un `validate` que revienta con otro error es un 500 JSON, no el vacío de Next', async () => {
  const core = fakeCore();
  const response = await serve(
    requestOf(caller()),
    'prueba',
    async () => okPage,
    () => {
      throw new TypeError('defecto de la ruta');
    },
  );
  assert.equal(response.status, 500);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json/u);
  assert.match((await response.json()).error, /Error interno/u);
  assert.equal(core.calls, 0);
});

test('serve: un 404 de `produce` SÍ cuenta (el núcleo ya sumó) y devuelve el lugar', async () => {
  const core = fakeCore();
  const { response } = await run(
    async () => {
      throw new NotFound('No hay una serie «diario.X».');
    },
    { core: false },
  );
  assert.equal(response.status, 404);
  assert.equal(core.calls, 1);
  assert.equal(gate().inFlight, 0);
});

test('serve: un 400 de `produce` (lo decide la base) cuenta y devuelve el lugar', async () => {
  const core = fakeCore();
  const { response } = await run(
    async () => {
      throw BadParam.invalid('por', 'una combinación que el INE publica');
    },
    { core: false },
  );
  assert.equal(response.status, 400);
  assert.equal(core.calls, 1);
  assert.equal(gate().inFlight, 0);
});

test('serve: si el cliente corta mientras se lee, 499 y el lugar vuelve; la consulta recibe la señal', async () => {
  fakeCore();
  const controller = new AbortController();
  let reached;
  const started = new Promise((resolve) => (reached = resolve));
  const running = serve(
    requestOf(caller(), '/api/v1/prueba', { signal: controller.signal }),
    'prueba',
    async () => {
      const scope = currentScope();
      assert.ok(scope?.signal, 'la lectura corre dentro de un ámbito con señal');
      reached();
      await new Promise((_resolve, reject) =>
        scope.signal.addEventListener('abort', () => reject(new ScopeAborted())),
      );
      return okPage;
    },
  );
  await started;
  assert.equal(gate().inFlight, 1);
  controller.abort();
  const response = await running;
  assert.equal(response.status, 499);
  assert.equal(gate().inFlight, 0);
});

test('serve: sin conexión libre es 503 con Retry-After y el lugar vuelve', async () => {
  fakeCore();
  const { response } = await run(async () => {
    throw new ScopeBusy();
  });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('retry-after'), String(API_V1_LIMITS.retryAfterGlobalS));
  assert.equal(gate().inFlight, 0);
});

test('serve: la consulta que pasó del statement_timeout (57014) es 503 y el lugar vuelve', async () => {
  fakeCore();
  const { response } = await run(async () => {
    throw Object.assign(new Error('canceling statement'), { code: '57014' });
  });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('retry-after'), '30');
  assert.equal(gate().inFlight, 0);
});

test('serve: una excepción cualquiera es 503 con JSON, sin filtrar el mensaje, y el lugar vuelve', async () => {
  fakeCore();
  const { response } = await run(async () => {
    throw new Error('connect ECONNREFUSED 10.0.0.5:5432');
  });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.doesNotMatch(body.error, /10\.0\.0\.5/u);
  assert.equal(response.headers.get('retry-after'), '60');
  assert.equal(gate().inFlight, 0);
});

test('serve: si `produce` no termina, el pedido responde 503 a los 25 s (aquí, 40 ms) y corta la señal', async () => {
  fakeCore();
  const original = API_V1_LIMITS.requestTimeoutMs;
  API_V1_LIMITS.requestTimeoutMs = 40;
  let seen;
  let finish;
  try {
    const started = Date.now();
    const { response } = await run(() => {
      seen = currentScope().signal;
      // Un `produce` que IGNORA la señal: sigue corriendo después del plazo.
      return new Promise((resolve) => (finish = () => resolve(okPage)));
    });
    assert.ok(Date.now() - started < 1_500);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('retry-after'), '30');
    assert.match((await response.json()).error, /pasó de/u);
    assert.equal(seen.aborted, true, 'lo que siga corriendo recibe la señal cortada');
    finish();
    await sleep(5);
  } finally {
    API_V1_LIMITS.requestTimeoutMs = original;
  }
  assert.equal(gate().inFlight, 0, 'al asentarse el trabajo el lugar vuelve');
});

test('serve: el 503 por plazo sale a tiempo pero el lugar NO vuelve mientras la lectura siga viva: otro pedido de la llave recibe 429', async () => {
  const core = fakeCore();
  const original = API_V1_LIMITS.requestTimeoutMs;
  API_V1_LIMITS.requestTimeoutMs = 30;
  const who = caller();
  let finish;
  try {
    const first = await serve(
      requestOf(who),
      'prueba',
      () => new Promise((resolve) => (finish = () => resolve(okPage))),
    );
    assert.equal(first.status, 503);
    // La lectura del primero ignora la señal y sigue usando la base: el lugar sigue ocupado.
    assert.equal(gate().inFlight, 1);
    const second = await serve(requestOf(who), 'prueba', async () => okPage);
    assert.equal(second.status, 429);
    assert.equal(core.calls, 1, 'el segundo ni llegó al núcleo');
    finish();
    await sleep(5);
    assert.equal(gate().inFlight, 0);
    const third = await serve(requestOf(who), 'prueba', async () => okPage);
    assert.equal(third.status, 200);
  } finally {
    API_V1_LIMITS.requestTimeoutMs = original;
  }
});

test('serve: una lectura que no se asienta nunca devuelve el lugar pasado orphanGraceMs', async () => {
  fakeCore();
  const originalTimeout = API_V1_LIMITS.requestTimeoutMs;
  const originalGrace = API_V1_LIMITS.orphanGraceMs;
  API_V1_LIMITS.requestTimeoutMs = 20;
  API_V1_LIMITS.orphanGraceMs = 60;
  try {
    const { response } = await run(() => new Promise(() => undefined));
    assert.equal(response.status, 503);
    assert.equal(gate().inFlight, 1);
    await sleep(120);
    assert.equal(gate().inFlight, 0);
  } finally {
    API_V1_LIMITS.requestTimeoutMs = originalTimeout;
    API_V1_LIMITS.orphanGraceMs = originalGrace;
  }
});

test('serve: la misma llave con otro pedido en curso recibe 429 sin que se cuente, y al terminar el primero pasa', async () => {
  const core = fakeCore();
  const who = caller();
  let finish;
  const first = serve(
    requestOf(who),
    'prueba',
    () => new Promise((resolve) => (finish = () => resolve(okPage))),
  );
  await sleep(10);
  assert.equal(core.calls, 1);
  const second = await serve(requestOf(who), 'prueba', async () => okPage);
  assert.equal(second.status, 429);
  assert.equal(core.calls, 1, 'el 429 por concurrencia no llegó al núcleo');
  finish();
  assert.equal((await first).status, 200);
  const third = await serve(requestOf(who), 'prueba', async () => okPage);
  assert.equal(third.status, 200);
  assert.equal(gate().inFlight, 0);
});

test('serve: la consulta corre con el tope de tiempo y los lugares de la API', async () => {
  fakeCore();
  let inside;
  await run(async () => {
    inside = currentScope();
    return okPage;
  });
  assert.equal(inside.timeoutMs, API_V1_LIMITS.queryTimeoutMs);
  assert.equal(inside.acquireMs, API_V1_LIMITS.poolAcquireMs);
  assert.ok(inside.slots instanceof QuerySlots);
  assert.equal(inside.owner, 'cuenta-1', 'la cuenta de la llave, para limitar sus lecturas compartidas');
  assert.equal(inside.closed, true, 'el ámbito se cerró al terminar');
});

/* ----------------------------------------------------- llaves rechazadas (M1) */

test('la misma llave rechazada cuenta una vez y sus repeticiones, a ritmo menor', () => {
  const ledger = new FailureLedger(3, 600_000);
  const now = 1_000;
  for (let i = 0; i < 5; i += 1) {
    const admission = ledger.admit('1.2.3.4', now + i, 'llave-mala');
    assert.equal(admission.ok, true);
    admission.ticket.confirm();
  }
  // Una llave, cinco rechazos: una sola llave distinta, con el peso de la primera más ninguna repetición completa.
  assert.equal(ledger.count('1.2.3.4', now + 20), 1);
  assert.equal(ledger.load('1.2.3.4', now + 20), 1);
  // La quinta repetición sube el peso a 2.
  for (let i = 0; i < 2; i += 1) ledger.admit('1.2.3.4', now + 30 + i, 'llave-mala').ticket.confirm();
  assert.equal(ledger.load('1.2.3.4', now + 40), 2);
});

test('una sola llave inválida repetida sin fin llega igual al tope de su dirección', () => {
  const ledger = new FailureLedger(3, 600_000);
  let blockedAt = -1;
  for (let i = 0; i < 100; i += 1) {
    const admission = ledger.admit('1.2.3.4', 1_000 + i, 'llave-mala');
    if (!admission.ok) {
      blockedAt = i;
      break;
    }
    admission.ticket.confirm();
  }
  assert.ok(blockedAt > 0 && blockedAt <= 3 * 5 + 1, `bloqueó en el intento ${blockedAt}`);
  // Ya bloqueada, otra llave de la misma dirección tampoco pasa; otra dirección sí.
  assert.equal(ledger.admit('1.2.3.4', 2_000, 'otra').ok, false);
  assert.equal(ledger.admit('5.6.7.8', 2_000, 'otra').ok, true);
});

test('una repetición que se libera (el núcleo no contestó) no suma', () => {
  const ledger = new FailureLedger(3, 600_000);
  ledger.admit('1.2.3.4', 0, 'k').ticket.confirm();
  for (let i = 0; i < 20; i += 1) ledger.admit('1.2.3.4', 1 + i, 'k').ticket.release();
  assert.equal(ledger.load('1.2.3.4', 100), 1);
});

test('llaves distintas sí suman y al llegar al tope se bloquea la dirección', () => {
  const ledger = new FailureLedger(3, 600_000);
  for (const key of ['a', 'b', 'c']) {
    const admission = ledger.admit('1.2.3.4', 0, key);
    assert.equal(admission.ok, true);
    admission.ticket.confirm();
  }
  const fourth = ledger.admit('1.2.3.4', 1_000, 'd');
  assert.equal(fourth.ok, false);
  // Ya en el tope, una llave ya contada tampoco pasa por la cuenta.
  assert.equal(ledger.admit('1.2.3.4', 1_000, 'a').ok, false);
  // Otra dirección no se entera.
  assert.equal(ledger.admit('5.6.7.8', 1_000, 'a').ok, true);
});

test('sin huella de llave cada rechazo cuenta, como antes', () => {
  const ledger = new FailureLedger(2, 600_000);
  ledger.admit('1.1.1.1', 0).ticket.confirm();
  ledger.admit('1.1.1.1', 1).ticket.confirm();
  assert.equal(ledger.admit('1.1.1.1', 2).ok, false);
});

test('una llave aceptada se olvida en cuanto el núcleo deja de aceptarla', () => {
  const memory = new PlanMemory(1_000);
  memory.remember('h', { planCode: 'p', used: 1 }, 0);
  assert.ok(memory.recall('h', 10));
  memory.forget('h');
  assert.equal(memory.recall('h', 10), undefined);
});

test('una llave buena y recordada de una dirección bloqueada pasa; una desconocida, no', async () => {
  const who = caller();
  // La dirección de otra persona agotó sus llaves rechazadas.
  fakeCore();
  (await authorize(requestOf(who), { heavy: true })).caller.release();
  fakeCore(() => ({ ok: false, status: 404, code: 'NOT_FOUND', message: '' }));
  for (let i = 0; i < 20; i += 1) {
    counter += 1;
    const wrong = { key: `obs_live_${String(counter).padStart(43, 'z')}`, ip: who.ip };
    assert.equal((await authorize(requestOf(wrong), {})).response.status, 401);
  }
  // Una llave nueva desde esa dirección ya no llega al núcleo: 429.
  counter += 1;
  const stranger = { key: `obs_live_${String(counter).padStart(43, 'y')}`, ip: who.ip };
  const refused = await authorize(requestOf(stranger), {});
  assert.equal(refused.response.status, 429);
  // La llave buena, que el núcleo aceptó antes, sigue pasando desde la misma dirección.
  fakeCore();
  const again = await authorize(requestOf(who), { heavy: true });
  assert.equal(again.ok, true);
  again.caller.release();
});

/* ----------------------------------------------------- formato de los errores */

test('todo error de la API es JSON en castellano con CORS, sin caché y con su estado', async () => {
  const response = apiError(429, 'Demasiadas.', { 'Retry-After': '2' }, { planes: '/servicios' });
  assert.equal(response.status, 429);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json/u);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('retry-after'), '2');
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual(await response.json(), { error: 'Demasiadas.', planes: '/servicios' });
});

test('el 404 de una ruta desconocida es JSON, no la página del tablero', async () => {
  const response = notFoundResponse('/api/v1/xyz');
  assert.equal(response.status, 404);
  assert.match(response.headers.get('content-type') ?? '', /^application\/json/u);
  const body = await response.json();
  assert.match(body.error, /No existe la ruta «\/api\/v1\/xyz»/u);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
});

test('el 405 es JSON, dice qué métodos hay y recorta el método que viene de fuera', async () => {
  const response = methodNotAllowedResponse('POST');
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET, HEAD, OPTIONS');
  assert.match((await response.json()).error, /solo lectura/u);
  const long = await methodNotAllowedResponse('X'.repeat(500)).json();
  assert.ok(long.error.length < 200);
});

test('los encabezados de cupo y de tope se pueden leer desde el navegador', () => {
  const exposed = CORS_HEADERS['Access-Control-Expose-Headers'];
  for (const name of EXPOSED_HEADERS) assert.ok(exposed.includes(name));
  assert.ok(exposed.includes('Retry-After'));
});

test('el comodín es opcional, para que /api/v1 y /api/v1/ también den el 404 en JSON', async () => {
  // El nombre de la carpeta es el contrato de Next: `[[...ruta]]` casa con cero segmentos.
  const wildcard = await import('../../src/app/api/v1/[[...ruta]]/route.ts');
  for (const path of ['/api/v1', '/api/v1/', '/api/v1/no-existe']) {
    const response = wildcard.GET(new Request(`https://datosbolivia.test${path}`));
    assert.equal(response.status, 404);
    assert.match(response.headers.get('content-type') ?? '', /^application\/json/u);
  }
  assert.equal(wildcard.OPTIONS().status, 204);
});

// El middleware real se ejecuta con `NextRequest` en `api-v1-middleware.test.mjs`.

/* ------------------------------------------------ tope de tiempo y cancelación */

/** Un pool de mentira que anota todo lo que se le pide. */
function fakePool({ onQuery, connectDelay = 0, cancelable = false } = {}) {
  const log = [];
  const releases = [];
  let cancelRunning;
  const client = {
    processID: 4242,
    async query(...args) {
      log.push(typeof args[0] === 'string' ? args[0] : 'config');
      if (typeof args[0] === 'string' && /^(BEGIN|COMMIT|ROLLBACK)/u.test(args[0]))
        return { rows: [] };
      if (cancelable) {
        // Como PostgreSQL: la consulta en curso termina con 57014 cuando alguien pide cancelarla.
        return new Promise((_resolve, reject) => {
          cancelRunning = () => reject(Object.assign(new Error('canceling statement'), { code: '57014' }));
        });
      }
      return onQuery ? onQuery(...args) : { rows: [{ ok: 1 }] };
    },
    release(destroy) {
      releases.push(destroy);
    },
  };
  const pool = {
    async connect() {
      if (connectDelay) await sleep(connectDelay);
      return client;
    },
    async query(...args) {
      log.push(`pool:${args[0]}:${JSON.stringify(args[1])}`);
      if (/pg_cancel_backend/u.test(String(args[0]))) cancelRunning?.();
      return { rows: [] };
    },
  };
  return { pool, log, releases, client };
}

const scope = (over = {}) => ({ timeoutMs: 8_000, acquireMs: 100, closed: false, ...over });

test('la consulta corre en una transacción con su propio statement_timeout', async () => {
  const { pool, log, releases } = fakePool();
  const result = await scopedQuery(pool, scope({ timeoutMs: 8_000 }), ['SELECT 1', []]);
  assert.deepEqual(result, { rows: [{ ok: 1 }] });
  assert.deepEqual(log, ['BEGIN; SET LOCAL statement_timeout = 8000', 'SELECT 1', 'COMMIT']);
  assert.deepEqual(releases, [false]);
});

test('el tope de tiempo es siempre un entero positivo', async () => {
  const { pool, log } = fakePool();
  await scopedQuery(pool, scope({ timeoutMs: 7_999.9 }), ['SELECT 1']);
  assert.equal(log[0], 'BEGIN; SET LOCAL statement_timeout = 7999');
  const zero = fakePool();
  await scopedQuery(zero.pool, scope({ timeoutMs: 0 }), ['SELECT 1']);
  assert.equal(zero.log[0], 'BEGIN; SET LOCAL statement_timeout = 1');
});

test('si la consulta falla se deshace la transacción y se propaga el error original', async () => {
  const boom = Object.assign(new Error('canceling statement'), { code: '57014' });
  const { pool, log, releases } = fakePool({
    onQuery: () => {
      throw boom;
    },
  });
  await assert.rejects(scopedQuery(pool, scope(), ['SELECT pesada']), (error) => error === boom);
  assert.deepEqual(log.slice(-1), ['ROLLBACK']);
  assert.deepEqual(releases, [false]);
});

test('si el pedido se corta con la consulta en curso, se pide cancelarla y la conexión se destruye', async () => {
  const controller = new AbortController();
  // Nadie llama a nada «a mano»: es `pg_cancel_backend` el que termina la consulta, como en PostgreSQL.
  const { pool, log, releases } = fakePool({ cancelable: true });
  const running = scopedQuery(pool, scope({ signal: controller.signal }), ['SELECT lenta']);
  await sleep(10);
  controller.abort();
  await assert.rejects(running, ScopeAborted);
  assert.ok(log.includes('pool:SELECT pg_cancel_backend($1):[4242]'));
  assert.deepEqual(releases, [true]);
});

test('el lugar de consulta se devuelve también cuando la consulta se cancela', async () => {
  const controller = new AbortController();
  const lugares = new QuerySlots(1);
  const { pool } = fakePool({ cancelable: true });
  const running = scopedQuery(pool, scope({ signal: controller.signal, slots: lugares }), ['SELECT lenta']);
  await sleep(10);
  assert.equal(lugares.busy, 1);
  controller.abort();
  await assert.rejects(running, ScopeAborted);
  assert.equal(lugares.busy, 0);
});

test('un pedido ya cortado no llega a pedir conexión', async () => {
  const controller = new AbortController();
  controller.abort();
  const { pool, log } = fakePool();
  await assert.rejects(
    scopedQuery(pool, scope({ signal: controller.signal }), ['SELECT 1']),
    ScopeAborted,
  );
  assert.deepEqual(log, []);
});

test('sin conexión libre a tiempo es ScopeBusy, la que llega tarde se devuelve y el lugar se suelta', async () => {
  const lugares = new QuerySlots(1);
  const { pool, releases } = fakePool({ connectDelay: 60 });
  await assert.rejects(
    scopedQuery(pool, scope({ acquireMs: 10, slots: lugares }), ['SELECT 1']),
    ScopeBusy,
  );
  assert.equal(lugares.busy, 0);
  await sleep(100);
  assert.deepEqual(releases, [undefined]);
});

test('el ámbito vale dentro del pedido y se cierra al terminar, también para lo que sobrevive', async () => {
  assert.equal(currentScope(), undefined);
  let leaked;
  let later;
  await runInScope({ timeoutMs: 5_000, acquireMs: 100 }, async () => {
    const inside = currentScope();
    assert.equal(inside?.timeoutMs, 5_000);
    // Un temporizador que nace dentro hereda el contexto…
    later = new Promise((resolve) => {
      setTimeout(() => {
        leaked = currentScope();
        resolve();
      }, 20);
    });
  });
  await later;
  // …pero el ámbito ya se cerró: no le impone tope ni señal a nadie más.
  assert.equal(leaked, undefined);
  assert.equal(currentScope(), undefined);
});

// La fachada real del pool (`db.ts`) se ejecuta en `api-v1-db-fachada.test.mjs`.

/* ----------------------------------------------- lecturas compartidas (held) */

test('outsideScope corre fuera del ámbito, también lo que arranca dentro', async () => {
  let sync;
  let later;
  await runInScope({ timeoutMs: 5_000, acquireMs: 100 }, async () => {
    const work = outsideScope(async () => {
      sync = currentScope();
      await sleep(5);
      later = currentScope();
      return 1;
    });
    assert.ok(currentScope(), 'el ámbito sigue vigente fuera de outsideScope');
    await work;
  });
  assert.equal(sync, undefined);
  assert.equal(later, undefined);
});

test('una lectura compartida que nace en un pedido de la API que se cancela NO le llega al visitante que la espera', async () => {
  const controller = new AbortController();
  let builtInScope;
  // Como la fachada del pool: dentro de un ámbito cortado, la consulta falla.
  const build = async () => {
    builtInScope = currentScope();
    await sleep(20);
    if (currentScope()?.signal?.aborted) throw new ScopeAborted();
    return 'cifras';
  };
  // El primer pedido de la proceso es de la API y lo cancela su cliente.
  const apiRequest = runInScope(
    { timeoutMs: 10_000, acquireMs: 5_000, signal: controller.signal },
    () => held('compartida-1', build),
  );
  // Un visitante del sitio pide lo mismo mientras se construye: espera la misma promesa.
  const visitor = held('compartida-1', async () => 'otra construcción que no debería correr');
  controller.abort();
  assert.equal(await visitor, 'cifras');
  assert.equal(await apiRequest, 'cifras');
  // Ni la señal ni el tope de diez segundos del pedido de la API: un ámbito propio, el de las lecturas compartidas.
  assert.equal(builtInScope?.signal, undefined, 'sin la señal del pedido de la API');
  assert.equal(builtInScope?.timeoutMs, SHARED_READ_LIMITS.timeoutMs);
  assert.notEqual(builtInScope?.timeoutMs, API_V1_LIMITS.queryTimeoutMs);
});

test('una lectura compartida pedida por el sitio (sin ámbito) corre sin ámbito alguno', async () => {
  let seen = 'sin correr';
  await held('compartida-sitio', async () => {
    seen = currentScope();
    return 1;
  });
  assert.equal(seen, undefined);
});

test('las lecturas compartidas con claves que escoge el cliente: a lo sumo dos construcciones a la vez, el resto se rechaza al instante', async () => {
  let open = 0;
  let peakConnections = 0;
  let building = 0;
  let peakBuilds = 0;
  const log = [];
  const pool = {
    async connect() {
      open += 1;
      peakConnections = Math.max(peakConnections, open);
      return {
        processID: 1,
        async query(sql) {
          log.push(String(sql));
          if (typeof sql === 'string' && /^(BEGIN|COMMIT)/u.test(sql)) return { rows: [] };
          await sleep(10);
          return { rows: [] };
        },
        release() {
          open -= 1;
        },
      };
    },
    async query() {
      return { rows: [] };
    },
  };
  // Diez cuentas distintas, cada una con una clave distinta (como `views:*` o `search:*`).
  const reads = Array.from({ length: 10 }, (_unused, n) =>
    runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: `cuenta-${n}` }, async () => {
      try {
        // Clave escogida por el cliente (como `views:*`): `sharedRead` sin `fixed`.
        return await sharedRead(async () => {
          building += 1;
          peakBuilds = Math.max(peakBuilds, building);
          try {
            // Cada construcción abre tres consultas a la vez.
            await Promise.all([1, 2, 3].map((q) => scopedQuery(pool, currentScope(), [`SELECT ${n}.${q}`])));
            return 'ok';
          } finally {
            building -= 1;
          }
        });
      } catch (error) {
        return error;
      }
    }),
  );
  const results = await Promise.all(reads);
  assert.equal(SHARED_READ_LIMITS.builds, 2);
  assert.equal(peakBuilds, 2, 'nunca más de dos construcciones compartidas a la vez');
  assert.equal(results.filter((r) => r === 'ok').length, 2);
  assert.equal(results.filter((r) => r instanceof ScopeBusy).length, 8, 'las demás se rechazan sin hacer cola');
  assert.ok(peakConnections <= SHARED_READ_LIMITS.queries, `conexiones: ${peakConnections}`);
  assert.equal(open, 0);
  assert.ok(log.some((sql) => sql.includes(`statement_timeout = ${SHARED_READ_LIMITS.timeoutMs}`)));
});

test('una cuenta no puede tener dos construcciones compartidas ESCOGIDAS a la vez: no ocupa los lugares de las demás', async () => {
  let release;
  const gateOpen = new Promise((resolve) => (release = resolve));
  const first = runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'cuenta-sola' }, () =>
    sharedRead(async () => {
      await gateOpen;
      return 'uno';
    }),
  );
  await sleep(5);
  const second = runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'cuenta-sola' }, () =>
    sharedRead(async () => 'dos'),
  );
  await assert.rejects(second, ScopeBusy);
  // Otra cuenta sí tiene lugar.
  const other = await runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'otra-cuenta' }, () =>
    sharedRead(async () => 'tres'),
  );
  assert.equal(other, 'tres');
  release();
  assert.equal(await first, 'uno');
  // Terminada la primera, la cuenta vuelve a poder.
  assert.equal(
    await runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'cuenta-sola' }, () =>
      sharedRead(async () => 'cuatro'),
    ),
    'cuatro',
  );
});

test('con los lugares compartidos saturados por la API, una lectura de clave fija del sitio sigue completándose', async () => {
  let release;
  const gateOpen = new Promise((resolve) => (release = resolve));
  const hogs = ['a', 'b'].map((who) =>
    runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: `saturador-${who}` }, () =>
      sharedRead(async () => {
        await gateOpen;
        return who;
      }),
    ),
  );
  await sleep(5);
  // Los dos lugares están tomados: una tercera construcción de la API se rechaza…
  await assert.rejects(
    runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'saturador-c' }, () =>
      sharedRead(async () => 'c'),
    ),
    ScopeBusy,
  );
  // …pero el sitio (sin ámbito) no usa esos lugares: su lectura se completa.
  assert.equal(await held('fija-del-sitio', async () => 'sitio'), 'sitio');
  release();
  await Promise.all(hogs);
});

/** Ocupa los lugares de claves FIJAS (`held`) con cuentas distintas; devuelve cómo soltarlos. */
async function hogFixed(prefix) {
  let release;
  const gateOpen = new Promise((resolve) => (release = resolve));
  const hogs = Array.from({ length: SHARED_READ_LIMITS.fixedBuilds }, (_unused, n) =>
    runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: `${prefix}-${n}` }, () =>
      held(`${prefix}-${n}`, async () => {
        await gateOpen;
        return n;
      }),
    ),
  );
  await sleep(5);
  return async () => {
    release();
    await Promise.all(hogs);
  };
}

test('un ScopeBusy no queda guardado en la lectura compartida: la siguiente construcción corre', async () => {
  const free = await hogFixed('ocupa');
  await assert.rejects(
    runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'rechazada' }, () =>
      held('no-guardada', async () => 'de la API'),
    ),
    ScopeBusy,
  );
  // El sitio pide la misma clave: no encuentra una promesa rechazada, construye la suya.
  assert.equal(await held('no-guardada', async () => 'del sitio'), 'del sitio');
  await free();
});

test('sharedRead sin ámbito no usa los lugares compartidos y con ámbito sí', async () => {
  let inner;
  await sharedRead(async () => {
    inner = currentScope();
  });
  assert.equal(inner, undefined);
  await runInScope({ timeoutMs: 1, acquireMs: 1 }, () =>
    sharedRead(async () => {
      inner = currentScope();
    }),
  );
  assert.ok(inner?.slots instanceof QuerySlots);
});

test('la renovación de una lectura vencida corre fuera de todo ámbito: ni el del pedido que la dispara ni uno de lecturas compartidas', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const seen = [];
  const build = async () => {
    seen.push(currentScope());
    return `v${seen.length}`;
  };
  assert.equal(await held('compartida-2', build), 'v1');
  // Pasan más de cinco minutos: la próxima lectura sirve la vieja y renueva por detrás.
  t.mock.timers.tick(6 * 60_000);
  const served = await runInScope({ timeoutMs: 10_000, acquireMs: 5_000 }, () =>
    held('compartida-2', build),
  );
  assert.equal(served, 'v1');
  await sleep(10);
  assert.equal(seen.length, 2, 'se renovó');
  assert.equal(seen[0], undefined);
  // La renovación corre con el pool del sitio, sin ámbito: no hereda el del pedido ni ocupa un lugar de la API.
  assert.equal(seen[1], undefined);
});

/* ---------------------------- F3-25: lecturas compartidas anidadas y orden de publicación */

const { readTradeCodes, readTradeViews, searchProducts } = await import('../../src/lib/trade-records.ts');
const { parseQuery } = await import('../../src/lib/trade-records-query.ts');
const { SharedReadFailed, sharedReadNow } = await import('../../src/lib/db-scope.ts');

const sharedState = () => globalThis.__sharedReadState;

/** Un pool de mentira para `trade-records`: anota con qué ámbito y con cuántos lugares corre cada consulta. */
const tradeCalls = [];
globalThis.observatoryPool = {
  async query(sql) {
    const state = sharedState();
    tradeCalls.push({
      sql: String(sql),
      shared: currentScope()?.shared === true,
      builds: state?.builds.busy ?? 0,
      fixed: state?.fixed.busy ?? 0,
    });
    await sleep(2);
    return { rows: [] };
  },
};

/** Ocupa los dos lugares de construcción compartida con dos cuentas; devuelve cómo soltarlos. */
async function hogBuilds(prefix) {
  let release;
  const gateOpen = new Promise((resolve) => (release = resolve));
  const hogs = ['a', 'b'].map((who) =>
    runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: `${prefix}-${who}` }, () =>
      sharedRead(async () => {
        await gateOpen;
        return who;
      }),
    ),
  );
  await sleep(5);
  return async () => {
    release();
    await Promise.all(hogs);
  };
}

test('una lectura compartida que arranca dentro de otra (views -> codes) no pide otro lugar', async () => {
  tradeCalls.length = 0;
  const views = await runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'aduana-1' }, () =>
    readTradeViews(parseQuery(new URLSearchParams({ flow: 'X', from: '2019' })), [
      { name: 'v', by: 'country', limit: 5 },
    ]),
  );
  assert.ok(views.v, 'la vista salió');
  const codes = tradeCalls.filter((call) => /trade_code/u.test(call.sql));
  assert.ok(codes.length > 0, '`codes` se construyó dentro de la petición fría');
  for (const call of tradeCalls) {
    assert.equal(call.shared, true, 'todo corre en el ámbito compartido');
    assert.equal(call.builds, 1, 'un solo lugar de construcción ocupado, no dos');
    assert.equal(call.fixed, 0);
  }
  assert.equal(sharedState().builds.busy, 0);
  assert.equal(sharedState().owners.size, 0);
});

test('dos cuentas con peticiones frías de aduana a la vez no se rechazan entre sí (anidado)', async () => {
  const peticion = (who, from) =>
    runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: who }, async () => {
      try {
        return await readTradeViews(parseQuery(new URLSearchParams({ flow: 'M', from })), [
          { name: 'v', by: 'chapter', limit: 5 },
        ]);
      } catch (error) {
        return error;
      }
    });
  const [a, b] = await Promise.all([peticion('aduana-a', '2001'), peticion('aduana-b', '2002')]);
  assert.ok(!(a instanceof Error), `cuenta A: ${a}`);
  assert.ok(!(b instanceof Error), `cuenta B: ${b}`);
  assert.equal(sharedState().builds.busy, 0);
});

test('anidada: la lectura interna corre en el ámbito de la externa y no toma lugar, aunque los lugares estén tomados', async () => {
  let innerScope;
  const outer = runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'anidada' }, () =>
    sharedRead(async () => {
      const own = currentScope();
      const inner = await held('interna-n', async () => {
        innerScope = currentScope();
        return 'dentro';
      });
      assert.equal(innerScope, own, 'el mismo ámbito compartido');
      assert.equal(sharedState().builds.busy, 1);
      return inner;
    }),
  );
  assert.equal(await outer, 'dentro');
  assert.equal(innerScope.shared, true);
});

test('el lugar se pide ANTES de publicar: un visitante reanudado entre microtareas no recibe el ScopeBusy ajeno (held)', async () => {
  const free = await hogFixed('micro-held');
  let visitor;
  const apiRead = runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'micro-h-c' }, () => {
    // El visitante del sitio se reanuda en la microtarea que sigue al `held` de la API (fuera de su ámbito).
    outsideScope(() => queueMicrotask(() => (visitor = held('micro-clave', async () => 'del sitio'))));
    return held('micro-clave', async () => 'de la API');
  });
  await assert.rejects(apiRead, ScopeBusy);
  assert.equal(await visitor, 'del sitio', 'el visitante construyó lo suyo: no había entrada publicada con el rechazo');
  await free();
});

test('el lugar se pide ANTES de publicar: un visitante reanudado entre microtareas no recibe el ScopeBusy ajeno (remembered)', async () => {
  const free = await hogBuilds('micro-rem');
  let visitor;
  const apiRead = runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'micro-r-c' }, () => {
    outsideScope(() => queueMicrotask(() => (visitor = searchProducts('microtarea'))));
    return searchProducts('microtarea');
  });
  await assert.rejects(apiRead, ScopeBusy);
  assert.deepEqual(await visitor, [], 'el visitante leyó con el pool del sitio');
  await free();
});

test('sharedReadNow lanza el ScopeBusy de forma sincrónica y no deja nada anotado', async () => {
  const free = await hogBuilds('sinc');
  await runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'sinc-c' }, async () => {
    let ran = false;
    assert.throws(
      () =>
        sharedReadNow(async () => {
          ran = true;
        }),
      ScopeBusy,
    );
    assert.equal(ran, false, 'la construcción ni empezó');
  });
  assert.ok(!sharedState().owners.has('sinc-c'), 'la cuenta rechazada no queda anotada');
  await free();
});

test('lugares aparte para claves fijas: con los dos de claves escogidas tomados por otras cuentas, `codes` aún entra; una clave escogida, no', async () => {
  const free = await hogBuilds('reserva');
  const fija = await runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'reserva-c' }, () =>
    sharedRead(async () => 'codes', { fixed: true }),
  );
  assert.equal(fija, 'codes');
  await assert.rejects(
    runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'reserva-d' }, () =>
      sharedRead(async () => 'escogida'),
    ),
    ScopeBusy,
  );
  await free();
});

test('y al revés: con todos los lugares de claves fijas tomados, una fija se rechaza al instante y una escogida sigue entrando', async () => {
  const free = await hogFixed('fijas-llenas');
  assert.equal(sharedState().fixed.busy, SHARED_READ_LIMITS.fixedBuilds);
  await assert.rejects(
    runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'fijas-llenas-x' }, () =>
      sharedRead(async () => 'otra fija', { fixed: true }),
    ),
    ScopeBusy,
  );
  assert.equal(
    await runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'fijas-llenas-y' }, () =>
      sharedRead(async () => 'escogida'),
    ),
    'escogida',
  );
  await free();
  assert.equal(sharedState().fixed.busy, 0);
});

/* ---------------- V2-25: lecturas fijas distintas en una misma petición (la cuenta no se rechaza a sí misma) */

test('dos lecturas fijas DISTINTAS de la misma cuenta en la misma petición no se rechazan entre sí (observatory + sources)', async () => {
  const { readObservatory, readSources } = await import('../../src/lib/series.ts');
  const outcomes = await runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'misma-peticion' }, () =>
    Promise.allSettled([readObservatory(), readSources()]),
  );
  // La base de mentira devuelve filas vacías: lo que importa es que NINGUNA sea el rechazo de admisión.
  for (const outcome of outcomes) {
    assert.ok(
      outcome.status === 'fulfilled' || !(outcome.reason instanceof ScopeBusy),
      `rechazada por admisión: ${outcome.status === 'rejected' ? outcome.reason : ''}`,
    );
  }
  assert.equal(sharedState().owners.has('misma-peticion'), false, 'las fijas no anotan a la cuenta');
});

test('con claves fijas de control: dos lecturas distintas de una cuenta dan [ok, ok]; con claves escogidas, la segunda se rechaza (se mantiene el tope)', async () => {
  const gated = (who, open) => async () => {
    await open;
    return who;
  };
  const opened = Promise.resolve();
  const fijas = await runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'control-1' }, () =>
    Promise.allSettled([held('control-fija-a', gated('a', opened)), held('control-fija-b', gated('b', opened))]),
  );
  assert.deepEqual(
    fijas.map((outcome) => outcome.status === 'fulfilled' && outcome.value),
    ['a', 'b'],
  );
  const escogidas = await runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'control-2' }, () =>
    Promise.allSettled([sharedRead(gated('a', opened)), sharedRead(gated('b', opened))]),
  );
  assert.deepEqual(
    escogidas.map((outcome) => outcome.status),
    ['fulfilled', 'rejected'],
  );
  assert.ok(escogidas[1].reason instanceof ScopeBusy);
});

test('serve con el catálogo de series real y todo frío: seis llamadas seguidas de la misma cuenta, ninguna 503', async () => {
  const { seriesCatalogue } = await import('../../src/lib/api-v1/series.ts');
  const statuses = [];
  for (let n = 0; n < 6; n += 1) {
    fakeCore();
    const response = await serve(
      requestOf(caller(), '/api/v1/series'),
      'series',
      ({ params, offset, pageSize }) => seriesCatalogue(params, offset, pageSize),
    );
    statuses.push(response.status);
  }
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 200]);
  assert.equal(gate().inFlight, 0);
  assert.equal(sharedState().owners.size, 0);
});

test('la renovación en segundo plano de una clave caliente vencida NO toma el lugar de la cuenta que la disparó', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 5_000_000 });
  let release;
  const gateOpen = new Promise((resolve) => (release = resolve));
  let builds = 0;
  const build = async () => {
    builds += 1;
    if (builds > 1) await gateOpen;
    return `v${builds}`;
  };
  assert.equal(await held('renovacion-lugar', build), 'v1');
  t.mock.timers.tick(6 * 60_000);
  const during = {};
  await runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'renueva-c' }, async () => {
    // Una petición de la API encuentra la lectura vencida: sirve la vieja y dispara la renovación (que queda abierta).
    assert.equal(await held('renovacion-lugar', build), 'v1');
    await sleep(5);
    assert.equal(builds, 2, 'la renovación empezó y sigue en curso');
    during.builds = sharedState().builds.busy;
    during.fixed = sharedState().fixed.busy;
    during.owner = sharedState().owners.has('renueva-c');
    // La misma cuenta pide ahora una lectura fría escogida: no recibe ScopeBusy por algo que no pidió.
    during.next = await sharedRead(async () => 'fría');
  });
  assert.deepEqual(during, { builds: 0, fixed: 0, owner: false, next: 'fría' });
  release();
  await sleep(5);
  assert.equal(await held('renovacion-lugar', build), 'v2', 'la renovación terminó y reemplazó a la vieja');
});

test('un ScopeBusy tardío (la base saturada DENTRO de una lectura admitida) llega como SharedReadFailed, no como el rechazo de admisión', async () => {
  const lectura = runInScope({ timeoutMs: 10_000, acquireMs: 5_000, owner: 'tardio' }, () =>
    held('tardia', async () => {
      throw new ScopeBusy();
    }),
  );
  await assert.rejects(lectura, (error) => error instanceof SharedReadFailed && !(error instanceof ScopeBusy));
  // Y `serve` la contesta como un 503 de servicio ocupado.
  fakeCore();
  const { response } = await run(async () => {
    await sharedRead(async () => {
      throw new ScopeBusy();
    });
    return okPage;
  }, { core: false });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('retry-after'), String(API_V1_LIMITS.retryAfterGlobalS));
  assert.equal(gate().inFlight, 0);
});

test('abortar entre el BEGIN y el envío de la consulta: la consulta no se envía y la conexión se destruye', async () => {
  const controller = new AbortController();
  const { pool, log, releases } = fakePool({
    onQuery: () => {
      throw new Error('no debía llegar');
    },
  });
  const original = pool.connect;
  pool.connect = async () => {
    const client = await original();
    const query = client.query.bind(client);
    client.query = async (...args) => {
      const result = await query(...args);
      if (typeof args[0] === 'string' && args[0].startsWith('BEGIN')) controller.abort();
      return result;
    };
    return client;
  };
  await assert.rejects(scopedQuery(pool, scope({ signal: controller.signal }), ['SELECT 1']), ScopeAborted);
  assert.ok(!log.includes('SELECT 1'), 'la consulta no se envió');
  assert.deepEqual(releases, [true]);
});

/* ------------------------------------------------------- concurrencia por cuenta */

test('el tope por cuenta: una cuenta con tres llaves no ocupa los tres lugares globales', () => {
  const lanes = new ConcurrencyGate();
  const uno = lanes.tryAcquire('llave-1', 'cuenta-x');
  const dos = lanes.tryAcquire('llave-2', 'cuenta-x');
  const tres = lanes.tryAcquire('llave-3', 'cuenta-x');
  assert.equal(uno.ok && dos.ok, true);
  assert.equal(tres.ok, false);
  assert.equal(tres.scope, 'account');
  assert.equal(API_V1_LIMITS.concurrentPerAccount, 2);
  // Queda un lugar global para otra cuenta.
  const otra = lanes.tryAcquire('llave-4', 'cuenta-y');
  assert.equal(otra.ok, true);
  assert.equal(lanes.inFlightForAccount('cuenta-x'), 2);
  // Soltar (dos veces es inocuo) devuelve el lugar de la cuenta.
  uno.release();
  uno.release();
  assert.equal(lanes.inFlightForAccount('cuenta-x'), 1);
  assert.equal(lanes.tryAcquire('llave-3', 'cuenta-x').ok, true);
});

test('el rechazo por cuenta es 429 y dice si se contó', () => {
  const sin = gateRefusal('account');
  assert.equal(sin.status, 429);
  assert.match(sin.error, /cuenta/u);
  assert.match(sin.error, /no se contó/u);
  assert.match(gateRefusal('account', true).error, /sí se contó/u);
});

test('serve: con llaves reconocidas, la tercera llave de una cuenta recibe 429 sin llegar al núcleo; otra cuenta pasa', async () => {
  const cuenta = account({ subscriberAccountId: `cuenta-tres-llaves-${counter}` });
  const otra = account({ subscriberAccountId: `cuenta-otra-${counter}` });
  const quien = [caller(), caller(), caller()];
  const ajena = caller();
  const core = fakeCore((_path, _session, init) => ({
    ok: true,
    body: { data: { account: init.body.keyHash === sha(ajena.key) ? otra : cuenta, used: 1 } },
  }));
  // Se reconocen las cuatro llaves (cada una hace su primera consulta completa).
  for (const who of [...quien, ajena]) {
    assert.equal((await serve(requestOf(who), 'prueba', async () => okPage)).status, 200);
  }
  const llamadasAntes = core.calls;
  const abiertas = [];
  const retenidas = [];
  for (const who of quien.slice(0, 2)) {
    const lectura = new Promise((resolve) => retenidas.push(resolve));
    abiertas.push(serve(requestOf(who), 'prueba', () => lectura.then(() => okPage)));
  }
  await sleep(10);
  const tercera = await serve(requestOf(quien[2]), 'prueba', async () => okPage);
  assert.equal(tercera.status, 429);
  assert.match((await tercera.json()).error, /cuenta/u);
  assert.equal(core.calls, llamadasAntes + 2, 'la tercera no llegó al núcleo (llave recordada: no se contó)');
  const ajenaRespuesta = await serve(requestOf(ajena), 'prueba', async () => okPage);
  assert.equal(ajenaRespuesta.status, 200, 'otra cuenta tiene su lugar global');
  retenidas.forEach((resolve) => resolve());
  for (const respuesta of await Promise.all(abiertas)) assert.equal(respuesta.status, 200);
  assert.equal(gate().inFlight, 0);
});

/* ------------------------------------------ serve: ramas que faltaban cubrir */

test('serve: el cliente ya se había ido cuando termina la autorización: 499, `produce` no corre y el lugar vuelve (llave no recordada, sí cuenta)', async () => {
  const core = fakeCore();
  const controller = new AbortController();
  controller.abort();
  let produced = false;
  const response = await serve(
    requestOf(caller(), '/api/v1/prueba', { signal: controller.signal }),
    'prueba',
    async () => {
      produced = true;
      return okPage;
    },
  );
  assert.equal(response.status, 499);
  assert.equal(produced, false);
  assert.equal(core.calls, 1, 'la llave no se recordaba: el núcleo ya la había contado');
  assert.equal(gate().inFlight, 0);
  assert.equal(slots().busy, 0);
});

test('serve: si `produce` rechaza con una lectura hermana todavía viva, el pedido responde y el lugar vuelve', async () => {
  fakeCore();
  let sister;
  let finish;
  const { response } = await run(async () => {
    sister = new Promise((resolve) => (finish = resolve));
    // Una lectura rechaza al instante y la otra sigue: `Promise.all` rechaza con la primera.
    await Promise.all([Promise.reject(new Error('falló la primera')), sister]);
    return okPage;
  });
  assert.equal(response.status, 503);
  assert.equal(gate().inFlight, 0, 'el lugar vuelve cuando `produce` se asienta, aunque la hermana viva');
  finish();
  await sleep(5);
  assert.equal(gate().inFlight, 0);
});

test('serveObject: autoriza sin ocupar lugar de concurrencia y responde el objeto con los encabezados de cupo', async () => {
  fakeCore();
  const { serveObject } = await import('../../src/lib/api-v1/responder.ts');
  const response = await serveObject(requestOf(caller(), '/api/v1/uso'), 'uso', (who) => ({
    plan: who.plan.code,
  }));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).plan, PLAN.code);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.ok(response.headers.get('x-cupo-limite'));
  assert.equal(gate().inFlight, 0);
  // Sin llave, el mismo 401 que el resto.
  assert.equal((await serveObject(requestOf({ ip: '203.0.113.201' }), 'uso', () => ({}))).status, 401);
});

/* --------------------------------------------------------------- PROXY_SALTOS */

const { clientAddress, proxyHops, NO_ADDRESS } = await import('../../src/lib/client-address.ts');
const headers = (map) => ({ get: (name) => map[name.toLowerCase()] ?? null });

test('PROXY_SALTOS vale 1 si falta o no es un número; 0 es un valor explícito y válido', () => {
  assert.equal(proxyHops(undefined), 1);
  assert.equal(proxyHops(''), 1);
  assert.equal(proxyHops('abc'), 1);
  assert.equal(proxyHops('-3'), 1);
  assert.equal(proxyHops('1.5'), 1);
  assert.equal(proxyHops('0'), 0);
  assert.equal(proxyHops(' 0 '), 0);
  assert.equal(proxyHops('2'), 2);
  assert.equal(proxyHops('99'), 8, 'un valor absurdo se acota');
});

test('con PROXY_SALTOS=0 no se lee ninguna cabecera: X-Forwarded-For y X-Real-IP falsificados son `sin-ip`', () => {
  const forged = headers({
    'x-forwarded-for': '203.0.113.50, 198.51.100.7',
    'x-real-ip': '192.0.2.99',
  });
  assert.equal(clientAddress(forged, 0), NO_ADDRESS);
  // Quien cambia las cabeceras en cada pedido sigue siendo la misma dirección.
  for (let i = 0; i < 20; i += 1) {
    const other = headers({ 'x-forwarded-for': `203.0.113.${i}`, 'x-real-ip': `192.0.2.${i}` });
    assert.equal(clientAddress(other, 0), NO_ADDRESS);
  }
});

test('con un proxy se toma la última entrada de X-Forwarded-For, nunca la que escribe el cliente', () => {
  // El cliente escribió «9.9.9.9»; el proxy agregó a quien le habló.
  const spoofed = headers({ 'x-forwarded-for': '9.9.9.9, 203.0.113.7' });
  assert.equal(clientAddress(spoofed, 1), '203.0.113.7');
  // Con dos proxies (CDN + Coolify) es la penúltima.
  const behindCdn = headers({ 'x-forwarded-for': '9.9.9.9, 203.0.113.7, 198.51.100.1' });
  assert.equal(clientAddress(behindCdn, 2), '203.0.113.7');
});

test('un X-Real-IP falsificado no se usa jamás, ni con la cadena corta', () => {
  const forged = headers({ 'x-real-ip': '203.0.113.7' });
  assert.equal(clientAddress(forged, 1), NO_ADDRESS);
  assert.equal(
    clientAddress(headers({ 'x-forwarded-for': '9.9.9.9', 'x-real-ip': '203.0.113.7' }), 2),
    NO_ADDRESS,
  );
  assert.equal(clientAddress(headers({}), 1), NO_ADDRESS);
});

test('lo que no es una IP o es larguísimo cae en `sin-ip`: las claves de los mapas no crecen con lo que escribe el cliente', () => {
  for (const junk of [
    'no-soy-una-ip',
    '999.1.1.1',
    '1.2.3',
    'fe80::1%eth0',
    'a'.repeat(500),
  ]) {
    assert.equal(clientAddress(headers({ 'x-forwarded-for': `9.9.9.9, ${junk}` }), 1), NO_ADDRESS, junk.slice(0, 30));
  }
  // Un encabezado de decenas de kilobytes no se recorre entero.
  const huge = `${'1.1.1.1, '.repeat(10_000)}203.0.113.7`;
  assert.equal(clientAddress(headers({ 'x-forwarded-for': huge }), 1), '203.0.113.7');
});

test('IPv4 e IPv6 bien formadas pasan; el IPv6 se normaliza a minúsculas', () => {
  assert.equal(clientAddress(headers({ 'x-forwarded-for': '203.0.113.7' }), 1), '203.0.113.7');
  assert.equal(clientAddress(headers({ 'x-forwarded-for': '2001:DB8::1' }), 1), '2001:db8::1');
  assert.equal(clientAddress(headers({ 'x-forwarded-for': '::ffff:192.0.2.1' }), 1), '::ffff:192.0.2.1');
});

test('ip-limit EJECUTADO: `clientIp` lee PROXY_SALTOS del entorno y aplica la regla pura (sin proxy no se lee ninguna cabecera)', async () => {
  const { clientIp } = await import('../../src/lib/ip-limit.ts');
  const pedido = new Request('https://datosbolivia.test/api/v1/series', {
    headers: { 'x-forwarded-for': '9.9.9.9, 203.0.113.7', 'x-real-ip': '198.51.100.1' },
  });
  const antes = process.env.PROXY_SALTOS;
  try {
    delete process.env.PROXY_SALTOS;
    assert.equal(clientIp(pedido), '203.0.113.7', 'sin la variable: un proxy, la última entrada');
    process.env.PROXY_SALTOS = '2';
    assert.equal(clientIp(pedido), '9.9.9.9');
    process.env.PROXY_SALTOS = '0';
    assert.equal(clientIp(pedido), NO_ADDRESS, 'sin proxy no se lee ninguna cabecera');
    process.env.PROXY_SALTOS = 'basura';
    assert.equal(clientIp(pedido), '203.0.113.7', 'un valor que no es número vale 1');
  } finally {
    if (antes === undefined) delete process.env.PROXY_SALTOS;
    else process.env.PROXY_SALTOS = antes;
  }
});

test('PROXY_SALTOS está declarada una sola vez en el despliegue, con 1 por omisión (configuración, no código)', () => {
  // Es un archivo de despliegue, no código: se lee por líneas, sin interpretar el YAML.
  const entradas = lf(source('docker-compose.coolify.yml'))
    .split('\n')
    .map((linea) => linea.trim())
    .filter((linea) => linea.startsWith('PROXY_SALTOS:'));
  assert.deepEqual(entradas, ['PROXY_SALTOS: ${PROXY_SALTOS:-1}']);
  const ejemplo = lf(source('.env.example'))
    .split('\n')
    .filter((linea) => linea.replace(/^#\s*/u, '').startsWith('PROXY_SALTOS='));
  assert.equal(ejemplo.length, 1);
});

/* ---------------------------- V2-25: el almacén del ámbito es uno solo aunque el módulo se cargue dos veces */

test('db-scope cargado DOS veces (como podría hacer Next con dos paquetes) comparte el ámbito: lo que abre una copia lo ve la otra', async () => {
  const otra = await import('../../src/lib/db-scope.ts?segunda-carga');
  assert.notEqual(otra.runInScope, runInScope, 'son dos instancias del módulo');
  let visto;
  await runInScope({ timeoutMs: 1_234, acquireMs: 10, owner: 'doble-carga' }, async () => {
    visto = otra.currentScope();
  });
  assert.equal(visto?.timeoutMs, 1_234, 'la otra copia ve el ámbito que abrió esta');
  assert.equal(visto?.owner, 'doble-carga');
  // Y al revés: `serve` (una copia) abre el ámbito, la fachada del pool (la otra) lo aplica.
  await otra.runInScope({ timeoutMs: 4_321, acquireMs: 10 }, async () => {
    visto = currentScope();
  });
  assert.equal(visto?.timeoutMs, 4_321);
});
