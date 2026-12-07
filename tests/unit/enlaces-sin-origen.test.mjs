/*
 * Sin origen seguro NINGUNA ruta que emite un enlace de correo llega al núcleo:
 * recuperar clave, invitar miembros, crear cuenta y emitir enlace desde el portal.
 *
 * Son las rutas REALES (el resolvedor de pruebas deja pasar `server-only` y el
 * alias `@/`; `next/headers` es un doble que lee las cookies de una tabla) y un
 * `fetch` falso hace de núcleo: lo que se comprueba es qué se le pidió. Cada
 * caso bloqueado va con un CONTROL con el mismo montaje y el origen fijado, que
 * SÍ llega al núcleo: sin él, «cero llamadas» podría ser un montaje que nunca
 * habría llamado.
 *
 * Es PRUEBA UNITARIA CON DOBLES: no toca red ni base, y no dice nada de lo que
 * hace el núcleo real.
 *
 * Correr con: node --test tests/unit/enlaces-sin-origen.test.mjs
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { beforeEach, test } from 'node:test';

await import('./_resolver-ts.mjs');
await import('./_resolver-next-headers.mjs');
const { fijarCookies } = await import('./_next-headers-falso.mjs');
const recuperar = await import('../../src/app/api/cuenta/recuperar/route.ts');
const miembros = await import('../../src/app/api/cuenta/miembros/route.ts');
const clientes = await import('../../src/app/api/admin/clientes/route.ts');
const enlace = await import('../../src/app/api/admin/clientes/[id]/enlace/route.ts');
const { issueSession } = await import('../../src/lib/admin/session.ts');
const { encodeCustomerCookie } = await import('../../src/lib/cuenta/puro.ts');

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const SECRETO_CLIENTE = 'secreto-de-cliente-de-prueba-0123456789';
const SECRETO_PORTAL = 'secreto-del-portal-de-prueba-0123456789';
const NUCLEO = 'http://nucleo.interno:3000';
const CUENTA = randomUUID();

const VARIABLES = [
  'CORE_API_URL',
  'ADMIN_JWT_PRIVATE_KEY',
  'CUENTA_SESSION_SECRET',
  'ADMIN_SESSION_SECRET',
  'RESEND_API_KEY',
  'SERVICIOS_CORREO_REMITENTE',
  'SITE_ORIGIN',
  'AVISOS_SITIO_URL',
  'NEXT_PUBLIC_SITE_URL',
  'ADMIN_HOST',
  'ADMIN_ENVIRONMENT_LABEL',
  'NODE_ENV',
];
const fetchOriginal = globalThis.fetch;
const avisoOriginal = console.warn;
const errorOriginal = console.error;
let llamadas;

beforeEach(() => {
  for (const nombre of VARIABLES) delete process.env[nombre];
  process.env.CORE_API_URL = NUCLEO;
  process.env.ADMIN_JWT_PRIVATE_KEY = PEM;
  process.env.CUENTA_SESSION_SECRET = SECRETO_CLIENTE;
  process.env.ADMIN_SESSION_SECRET = SECRETO_PORTAL;
  process.env.RESEND_API_KEY = 're_prueba';
  process.env.SERVICIOS_CORREO_REMITENTE = 'DatosBolivia <avisos@ejemplo.bo>';
  llamadas = [];
  fijarCookies({});
  console.warn = () => {};
  console.error = () => {};
  // El núcleo falso: la cuenta de la titular (plan Profesional, vigente) y un 409 para todo lo demás.
  globalThis.fetch = async (url, init = {}) => {
    const metodo = init.method ?? 'GET';
    llamadas.push({ url: String(url), metodo });
    const json = (cuerpo, status = 200) => ({ ok: status < 300, status, json: async () => cuerpo });
    if (metodo === 'GET' && String(url).endsWith(`/api/v1/site/subscriptions/accounts/${CUENTA}`)) {
      return json({
        data: {
          account: {
            subscriberAccountId: CUENTA,
            email: 'titular@ejemplo.bo',
            fullName: 'Titular de Prueba',
            organization: null,
            legalName: null,
            taxId: null,
            planCode: 'profesional',
            billingPeriod: 'MONTHLY',
            status: 'ACTIVE',
            effectiveStatus: 'ACTIVE',
            entitled: true,
            paidUntil: null,
            createdAt: '2026-01-01T00:00:00Z',
            sessionVersion: 1,
            lockedUntil: null,
          },
          usage: [],
          apiKeys: [],
        },
      });
    }
    return json({ error: { code: 'CONFLICT', message: 'x' } }, 409);
  };
});
test.after?.(() => {
  globalThis.fetch = fetchOriginal;
  console.warn = avisoOriginal;
  console.error = errorOriginal;
});

/** Los entornos que NO pueden emitir enlaces sin `SITE_ORIGIN`: todos menos «producción declarada». */
const SIN_DECLARAR = [
  ['test', { NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: 'test' }],
  ['etiqueta vacía (desconocido)', { NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: '' }],
  ['etiqueta de espacios', { NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: '   ' }],
  ['sin etiqueta', { NODE_ENV: 'production' }],
  ['desarrollo local', { NODE_ENV: 'development' }],
  ['etiqueta de producción pero NODE_ENV de desarrollo', { NODE_ENV: 'development', ADMIN_ENVIRONMENT_LABEL: 'produccion' }],
];
const aplicar = (entorno) => {
  for (const [nombre, valor] of Object.entries(entorno)) process.env[nombre] = valor;
};
const POSTs = () => llamadas.filter((l) => l.metodo !== 'GET');
let ip = 0;
const otraIp = () => `198.51.100.${(ip = (ip % 250) + 1)}`;

/* ------------------------------- Recuperar ------------------------------- */

const pedirRecuperar = (correo) =>
  recuperar.POST(
    new Request('http://localhost:3000/api/cuenta/recuperar', {
      method: 'POST',
      headers: {
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
        'x-forwarded-for': otraIp(),
      },
      body: JSON.stringify({ email: correo }),
    }),
  );

for (const [nombre, entorno] of SIN_DECLARAR) {
  test(`recuperar sin SITE_ORIGIN (${nombre}): 202 mudo y NINGUNA llamada al núcleo`, async () => {
    aplicar(entorno);
    const res = await pedirRecuperar(`persona-${randomUUID()}@ejemplo.bo`);
    assert.equal(res.status, 202);
    assert.equal(llamadas.length, 0, JSON.stringify(llamadas));
  });
}

test('recuperar, CONTROL: con SITE_ORIGIN o con producción declarada SÍ pide el enlace al núcleo', async () => {
  aplicar({ NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: 'test', SITE_ORIGIN: 'https://test.datosbolivia.com' });
  assert.equal((await pedirRecuperar(`a-${randomUUID()}@ejemplo.bo`)).status, 202);
  assert.deepEqual(POSTs().map((l) => l.url), [`${NUCLEO}/api/v1/site/subscriptions/password-resets`]);

  llamadas.length = 0;
  delete process.env.SITE_ORIGIN;
  aplicar({ ADMIN_ENVIRONMENT_LABEL: 'produccion' });
  assert.equal((await pedirRecuperar(`b-${randomUUID()}@ejemplo.bo`)).status, 202);
  assert.equal(POSTs().length, 1, 'producción declarada explícitamente sí emite');
});

test('recuperar: dos correos largos que comparten los 64 primeros caracteres NO comparten contador (el freno es por correo entero)', async () => {
  aplicar({ NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: 'test', SITE_ORIGIN: 'https://test.datosbolivia.com' });
  // Dos correos de más de 64 caracteres que difieren SOLO después del carácter 64.
  const prefijo = randomUUID().replaceAll('-', '').padEnd(64, 'p');
  const uno = `${prefijo}1@ejemplo.bo`;
  const dos = `${prefijo}2@ejemplo.bo`;
  assert.ok(uno.length > 64 && uno.slice(0, 64) === dos.slice(0, 64));
  // El primero agota SU cupo (3 por hora): los tres llegan al núcleo y el cuarto se calla.
  for (let i = 0; i < 3; i += 1) assert.equal((await pedirRecuperar(uno)).status, 202);
  assert.equal(POSTs().length, 3, 'tres enlaces pedidos al núcleo para el primer correo');
  assert.equal((await pedirRecuperar(uno)).status, 202);
  assert.equal(POSTs().length, 3, 'el cuarto pedido del mismo correo se calla (sin llamada al núcleo)');
  // El segundo correo, aunque comparta los 64 primeros caracteres, conserva su cupo entero.
  for (let i = 0; i < 3; i += 1) assert.equal((await pedirRecuperar(dos)).status, 202);
  assert.equal(POSTs().length, 6, 'el segundo correo no hereda el contador del primero');
});

/* -------------------------------- Miembros -------------------------------- */

const pedirInvitar = () => {
  const ahora = Math.floor(Date.now() / 1000);
  const galleta = encodeCustomerCookie(
    { accountId: CUENTA, email: 'titular@ejemplo.bo', planCode: 'profesional', entitled: true, sv: 1, iat: ahora, exp: ahora + 3600 },
    SECRETO_CLIENTE,
  );
  return miembros.POST(
    new Request('http://localhost:3000/api/cuenta/miembros', {
      method: 'POST',
      headers: {
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
        'content-type': 'application/json',
        cookie: `obs_cuenta=${galleta}`,
        'x-forwarded-for': otraIp(),
      },
      body: JSON.stringify({ email: `miembro-${randomUUID()}@ejemplo.bo`, fullName: 'Miembro Nuevo' }),
    }),
  );
};

for (const [nombre, entorno] of SIN_DECLARAR) {
  test(`miembros sin SITE_ORIGIN (${nombre}): 503 ORIGIN_NOT_CONFIGURED y el núcleo no recibe NINGUNA escritura`, async () => {
    aplicar(entorno);
    const res = await pedirInvitar();
    assert.equal(res.status, 503);
    assert.equal((await res.json()).error.code, 'ORIGIN_NOT_CONFIGURED');
    assert.deepEqual(POSTs(), []);
  });
}

test('miembros, CONTROL: con SITE_ORIGIN la invitación SÍ llega al núcleo', async () => {
  aplicar({ NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: 'test', SITE_ORIGIN: 'https://test.datosbolivia.com' });
  const res = await pedirInvitar();
  assert.equal((await res.json()).error?.code, 'MEMBER_CONFLICT', 'el núcleo falso contestó 409 a la invitación');
  assert.equal(POSTs().length, 1);
  assert.match(POSTs()[0].url, /\/accounts\/[^/]+\/members$/u);
});

/* ------------------------- Portal: crear cuenta y enlace ------------------------- */

const entrarComoOperador = () => {
  const { value, session } = issueSession({ subject: 'op', name: 'Operador', roles: ['SUBSCRIPTION_ADMIN'] });
  fijarCookies({ obs_admin_session: value });
  return session.csrf;
};
const pedirAdmin = (ruta, csrf, cuerpo) =>
  new Request(`http://localhost:3000${ruta}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-obs-csrf': csrf },
    body: JSON.stringify(cuerpo),
  });
const NUEVA_CUENTA = { email: 'cliente@ejemplo.bo', fullName: 'Cliente Nuevo', planCode: 'analista', billingPeriod: 'MONTHLY' };

for (const [nombre, entorno] of SIN_DECLARAR) {
  test(`portal, crear cuenta y emitir enlace sin SITE_ORIGIN (${nombre}): 503 y NINGUNA llamada al núcleo`, async () => {
    aplicar(entorno);
    const csrf = entrarComoOperador();
    const crear = await clientes.POST(pedirAdmin('/api/admin/clientes', csrf, NUEVA_CUENTA));
    assert.equal(crear.status, 503);
    assert.equal((await crear.json()).error.code, 'ORIGIN_NOT_CONFIGURED');
    const emitir = await enlace.POST(pedirAdmin('/api/admin/clientes/x/enlace', csrf, { purpose: 'RESET' }), {
      params: Promise.resolve({ id: CUENTA }),
    });
    assert.equal(emitir.status, 503);
    assert.equal((await emitir.json()).error.code, 'ORIGIN_NOT_CONFIGURED');
    assert.deepEqual(llamadas, []);
  });
}

test('portal, CONTROL: con SITE_ORIGIN, crear cuenta y emitir enlace SÍ llegan al núcleo', async () => {
  aplicar({ NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: 'test', SITE_ORIGIN: 'https://test.datosbolivia.com' });
  const csrf = entrarComoOperador();
  await clientes.POST(pedirAdmin('/api/admin/clientes', csrf, NUEVA_CUENTA));
  await enlace.POST(pedirAdmin('/api/admin/clientes/x/enlace', csrf, { purpose: 'RESET' }), {
    params: Promise.resolve({ id: CUENTA }),
  });
  assert.deepEqual(
    POSTs().map((l) => l.url.replace(NUCLEO, '')),
    ['/api/v1/admin/subscriptions/accounts', `/api/v1/admin/subscriptions/accounts/${CUENTA}/tokens`],
  );
});

/* ------------------- Excepción deliberada: el origen «request» ------------------- */

/*
 * Un operador AUTENTICADO que llega por un host que no es el del portal (p. ej.
 * la IP cruda por el 3050) y sin ninguna variable de origen SÍ obtiene un enlace
 * con ese host (`source: 'request'`): es la excepción documentada en
 * docs/operacion-cuentas-y-avisos.md (secciones 1 y 2). Lo que nunca puede
 * ocurrir es que ese host sea el del portal (rebotaría al login de operadores).
 */
const emitirDesdeHost = async (cabeceras) => {
  globalThis.fetch = async (url, init = {}) => {
    llamadas.push({ url: String(url), metodo: init.method ?? 'GET' });
    return {
      ok: true,
      status: 201,
      json: async () => ({ data: { token: 'tok_de_prueba', expiresAt: '2026-12-31T00:00:00Z' } }),
    };
  };
  delete process.env.RESEND_API_KEY; // sin correo: solo interesa el enlace de la respuesta
  const csrf = entrarComoOperador();
  const peticion = new Request('http://localhost:3000/api/admin/clientes/x/enlace', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-obs-csrf': csrf, ...cabeceras },
    body: JSON.stringify({ purpose: 'RESET' }),
  });
  return enlace.POST(peticion, { params: Promise.resolve({ id: CUENTA }) });
};

test('portal, origen «request»: un operador autenticado por un host que NO es el del portal obtiene el enlace con ese host', async () => {
  aplicar({ NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: 'test', ADMIN_HOST: 'portal.ejemplo.com' });
  const res = await emitirDesdeHost({ host: '203.0.113.9:3050', 'x-forwarded-proto': 'http' });
  assert.equal(res.status, 201);
  const cuerpo = await res.json();
  assert.equal(cuerpo.link, 'http://203.0.113.9:3050/cuenta/activar?token=tok_de_prueba&uso=reset');
  assert.equal(POSTs().length, 1, 'el token SÍ se pidió al núcleo');
});

test('portal, origen «request», CONTROL: por el host del portal (o sin host) NO se emite, aunque el operador esté autenticado', async () => {
  aplicar({ NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: 'test', ADMIN_HOST: 'portal.ejemplo.com' });
  const res = await emitirDesdeHost({ host: 'portal.ejemplo.com' });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error.code, 'ORIGIN_NOT_CONFIGURED');
  assert.deepEqual(llamadas, []);

  const sinHost = await emitirDesdeHost({ host: '' });
  assert.equal(sinHost.status, 503, 'sin host tampoco');
  assert.deepEqual(llamadas, []);
});

test('portal, origen «request», CONTROL: con SITE_ORIGIN el host de la petición NO manda', async () => {
  aplicar({
    NODE_ENV: 'production',
    ADMIN_ENVIRONMENT_LABEL: 'test',
    ADMIN_HOST: 'portal.ejemplo.com',
    SITE_ORIGIN: 'https://test.datosbolivia.com',
  });
  const res = await emitirDesdeHost({ host: '203.0.113.9:3050', 'x-forwarded-proto': 'http' });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).link, 'https://test.datosbolivia.com/cuenta/activar?token=tok_de_prueba&uso=reset');
});
