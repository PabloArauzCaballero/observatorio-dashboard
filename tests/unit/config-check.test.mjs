/*
 * La revisión de la configuración: lo que está a medias o mal escrito se dice
 * en una frase, y nunca con el valor de la variable.
 *
 * Correr con: node --test tests/unit/config-check.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

// config-check importa a otros módulos sin extensión, como Next.
await import('./_resolver-ts.mjs');
const { checkEnvironment, logConfigFindings } = await import('../../src/lib/admin/config-check.ts');

const SECRETO = 'x'.repeat(40);
const operador = {
  subject: 'pablo',
  name: 'Pablo',
  roles: ['SUBSCRIPTION_ADMIN'],
  salt: 'aa',
  digest: 'bb',
};

const completa = {
  SITE_ORIGIN: 'https://test.datosbolivia.com',
  CORE_API_URL: 'http://api:3000',
  ADMIN_JWT_PRIVATE_KEY: 'PEM-DE-PRUEBA',
  CUENTA_SESSION_SECRET: SECRETO,
  RESEND_API_KEY: 're_prueba',
  SERVICIOS_CORREO_REMITENTE: 'DatosBolivia <avisos@ejemplo.bo>',
  AVISOS_SECRET: 'y'.repeat(32),
};

const ids = (env) => checkEnvironment(env).map((f) => f.id);

test('una configuración completa no tiene hallazgos', () => {
  assert.deepEqual(checkEnvironment(completa), []);
});

test('un entorno vacío no se queja: lo que no se configuró no se exige', () => {
  assert.deepEqual(checkEnvironment({}), []);
});

test('ADMIN_OPERATORS mal escrita es un error con el nombre de la variable', () => {
  const env = { ADMIN_OPERATORS: "[{'subject':'pablo'}]", ADMIN_SESSION_SECRET: SECRETO };
  const [hallazgo] = checkEnvironment(env);
  assert.equal(hallazgo.id, 'operators-unusable');
  assert.equal(hallazgo.level, 'error');
  assert.match(hallazgo.message, /ADMIN_OPERATORS/);
  assert.match(hallazgo.message, /SIN operadores/);
});

test('ADMIN_OPERATORS válida sin SUBSCRIPTION_ADMIN avisa del 403; con él, nada', () => {
  const sinRol = JSON.stringify([{ ...operador, roles: ['ADMIN_READER'] }]);
  assert.deepEqual(ids({ ADMIN_OPERATORS: sinRol, ADMIN_SESSION_SECRET: SECRETO }), [
    'operators-no-subscription-admin',
  ]);
  assert.deepEqual(
    ids({ ADMIN_OPERATORS: JSON.stringify([operador]), ADMIN_SESSION_SECRET: SECRETO }),
    [],
  );
});

test('ADMIN_OPERATORS sin ADMIN_SESSION_SECRET suficiente: nadie abre sesión', () => {
  assert.deepEqual(ids({ ADMIN_OPERATORS: JSON.stringify([operador]) }), ['admin-session-secret']);
  assert.deepEqual(
    ids({ ADMIN_OPERATORS: JSON.stringify([operador]), ADMIN_SESSION_SECRET: 'corto' }),
    ['admin-session-secret'],
  );
});

test('CORE_API_URL y ADMIN_JWT_PRIVATE_KEY van juntas', () => {
  assert.deepEqual(ids({ CORE_API_URL: 'http://api:3000' }), ['core-pair']);
  assert.deepEqual(ids({ ADMIN_JWT_PRIVATE_KEY: 'k' }), ['core-pair']);
});

test('RESEND_API_KEY y el remitente van juntos', () => {
  assert.deepEqual(ids({ RESEND_API_KEY: 'k' }), ['mail-pair']);
  assert.deepEqual(ids({ SERVICIOS_CORREO_REMITENTE: 'a@b.co' }), ['mail-pair']);
});

test('sin secreto de cookie de cliente con el núcleo configurado: aviso; el alias SUBSCRIBER_ lo cubre', () => {
  const { CUENTA_SESSION_SECRET, ...sinSecreto } = completa;
  assert.ok(ids(sinSecreto).includes('customer-secret'));
  assert.deepEqual(ids({ ...sinSecreto, SUBSCRIBER_SESSION_SECRET: SECRETO }), [
    'customer-secret-alias',
  ]);
  // El secreto del portal también sirve (se deriva con otra etiqueta).
  assert.ok(!ids({ ...sinSecreto, ADMIN_SESSION_SECRET: SECRETO }).includes('customer-secret'));
});

test('hay núcleo y correo pero falta AVISOS_SECRET: los avisos no salen y se dice', () => {
  const { AVISOS_SECRET, ...sinAvisos } = completa;
  assert.deepEqual(ids(sinAvisos), ['avisos-no-secret']);
});

test('AVISOS_SECRET sin correo o sin núcleo: error', () => {
  assert.deepEqual(ids({ AVISOS_SECRET: 'y'.repeat(32), SITE_ORIGIN: 'https://t.co' }).sort(), [
    'avisos-no-core',
    'avisos-no-mail',
  ]);
  assert.ok(ids({ ...completa, AVISOS_SECRET: 'corta' }).includes('avisos-secret-short'));
});

test('sin SITE_ORIGIN, con núcleo o correo, los enlaces van a producción y es un error', () => {
  const { SITE_ORIGIN, ...sinOrigen } = completa;
  const hallazgo = checkEnvironment(sinOrigen).find((f) => f.id === 'origin-default');
  assert.equal(hallazgo.level, 'error');
  assert.match(hallazgo.message, /https:\/\/datosbolivia\.com/);
  assert.match(hallazgo.message, /PRODUCCIÓN/);
});

test('SITE_ORIGIN inválida se reporta y, si el respaldo sirve, el origen sale de él', () => {
  const env = {
    ...completa,
    SITE_ORIGIN: 'javascript:alert(1)',
    AVISOS_SITIO_URL: 'https://test.datosbolivia.com',
  };
  assert.deepEqual(ids(env), ['origin-ignored-SITE_ORIGIN', 'origin-legacy']);
});

test('ADMIN_HOST sin ADMIN_PUBLIC_ORIGIN avisa', () => {
  assert.deepEqual(ids({ ADMIN_HOST: 'portal.ejemplo.com' }), ['admin-public-origin']);
  assert.deepEqual(
    ids({ ADMIN_HOST: 'portal.ejemplo.com', ADMIN_PUBLIC_ORIGIN: 'https://portal.ejemplo.com' }),
    [],
  );
});

test('ningún mensaje contiene el valor de una variable', () => {
  const env = {
    ...completa,
    SITE_ORIGIN: undefined,
    ADMIN_OPERATORS: '{"salt":"SAL-SECRETA","digest":"DIGEST-SECRETO"',
    ADMIN_SESSION_SECRET: SECRETO,
    AVISOS_SECRET: 'corta-PORTADOR',
  };
  const texto = checkEnvironment(env)
    .map((f) => f.message)
    .join('\n');
  for (const valor of [
    'SAL-SECRETA',
    'DIGEST-SECRETO',
    'PEM-DE-PRUEBA',
    're_prueba',
    'corta-PORTADOR',
    SECRETO,
  ]) {
    assert.ok(!texto.includes(valor), valor);
  }
});

test('logConfigFindings manda cada nivel a su canal con el prefijo [config]', () => {
  const salida = { error: [], warn: [], info: [] };
  const log = Object.fromEntries(
    Object.keys(salida).map((k) => [k, (linea) => salida[k].push(linea)]),
  );
  logConfigFindings(
    [
      { id: 'a', level: 'error', message: 'mal' },
      { id: 'b', level: 'warn', message: 'ojo' },
      { id: 'c', level: 'info', message: 'nota' },
    ],
    log,
  );
  assert.deepEqual(salida.error, ['[config] a: mal']);
  assert.deepEqual(salida.warn, ['[config] b: ojo']);
  assert.deepEqual(salida.info, ['[config] c: nota']);
});
