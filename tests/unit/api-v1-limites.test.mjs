/*
 * Las protecciones de /api/v1: tope de concurrencia, tope de tiempo de la
 * consulta, orden de las comprobaciones, cuenta de llaves rechazadas y formato
 * de los errores.
 *
 * Correr con: node --test tests/unit/api-v1-limites.test.mjs
 *
 * No hay concurrencia real aquí: son piezas puras y un pool de mentira. Que el
 * tope aguante una ráfaga de verdad contra la base se prueba en un despliegue.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { FailureLedger, PlanMemory } from '../../src/lib/api-v1/contrato.ts';
import {
  CORS_HEADERS,
  EXPOSED_HEADERS,
  apiError,
  methodNotAllowedResponse,
  notFoundResponse,
} from '../../src/lib/api-v1/errores.ts';
import { API_V1_LIMITS, ConcurrencyGate, gateRefusal } from '../../src/lib/api-v1/limites.ts';
import { clientAddress, proxyHops } from '../../src/lib/client-address.ts';
import {
  ScopeAborted,
  ScopeBusy,
  currentScope,
  runInScope,
  scopedQuery,
} from '../../src/lib/db-scope.ts';

const source = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
const lf = (text) => text.replace(/\r\n/gu, '\n');

/* ------------------------------------------------------------- concurrencia */

test('los valores de protección están juntos y son los acordados', () => {
  assert.equal(API_V1_LIMITS.concurrentPerKey, 1);
  assert.equal(API_V1_LIMITS.concurrentGlobal, 3);
  assert.ok(API_V1_LIMITS.queryTimeoutMs >= 8_000 && API_V1_LIMITS.queryTimeoutMs <= 10_000);
  // El tope de la API es menor que el pool del sitio (10) y que su espera (30 s).
  assert.ok(API_V1_LIMITS.concurrentGlobal < 10);
  assert.ok(API_V1_LIMITS.queryTimeoutMs < 30_000);
});

test('una llave admite un pedido pesado a la vez', () => {
  const gate = new ConcurrencyGate();
  const first = gate.tryAcquire('llave-a');
  assert.equal(first.ok, true);
  const second = gate.tryAcquire('llave-a');
  assert.deepEqual(second, {
    ok: false,
    scope: 'key',
    retryAfter: API_V1_LIMITS.retryAfterPerKeyS,
  });
  // Otra llave no se entera.
  assert.equal(gate.tryAcquire('llave-b').ok, true);
  first.release();
  assert.equal(gate.tryAcquire('llave-a').ok, true);
});

test('toda la API admite tres pedidos pesados a la vez y el cuarto es un 503', () => {
  const gate = new ConcurrencyGate();
  const slots = ['a', 'b', 'c'].map((key) => gate.tryAcquire(key));
  assert.ok(slots.every((slot) => slot.ok));
  assert.equal(gate.inFlight, 3);
  const fourth = gate.tryAcquire('d');
  assert.deepEqual(fourth, {
    ok: false,
    scope: 'global',
    retryAfter: API_V1_LIMITS.retryAfterGlobalS,
  });
  slots[1].release();
  assert.equal(gate.tryAcquire('d').ok, true);
});

test('un pedido rechazado por concurrencia no ocupa ni deja nada anotado', () => {
  const gate = new ConcurrencyGate();
  const held = gate.tryAcquire('a');
  for (let i = 0; i < 50; i += 1) assert.equal(gate.tryAcquire('a').ok, false);
  assert.equal(gate.inFlight, 1);
  assert.equal(gate.inFlightFor('a'), 1);
  held.release();
  assert.equal(gate.inFlight, 0);
  assert.equal(gate.inFlightFor('a'), 0);
});

test('soltar un lugar dos veces no cuenta doble', () => {
  const gate = new ConcurrencyGate();
  const one = gate.tryAcquire('a');
  const other = gate.tryAcquire('b');
  one.release();
  one.release();
  assert.equal(gate.inFlight, 1);
  assert.equal(gate.inFlightFor('b'), 1);
  other.release();
  assert.equal(gate.inFlight, 0);
});

test('la llave que está al tope recibe 429; el servidor ocupado, 503, y ninguno dice que se contó', () => {
  const perKey = gateRefusal('key');
  const global = gateRefusal('global');
  assert.equal(perKey.status, 429);
  assert.equal(global.status, 503);
  assert.match(perKey.error, /no se contó/u);
  assert.match(global.error, /no se contó/u);
});

test('si la llave y el servidor están al tope, se culpa primero a la llave', () => {
  const gate = new ConcurrencyGate(1, 1);
  gate.tryAcquire('a');
  const again = gate.tryAcquire('a');
  assert.equal(again.ok, false);
  assert.equal(again.scope, 'key');
});

/* ------------------------------------------------ orden de las comprobaciones */

test('los parámetros se validan antes de autorizar y contar cupo', () => {
  const responder = lf(source('src/lib/api-v1/responder.ts'));
  const validated = responder.indexOf('validate(params)');
  const authorized = responder.indexOf('await authorize(');
  assert.ok(validated > 0 && authorized > validated, 'validate va antes de authorize');
  assert.ok(responder.includes('precheck:'), 'el 400 sale por precheck, antes de reservar nada');
  // El 400 previo no cuenta: lleva el cupo de la última consulta, no uno descontado.
  assert.match(responder, /badRequest\(invalid, quota\)/u);
});

test('en authorize, lo gratis va antes de lo que cuenta cupo', () => {
  const auth = lf(source('src/lib/api-v1/auth.ts'));
  const order = [
    "bearer.kind !== 'key'",
    'options.precheck?.(',
    'failures.admit(address, now.getTime(), keyHash)',
    'gate.tryAcquire(keyHash)',
    "admit('api-v1', keyHash",
    'exhausted.recall(',
    'await callCore',
  ].map((needle) => [needle, auth.indexOf(needle)]);
  for (const [needle, at] of order) assert.ok(at > 0, `falta «${needle}»`);
  for (let i = 1; i < order.length; i += 1) {
    assert.ok(
      order[i][1] > order[i - 1][1],
      `«${order[i][0]}» debe ir después de «${order[i - 1][0]}»`,
    );
  }
});

test('un 401 olvida la llave y las rutas de datos piden el tope de concurrencia', () => {
  const auth = lf(source('src/lib/api-v1/auth.ts'));
  assert.match(auth, /plans\.forget\(keyHash\)/u);
  assert.match(auth, /trusted\.forget\(keyHash\)/u);
  const responder = lf(source('src/lib/api-v1/responder.ts'));
  assert.match(responder, /heavy: true/u);
  assert.match(responder, /caller\.release\(\)/u);
  assert.match(responder, /signal: request\.signal/u);
});

test('las rutas de datos validan sus parámetros en `validate`', () => {
  for (const route of ['lugares', 'prensa', 'empresas', 'aduana', 'series/[codigo]']) {
    const text = lf(source(`src/app/api/v1/${route}/route.ts`));
    assert.match(text, /^\s*(parseQuery|parseRequest|\(query\) =>)/mu, route);
  }
});

test('una serie que no existe es un 404 y no un parámetro inválido', () => {
  const text = lf(source('src/app/api/v1/series/[codigo]/route.ts'));
  assert.match(text, /new NotFound\(/u);
  assert.doesNotMatch(text, /BadParam\.invalid\(\s*'codigo'/u);
});

/* ----------------------------------------------------- llaves rechazadas (M1) */

test('la misma llave rechazada cuenta una sola vez por dirección', () => {
  const ledger = new FailureLedger(3, 600_000);
  const now = 1_000;
  for (let i = 0; i < 10; i += 1) {
    const admission = ledger.admit('1.2.3.4', now + i, 'llave-mala');
    assert.equal(admission.ok, true);
    admission.ticket.confirm();
  }
  assert.equal(ledger.count('1.2.3.4', now + 20), 1);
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

test('una llave buena de una dirección bloqueada no pasa por la cuenta de fallos', () => {
  // La regla vive en authorize (server-only): la llave recordada como buena no pide lugar.
  const auth = lf(source('src/lib/api-v1/auth.ts'));
  assert.match(
    auth,
    /if \(!trusted\.recall\(keyHash, now\.getTime\(\)\)\) \{\s+const admission = failures\.admit/u,
  );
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

test('el middleware contesta el 405 y hay un comodín que contesta el 404', () => {
  assert.match(lf(source('src/middleware.ts')), /methodNotAllowedResponse\(request\.method\)/u);
  assert.match(lf(source('src/app/api/v1/[...ruta]/route.ts')), /notFoundResponse\(/u);
});

/* ------------------------------------------------ tope de tiempo y cancelación */

/** Un pool de mentira que anota todo lo que se le pide. */
function fakePool({ onQuery, connectDelay = 0 } = {}) {
  const log = [];
  const releases = [];
  const client = {
    processID: 4242,
    async query(...args) {
      log.push(typeof args[0] === 'string' ? args[0] : 'config');
      if (typeof args[0] === 'string' && /^(BEGIN|COMMIT|ROLLBACK)/u.test(args[0]))
        return { rows: [] };
      return onQuery ? onQuery(...args) : { rows: [{ ok: 1 }] };
    },
    release(destroy) {
      releases.push(destroy);
    },
  };
  const pool = {
    async connect() {
      if (connectDelay) await new Promise((resolve) => setTimeout(resolve, connectDelay));
      return client;
    },
    async query(...args) {
      log.push(`pool:${args[0]}:${JSON.stringify(args[1])}`);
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

test('si el pedido se corta con la consulta en curso, se cancela y la conexión se destruye', async () => {
  const controller = new AbortController();
  let finish;
  const { pool, log, releases } = fakePool({
    onQuery: () =>
      new Promise((_resolve, reject) => {
        finish = () => reject(Object.assign(new Error('cancelado'), { code: '57014' }));
      }),
  });
  const running = scopedQuery(pool, scope({ signal: controller.signal }), ['SELECT lenta']);
  await new Promise((resolve) => setTimeout(resolve, 10));
  controller.abort();
  finish();
  await assert.rejects(running, ScopeAborted);
  assert.ok(log.includes('pool:SELECT pg_cancel_backend($1):[4242]'));
  assert.deepEqual(releases, [true]);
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

test('sin conexión libre a tiempo es ScopeBusy, y la que llega tarde se devuelve', async () => {
  const { pool, releases } = fakePool({ connectDelay: 60 });
  await assert.rejects(scopedQuery(pool, scope({ acquireMs: 10 }), ['SELECT 1']), ScopeBusy);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(releases, [undefined]);
});

test('el ámbito vale dentro del pedido y se cierra al terminar, también para lo que sobrevive', async () => {
  assert.equal(currentScope(), undefined);
  let leaked;
  let later;
  await runInScope({ timeoutMs: 5_000, acquireMs: 100 }, async () => {
    const inside = currentScope();
    assert.equal(inside?.timeoutMs, 5_000);
    // Un temporizador que nace dentro (como el reloj de `held`) hereda el contexto…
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

test('la fachada del pool solo usa el ámbito cuando hay uno', () => {
  const db = lf(source('src/lib/db.ts'));
  assert.match(db, /const scope = currentScope\(\)/u);
  assert.match(db, /scopedQuery\(target as unknown as ScopedPool, scope, args\)/u);
});

/* --------------------------------------------------------------- PROXY_SALTOS */

const headers = (map) => ({ get: (name) => map[name.toLowerCase()] ?? null });

test('PROXY_SALTOS vale 1 si falta, no es un número o es menor que 1', () => {
  assert.equal(proxyHops(undefined), 1);
  assert.equal(proxyHops(''), 1);
  assert.equal(proxyHops('abc'), 1);
  assert.equal(proxyHops('0'), 1);
  assert.equal(proxyHops('-3'), 1);
  assert.equal(proxyHops('2'), 2);
});

test('con un proxy se toma la última entrada de X-Forwarded-For, nunca la que escribe el cliente', () => {
  // El cliente escribió «9.9.9.9»; el proxy agregó a quien le habló.
  const spoofed = headers({ 'x-forwarded-for': '9.9.9.9, 203.0.113.7' });
  assert.equal(clientAddress(spoofed, 1), '203.0.113.7');
  // Con dos proxies (CDN + Coolify) es la penúltima.
  const behindCdn = headers({ 'x-forwarded-for': '9.9.9.9, 203.0.113.7, 198.51.100.1' });
  assert.equal(clientAddress(behindCdn, 2), '203.0.113.7');
});

test('si la cadena es más corta que los saltos declarados no se confía en ella', () => {
  assert.equal(clientAddress(headers({ 'x-forwarded-for': '9.9.9.9' }), 2), 'sin-ip');
  assert.equal(
    clientAddress(headers({ 'x-forwarded-for': '9.9.9.9', 'x-real-ip': '203.0.113.7' }), 2),
    '203.0.113.7',
  );
  assert.equal(clientAddress(headers({}), 1), 'sin-ip');
});

test('PROXY_SALTOS está declarado en el despliegue y ip-limit usa la regla pura', () => {
  assert.match(source('docker-compose.coolify.yml'), /PROXY_SALTOS: \$\{PROXY_SALTOS:-1\}/u);
  assert.match(
    lf(source('src/lib/ip-limit.ts')),
    /clientAddress\(request\.headers, proxyHops\(process\.env\.PROXY_SALTOS\)\)/u,
  );
});
