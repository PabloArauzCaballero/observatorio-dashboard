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
const { DEFAULT_QR_URL, checkEnvironment, logConfigFindings } = await import('../../src/lib/admin/config-check.ts');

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
  SERVICIOS_CORREO_OPERADOR: 'pedidos@ejemplo.bo',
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

test('sin SITE_ORIGIN fuera de producción, con núcleo o correo: error, y no se emiten enlaces', () => {
  const { SITE_ORIGIN, ...sinOrigen } = completa;
  // Sin NODE_ENV (desarrollo local): no es producción.
  const hallazgo = checkEnvironment(sinOrigen).find((f) => f.id === 'origin-default');
  assert.equal(hallazgo.level, 'error');
  assert.match(hallazgo.message, /https:\/\/datosbolivia\.com/);
  assert.match(hallazgo.message, /no se emiten enlaces/);
  // Un contenedor de test corre con NODE_ENV=production pero lleva su etiqueta.
  const test_ = checkEnvironment({ ...sinOrigen, NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: 'test' });
  assert.equal(test_.find((f) => f.id === 'origin-default').level, 'error');
});

test('sin SITE_ORIGIN y sin etiqueta de producción EXPLÍCITA: error, con lo que hay que fijar (vacía = desconocida)', () => {
  const { SITE_ORIGIN, ...sinOrigen } = completa;
  for (const label of [undefined, '', '  ', 'test', 'dev']) {
    const hallazgo = checkEnvironment({
      ...sinOrigen,
      NODE_ENV: 'production',
      ADMIN_ENVIRONMENT_LABEL: label,
    }).find((f) => f.id === 'origin-default');
    assert.equal(hallazgo.level, 'error', `etiqueta ${JSON.stringify(label)}`);
    assert.match(hallazgo.message, /SITE_ORIGIN=https:\/\/<dirección pública de este entorno>/);
    assert.match(hallazgo.message, /ADMIN_ENVIRONMENT_LABEL=produccion/);
  }
});

test('sin SITE_ORIGIN pero con etiqueta de producción explícita: aviso (el predeterminado ES producción), no error', () => {
  const { SITE_ORIGIN, ...sinOrigen } = completa;
  for (const label of ['produccion', 'producción', 'Production', 'prd']) {
    const hallazgo = checkEnvironment({
      ...sinOrigen,
      NODE_ENV: 'production',
      ADMIN_ENVIRONMENT_LABEL: label,
    }).find((f) => f.id === 'origin-default');
    assert.equal(hallazgo.level, 'warn', `etiqueta ${JSON.stringify(label)}`);
    assert.match(hallazgo.message, /declara producción/);
  }
});

test('SERVICIOS_CORREO_OPERADOR ausente con núcleo: aviso que nombra /admin/pedidos y que la cola sigue', () => {
  const { SERVICIOS_CORREO_OPERADOR, ...sin } = completa;
  const hallazgo = checkEnvironment(sin).find((f) => f.id === 'operator-mailbox-missing');
  assert.equal(hallazgo.level, 'warn');
  assert.match(hallazgo.message, /SERVICIOS_CORREO_OPERADOR/);
  assert.match(hallazgo.message, /\/admin\/pedidos/);
  // Sin núcleo (aplicación que no cobra) no se exige.
  assert.ok(!ids({ SITE_ORIGIN: completa.SITE_ORIGIN }).includes('operator-mailbox-missing'));
});

test('solo Yape: SERVICIOS_WHATSAPP, SERVICIOS_CORREO, SERVICIOS_PAGO_* y SERVICIOS_QR_URL son opcionales y no se señalan', () => {
  assert.deepEqual(checkEnvironment(completa), []);
  const todo = checkEnvironment({ ...completa, SERVICIOS_WHATSAPP: undefined, SERVICIOS_QR_URL: '' });
  assert.deepEqual(todo, []);
});

test('el QR por omisión: sin archivo solo informa; con archivo, o con SERVICIOS_QR_URL propia, calla', () => {
  const pedidos = [];
  const busca = (existe) => (ruta) => {
    pedidos.push(ruta);
    return existe;
  };
  const sinArchivo = checkEnvironment(completa, { publicFileExists: busca(false) });
  const hallazgo = sinArchivo.find((f) => f.id === 'qr-file-missing');
  assert.equal(hallazgo.level, 'info');
  assert.match(hallazgo.message, /Pago en configuración/);
  assert.deepEqual(pedidos, ['cobro/yape-qr-tarjeta.png']);
  assert.deepEqual(checkEnvironment(completa, { publicFileExists: busca(true) }), []);
  // El valor por omisión escrito a mano cuenta igual que no escribirlo (el compose lo pasa así).
  assert.ok(
    checkEnvironment({ ...completa, SERVICIOS_QR_URL: DEFAULT_QR_URL }, { publicFileExists: busca(false) }).some(
      (f) => f.id === 'qr-file-missing',
    ),
  );
  // Con otra dirección el archivo local no importa y ni se mira.
  pedidos.length = 0;
  assert.deepEqual(
    checkEnvironment(
      { ...completa, SERVICIOS_QR_URL: 'https://cdn.ejemplo.bo/qr.png' },
      { publicFileExists: busca(false) },
    ),
    [],
  );
  assert.deepEqual(pedidos, []);
  // Sin sonda (arranque) no se comprueba nada.
  assert.deepEqual(checkEnvironment(completa), []);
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

test('SITE_ORIGIN con el host del portal (ADMIN_HOST o ADMIN_PUBLIC_ORIGIN): error, los enlaces de cliente saldrían al portal', () => {
  const casos = [
    ['mismo host que ADMIN_HOST', { SITE_ORIGIN: 'https://portal.ejemplo.com', ADMIN_HOST: 'portal.ejemplo.com' }],
    ['ADMIN_HOST sin puerto (el portal vale para cualquiera) y mayúsculas', { SITE_ORIGIN: 'https://Portal.Ejemplo.com:8443', ADMIN_HOST: 'portal.ejemplo.com' }],
    ['ADMIN_HOST con el mismo puerto y mayúsculas', { SITE_ORIGIN: 'https://Portal.Ejemplo.com:8443', ADMIN_HOST: 'portal.ejemplo.com:8443' }],
    ['puerto de omisión del esquema (443) en ADMIN_PUBLIC_ORIGIN', { SITE_ORIGIN: 'https://portal.ejemplo.com', ADMIN_PUBLIC_ORIGIN: 'https://portal.ejemplo.com:443' }],
    ['IP con el mismo puerto en sitio y portal', { SITE_ORIGIN: 'http://203.0.113.9:3050', ADMIN_HOST: '203.0.113.9:3050' }],
    ['mismo host que ADMIN_PUBLIC_ORIGIN', { SITE_ORIGIN: 'https://portal.ejemplo.com', ADMIN_PUBLIC_ORIGIN: 'https://portal.ejemplo.com' }],
    ['el respaldo NEXT_PUBLIC_SITE_URL', { SITE_ORIGIN: undefined, NEXT_PUBLIC_SITE_URL: 'https://portal.ejemplo.com', ADMIN_HOST: 'portal.ejemplo.com' }],
  ];
  for (const [nombre, extra] of casos) {
    const hallazgo = checkEnvironment({ ...completa, ...extra }).find((f) => f.id === 'origin-is-portal');
    assert.ok(hallazgo, nombre);
    assert.equal(hallazgo.level, 'error', nombre);
    assert.match(hallazgo.message, /login de operadores/, nombre);
    assert.doesNotMatch(hallazgo.message, /portal\.ejemplo\.com/, `${nombre}: el mensaje no repite el valor`);
  }
  // Controles: un sitio distinto del portal, o un portal sin SITE_ORIGIN igual a él, no disparan nada.
  const distinto = { ...completa, ADMIN_HOST: 'portal.ejemplo.com', ADMIN_PUBLIC_ORIGIN: 'https://portal.ejemplo.com' };
  assert.ok(!ids(distinto).includes('origin-is-portal'));
  assert.ok(!ids({ ...completa, SITE_ORIGIN: 'https://portal-ejemplo.com', ADMIN_HOST: 'portal.ejemplo.com' }).includes('origin-is-portal'));
  assert.ok(!ids({ ADMIN_HOST: 'portal.ejemplo.com', ADMIN_PUBLIC_ORIGIN: 'https://portal.ejemplo.com' }).includes('origin-is-portal'));
});

test('origin-is-portal compara host Y puerto: la misma IP con puertos distintos son dos servicios y no es error', () => {
  const sinError = [
    ['sitio :3050 y portal :3051 en la misma IP', { SITE_ORIGIN: 'http://203.0.113.9:3050', ADMIN_HOST: '203.0.113.9:3051', ADMIN_PUBLIC_ORIGIN: 'http://203.0.113.9:3051' }],
    ['solo ADMIN_PUBLIC_ORIGIN con otro puerto', { SITE_ORIGIN: 'http://203.0.113.9:3050', ADMIN_PUBLIC_ORIGIN: 'http://203.0.113.9:3051' }],
    ['sitio https (443) y portal https en :8443', { SITE_ORIGIN: 'https://portal.ejemplo.com', ADMIN_HOST: 'portal.ejemplo.com:8443' }],
    ['sitio http (80) y portal http en :3051', { SITE_ORIGIN: 'http://203.0.113.9', ADMIN_PUBLIC_ORIGIN: 'http://203.0.113.9:3051' }],
  ];
  for (const [nombre, extra] of sinError) {
    assert.ok(!ids({ ...completa, ...extra }).includes('origin-is-portal'), nombre);
  }
  // Y sigue siendo error cuando de verdad coinciden: ADMIN_PUBLIC_ORIGIN igual al sitio, sin ADMIN_HOST.
  const igual = ids({ ...completa, SITE_ORIGIN: 'http://203.0.113.9:3050', ADMIN_PUBLIC_ORIGIN: 'http://203.0.113.9:3050' });
  assert.ok(igual.includes('origin-is-portal'));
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

test('el QR por omisión de la revisión es el mismo que el del cobro (cobro-puro.ts): un solo archivo en public/', async () => {
  const { PAGO_DEFAULTS } = await import('../../src/lib/cobro-puro.ts');
  assert.equal(DEFAULT_QR_URL, PAGO_DEFAULTS.qrUrl);
});
