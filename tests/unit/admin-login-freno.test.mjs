/*
 * SEG-09: el freno del ingreso del operador (`POST /api/admin/session`), con la
 * RUTA REAL, el `admit` real de `ip-limit.ts` y `clientIp` real. Cinco intentos
 * por dirección cada 15 minutos; el sexto es 429 `TOO_MANY_ATTEMPTS` aunque la
 * clave sea la buena, porque el freno va ANTES de gastar el scrypt.
 *
 * Lo que cubre: el freno por dirección (otra dirección no se ve afectada), que
 * una cadena `X-Forwarded-For` con la primera entrada cambiante no lo salta, y
 * el efecto de `PROXY_SALTOS=0` (ninguna cabecera se lee, todos son `sin-ip` y
 * comparten UN solo contador: ver docs/operacion-cuentas-y-avisos.md).
 *
 * Nada sale a la red ni toca una base: no hay sesión que emitir porque ningún
 * intento acierta antes del freno (emitirla exige el contexto de Next).
 *
 * Correr con: node --test tests/unit/admin-login-freno.test.mjs
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

await import('./_resolver-ts.mjs');
const { deriveCredential } = await import('../../src/lib/admin/operators.ts');

const CLAVE_BUENA = 'clave-de-prueba-del-operador';
const credencial = deriveCredential(CLAVE_BUENA);
const VARIABLES = ['ADMIN_OPERATORS', 'PROXY_SALTOS'];
const entorno = Object.fromEntries(VARIABLES.map((nombre) => [nombre, process.env[nombre]]));
const consola = { info: console.info, warn: console.warn, error: console.error };

before(() => {
  process.env.ADMIN_OPERATORS = JSON.stringify([
    { subject: 'operador', name: 'Operador', roles: ['SUBSCRIPTION_ADMIN'], salt: credencial.salt, digest: credencial.digest },
  ]);
  delete process.env.PROXY_SALTOS;
  console.info = console.warn = console.error = () => {};
});
after(() => {
  for (const nombre of VARIABLES) {
    if (entorno[nombre] === undefined) delete process.env[nombre];
    else process.env[nombre] = entorno[nombre];
  }
  Object.assign(console, consola);
});

// La ruta se importa DESPUÉS de fijar el entorno (el roster se lee una vez por proceso).
const cargarRuta = async () => (await import('../../src/app/api/admin/session/route.ts')).POST;

const intentar = async (ruta, xff, password = 'clave-equivocada', subject = 'operador') =>
  ruta(
    new Request('http://localhost:3000/api/admin/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(xff === undefined ? {} : { 'x-forwarded-for': xff }) },
      body: JSON.stringify({ subject, password }),
    }),
  );

test('cinco fallos desde una dirección: el sexto es 429 TOO_MANY_ATTEMPTS con Retry-After, aunque la clave sea la buena', async () => {
  const POST = await cargarRuta();
  for (let i = 1; i <= 5; i += 1) {
    const respuesta = await intentar(POST, '203.0.113.10');
    assert.equal(respuesta.status, 401, `el intento ${i} se atiende y se rechaza`);
  }
  const bloqueado = await intentar(POST, '203.0.113.10', CLAVE_BUENA);
  assert.equal(bloqueado.status, 429, 'con la clave buena también: el freno va antes de verificar');
  const cuerpo = await bloqueado.json();
  assert.equal(cuerpo.error.code, 'TOO_MANY_ATTEMPTS');
  assert.equal(bloqueado.headers.get('cache-control'), 'no-store');
  const espera = Number(bloqueado.headers.get('retry-after'));
  assert.ok(Number.isInteger(espera) && espera >= 1 && espera <= 15 * 60, `Retry-After dentro de la ventana de 15 min: ${espera}`);
});

test('la clave del freno es la dirección: otra dirección sigue entrando mientras la primera está bloqueada', async () => {
  const POST = await cargarRuta();
  assert.equal((await intentar(POST, '203.0.113.10')).status, 429, 'la primera sigue bloqueada');
  assert.equal((await intentar(POST, '203.0.113.11')).status, 401, 'otra dirección: se atiende');
  const sinCuerpo = await POST(
    new Request('http://localhost:3000/api/admin/session', { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.12' }, body: 'no es json' }),
  );
  assert.equal(sinCuerpo.status, 400, 'un cuerpo roto también cuenta como intento, pero se atiende hasta el tope');
});

test('con un solo proxy, cambiar la primera entrada de X-Forwarded-For no regala intentos: cuenta la que agregó el proxy', async () => {
  const POST = await cargarRuta();
  for (let i = 1; i <= 5; i += 1) {
    assert.equal((await intentar(POST, `10.0.0.${i}, 198.51.100.20`)).status, 401);
  }
  const sexto = await intentar(POST, '10.0.0.99, 198.51.100.20');
  assert.equal(sexto.status, 429, 'la entrada escrita por quien pide no elige el contador');
  assert.equal((await sexto.json()).error.code, 'TOO_MANY_ATTEMPTS');
});

test('PROXY_SALTOS=0: ninguna cabecera se lee y todos comparten el contador «sin-ip» (cinco fallos bloquean al operador legítimo)', async () => {
  const POST = await cargarRuta();
  process.env.PROXY_SALTOS = '0';
  try {
    // Cinco fallos de «atacantes» con direcciones distintas...
    for (let i = 1; i <= 5; i += 1) {
      assert.equal((await intentar(POST, `192.0.2.${i}`)).status, 401);
    }
    // ... bloquean al operador, que llega con otra dirección y la clave buena.
    const operador = await intentar(POST, '192.0.2.200', CLAVE_BUENA);
    assert.equal(operador.status, 429, 'todos cuentan como sin-ip: el contador es uno solo');
    assert.equal((await operador.json()).error.code, 'TOO_MANY_ATTEMPTS');
  } finally {
    delete process.env.PROXY_SALTOS;
  }
});
