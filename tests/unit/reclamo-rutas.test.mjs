/*
 * «Ya pagué»: las RUTAS reales, ejecutadas (no leídas como texto).
 *
 * Son los manejadores de `src/app/api/servicios/reclamo` y
 * `src/app/api/admin/reclamos/[id]/*`. El resolvedor de pruebas deja pasar
 * `server-only` y el alias `@/`; `next/headers` es un doble que lee las cookies de
 * una tabla; un `fetch` falso hace de núcleo y de Resend (y registra qué se le
 * pidió); y `globalThis.observatoryPool` es una base falsa que cuenta sus
 * lecturas. Lo que se comprueba es lo que ESTE lado pide y contesta.
 *
 * Es PRUEBA UNITARIA CON DOBLES: no toca red ni base, y no dice nada de lo que hace
 * el núcleo real (eso lo prueban su CI y su migración 0111).
 *
 * Correr con: node --test tests/unit/reclamo-rutas.test.mjs
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createRequire } from 'node:module';
import { beforeEach, test } from 'node:test';

await import('./_resolver-ts.mjs');
await import('./_resolver-next-headers.mjs');
const { fijarCookies } = await import('./_next-headers-falso.mjs');
// `after` solo existe dentro de una petición de Next: se le da un almacén de trabajo falso que guarda las tareas.
globalThis.AsyncLocalStorage ??= AsyncLocalStorage; // lo que Next fija al arrancar y su almacén de trabajo exige
const { workAsyncStorage } = createRequire(import.meta.url)('next/dist/server/app-render/work-async-storage.external');
const rutaPublica = await import('../../src/app/api/servicios/reclamo/route.ts');
const rutaVerificar = await import('../../src/app/api/admin/reclamos/[id]/verificar/route.ts');
const rutaRechazar = await import('../../src/app/api/admin/reclamos/[id]/rechazar/route.ts');
const { issueSession } = await import('../../src/lib/admin/session.ts');
const { encodeCustomerCookie } = await import('../../src/lib/cuenta/puro.ts');
const { orderCode } = await import('../../src/lib/cobro-puro.ts');

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const SECRETO_CLIENTE = 'secreto-de-cliente-de-prueba-0123456789';
const SECRETO_PORTAL = 'secreto-del-portal-de-prueba-0123456789';
const NUCLEO = 'http://nucleo.interno:3000';
/** Cada prueba usa una cuenta nueva: los topes de avisos (5 al día por cuenta) viven en la memoria del proceso. */
let CUENTA = randomUUID();
const PEDIDO = randomUUID();
const PEDIDO_A_MEDIDA = randomUUID();
let CODIGO_CUENTA = orderCode(CUENTA);
const CODIGO_PEDIDO = orderCode(PEDIDO);
const CODIGO_A_MEDIDA = orderCode(PEDIDO_A_MEDIDA);
const RECLAMO = '9b1c2d3e-4f50-4a61-8b72-93a4b5c6d7e8';
const CLAVE_DEL_INDICE = Symbol.for('observatorio.reclamos.indice');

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
  'PROXY_SALTOS',
  'SERVICIOS_CORREO_OPERADOR',
];
const fetchOriginal = globalThis.fetch;
const errorOriginal = console.error;
const avisoOriginal = console.warn;

/** Lo que el núcleo falso contesta; cada prueba lo cambia. */
let nucleo;
/** Lo que se le pidió al núcleo y a Resend. */
let llamadas;
let correos;
/** Las lecturas de la base falsa. */
let lecturas;
let filasDePedidos;
let filaDeCuenta;
/** Lo que la ruta dejó para después de responder (`after`): el correo al operador. */
let posteriores;

const json = (cuerpo, status = 200) => ({ ok: status < 300, status, json: async () => cuerpo });
const sobre = (data) => ({ data, meta: { environmentId: 'test', observedAt: null, generatedAt: '2026-12-06T00:00:00Z', evidenceState: 'known', requestId: 'r' } });
const cuentaDelNucleo = () => ({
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
  paidUntil: '2026-12-20',
  createdAt: '2026-01-01T00:00:00Z',
  sessionVersion: 1,
  lockedUntil: null,
});
const reclamoPublico = (extra = {}) => ({
  claimId: RECLAMO,
  orderCode: CODIGO_CUENTA,
  status: 'OPEN',
  planCode: 'profesional',
  billingPeriod: 'MONTHLY',
  listPriceBob: 500,
  operationNumberTail: '9012',
  paidAt: null,
  claimedAt: '2026-12-06T15:00:00.000Z',
  resolvedAt: null,
  rejectionReason: null,
  ...extra,
});

beforeEach(() => {
  for (const nombre of VARIABLES) delete process.env[nombre];
  process.env.CORE_API_URL = NUCLEO;
  process.env.ADMIN_JWT_PRIVATE_KEY = PEM;
  process.env.CUENTA_SESSION_SECRET = SECRETO_CLIENTE;
  process.env.ADMIN_SESSION_SECRET = SECRETO_PORTAL;
  process.env.RESEND_API_KEY = 're_prueba';
  process.env.SERVICIOS_CORREO_REMITENTE = 'DatosBolivia <avisos@ejemplo.bo>';
  process.env.SITE_ORIGIN = 'https://test.datosbolivia.com';
  CUENTA = randomUUID();
  CODIGO_CUENTA = orderCode(CUENTA);
  llamadas = [];
  correos = [];
  lecturas = [];
  posteriores = [];
  fijarCookies({});
  console.error = () => {};
  console.warn = () => {};
  delete globalThis[CLAVE_DEL_INDICE];
  filasDePedidos = [
    { id: PEDIDO, plan_code: 'profesional', created_at: new Date('2026-12-05T10:00:00Z') },
    { id: PEDIDO_A_MEDIDA, plan_code: 'a-medida', created_at: new Date('2026-12-05T11:00:00Z') },
  ];
  filaDeCuenta = null;
  nucleo = {
    reclamos: () => json(sobre({ claim: null })),
    nuevoReclamo: (cuerpo) => json(sobre({ claim: reclamoPublico({ orderCode: cuerpo?.orderCode ?? CODIGO_CUENTA }) }), 201),
    verificar: () => json(sobre({})),
  };
  globalThis.observatoryPool = {
    query: async (sql, parametros) => {
      lecturas.push({ sql: String(sql), parametros });
      if (/FROM operations\.service_inquiry/u.test(sql) && /ORDER BY created_at DESC/u.test(sql)) return { rows: filasDePedidos };
      if (/FROM operations\.service_inquiry/u.test(sql) && /created_at >= /u.test(sql)) {
        const desde = new Date(parametros[0]);
        return { rows: filasDePedidos.filter((fila) => fila.created_at >= desde).sort((a, b) => a.created_at - b.created_at) };
      }
      if (/FROM operations\.subscriber_account/u.test(sql)) return { rows: filaDeCuenta ? [{ id: filaDeCuenta }] : [] };
      return { rows: [] };
    },
  };
  globalThis.fetch = async (url, init = {}) => {
    const metodo = init.method ?? 'GET';
    const direccion = String(url);
    if (direccion === 'https://api.resend.com/emails') {
      correos.push(JSON.parse(init.body));
      return json({ id: 'correo-1' });
    }
    const cuerpo = init.body ? JSON.parse(init.body) : null;
    llamadas.push({ url: direccion.replace(NUCLEO, ''), metodo, cuerpo, autorizacion: init.headers?.authorization ?? '' });
    if (metodo === 'GET' && direccion.endsWith(`/api/v1/site/subscriptions/accounts/${CUENTA}`)) {
      return json(sobre({ account: cuentaDelNucleo(), usage: [], apiKeys: [] }));
    }
    if (direccion.includes('/api/v1/site/subscriptions/claims')) return metodo === 'POST' ? nucleo.nuevoReclamo(cuerpo) : nucleo.reclamos(direccion);
    if (direccion.includes('/api/v1/admin/subscriptions/claims/') && direccion.endsWith('/verify')) return nucleo.verificar(cuerpo);
    return json({ error: { code: 'NOT_FOUND', message: 'x' } }, 404);
  };
});
test.after?.(() => {
  globalThis.fetch = fetchOriginal;
  console.error = errorOriginal;
  console.warn = avisoOriginal;
  delete globalThis.observatoryPool;
});

let ip = 0;
const otraIp = () => `198.51.100.${(ip = (ip % 250) + 1)}`;
const CABECERAS = { host: 'localhost:3000', origin: 'http://localhost:3000', 'content-type': 'application/json' };

const conSesionDeCliente = () => {
  const ahora = Math.floor(Date.now() / 1000);
  return `obs_cuenta=${encodeCustomerCookie(
    { accountId: CUENTA, email: 'titular@ejemplo.bo', planCode: 'profesional', entitled: true, sv: 1, iat: ahora, exp: ahora + 3600 },
    SECRETO_CLIENTE,
  )}`;
};
const avisar = (cuerpo, { galleta, direccion = otraIp() } = {}) =>
  workAsyncStorage.run({ afterContext: { after: (tarea) => posteriores.push(tarea) } }, () =>
    rutaPublica.POST(
      new Request('http://localhost:3000/api/servicios/reclamo', {
        method: 'POST',
        headers: { ...CABECERAS, 'x-forwarded-for': direccion, ...(galleta ? { cookie: galleta } : {}) },
        body: JSON.stringify(cuerpo),
      }),
    ),
  );
const consultar = (codigo, { galleta, direccion = otraIp() } = {}) =>
  rutaPublica.GET(
    new Request(`http://localhost:3000/api/servicios/reclamo?codigo=${encodeURIComponent(codigo)}`, {
      headers: { host: 'localhost:3000', 'x-forwarded-for': direccion, ...(galleta ? { cookie: galleta } : {}) },
    }),
  );
const decodificarRoles = (autorizacion) => {
  const cuerpo = autorizacion.replace(/^Bearer /u, '').split('.')[1];
  return JSON.parse(Buffer.from(cuerpo, 'base64url').toString('utf8')).roles;
};

/* ------------------------------------------------ 1: renovar tras un pago verificado */

test('RENOVACIÓN: con el último reclamo VERIFICADO, el GET lo dice y el POST de otro aviso sale al núcleo (el tablero no lo bloquea)', async () => {
  const galleta = conSesionDeCliente();
  nucleo.reclamos = () => json(sobre({ claim: reclamoPublico({ status: 'VERIFIED', resolvedAt: '2026-11-06T16:00:00.000Z' }) }));
  const estado = await consultar(CODIGO_CUENTA, { galleta });
  assert.equal(estado.status, 200);
  assert.equal((await estado.json()).claim.status, 'VERIFIED');

  llamadas.length = 0;
  const salida = await avisar({ codigo: CODIGO_CUENTA, operationNumber: '2026 1206 0001' }, { galleta });
  assert.equal(salida.status, 201, 'tras un VERIFIED el cliente puede avisar la renovación');
  const publicaciones = llamadas.filter((l) => l.metodo === 'POST' && l.url.includes('/claims'));
  assert.equal(publicaciones.length, 1);
  assert.equal(publicaciones[0].cuerpo.orderCode, CODIGO_CUENTA);
  assert.equal(publicaciones[0].cuerpo.subscriberAccountId, CUENTA);
  assert.ok(!('origin' in publicaciones[0].cuerpo), 'con cuenta no viaja el origen');
  assert.ok(
    llamadas.every((l) => !(l.metodo === 'GET' && l.url.includes('/claims'))),
    'el POST no consulta el reclamo anterior para decidir: lo decide el núcleo (uno ABIERTO por código)',
  );
});

test('RENOVACIÓN: si el núcleo dice que ya hay uno ABIERTO (409), el cliente recibe el aviso abierto y no un error mudo', async () => {
  const galleta = conSesionDeCliente();
  const abierto = reclamoPublico();
  nucleo.nuevoReclamo = () => json({ error: { code: 'CONFLICT', message: 'x', details: { reason: 'CLAIM_ALREADY_OPEN' } } }, 409);
  nucleo.reclamos = () => json(sobre({ claim: abierto }));
  const salida = await avisar({ codigo: CODIGO_CUENTA, operationNumber: '2026 1206 0002' }, { galleta });
  assert.equal(salida.status, 409);
  const cuerpo = await salida.json();
  assert.equal(cuerpo.error.code, 'CLAIM_ALREADY_OPEN');
  assert.equal(cuerpo.claim.status, 'OPEN');
});

/* ------------------------------------------------ 3: cuenta sin reactivar */

const entrarComoOperador = () => {
  const { value, session } = issueSession({ subject: 'op', name: 'Operador', roles: ['SUBSCRIPTION_ADMIN'] });
  fijarCookies({ obs_admin_session: value });
  return session.csrf;
};
const verificarComoOperador = (csrf) =>
  rutaVerificar.POST(
    new Request(`http://localhost:3000/api/admin/reclamos/${RECLAMO}/verificar`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-obs-csrf': csrf },
      body: JSON.stringify({ amountBob: 500, reference: '202612060001' }),
    }),
    { params: Promise.resolve({ id: RECLAMO }) },
  );
const verificadoDelNucleo = (notice) =>
  json(
    sobre({
      claim: { ...reclamoPublico({ status: 'VERIFIED', resolvedAt: '2026-12-06T16:00:00.000Z' }), subscriberAccountId: CUENTA, account: { email: 'titular@ejemplo.bo' } },
      payment: { subscriberPaymentId: randomUUID() },
      account: { ...cuentaDelNucleo(), status: notice ? 'SUSPENDED' : 'ACTIVE', paidUntil: '2027-01-20' },
      notice,
    }),
    201,
  );

test('VERIFICAR con la cuenta SUSPENDED: el portal propaga el aviso y el cliente recibe el correo NEUTRO, sin «Ya puedes entrar»', async () => {
  nucleo.verificar = () => verificadoDelNucleo({ code: 'ACCOUNT_NOT_REACTIVATED', status: 'SUSPENDED', message: 'x' });
  const res = await verificarComoOperador(entrarComoOperador());
  assert.equal(res.status, 201);
  const cuerpo = await res.json();
  assert.equal(cuerpo.notice.code, 'ACCOUNT_NOT_REACTIVATED', 'el aviso llega a la pantalla del operador');
  assert.equal(cuerpo.correo, 'enviado');
  assert.equal(correos.length, 1);
  const texto = correos[0].text;
  assert.match(correos[0].subject, /pago recibido/u);
  assert.ok(!/Ya puedes entrar/u.test(texto), texto);
  assert.ok(!/vigente hasta/u.test(texto), texto);
  assert.ok(!texto.includes('https://test.datosbolivia.com/cuenta'), 'sin enlace a Mi cuenta');
  assert.match(texto, /necesita una revisión del equipo/u);
  assert.match(texto, /todavía no está activa/u);
});

test('VERIFICAR, CONTROL: con la cuenta activa el correo SÍ dice «Ya puedes entrar» y la vigencia', async () => {
  nucleo.verificar = () => verificadoDelNucleo(null);
  const res = await verificarComoOperador(entrarComoOperador());
  assert.equal(res.status, 201);
  assert.equal((await res.json()).correo, 'enviado');
  assert.match(correos[0].text, /Ya puedes entrar a Mi cuenta/u);
  assert.match(correos[0].text, /vigente hasta/u);
});

test('las rutas del operador sin sesión no llegan al núcleo ni mandan correo', async () => {
  fijarCookies({});
  const sinSesion = await rutaVerificar.POST(
    new Request(`http://localhost:3000/api/admin/reclamos/${RECLAMO}/verificar`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }),
    { params: Promise.resolve({ id: RECLAMO }) },
  );
  assert.ok(sinSesion.status === 401 || sinSesion.status === 403, `status ${sinSesion.status}`);
  const rechazo = await rutaRechazar.POST(
    new Request(`http://localhost:3000/api/admin/reclamos/${RECLAMO}/rechazar`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"reason":"no aparece el pago"}' }),
    { params: Promise.resolve({ id: RECLAMO }) },
  );
  assert.ok(rechazo.status === 401 || rechazo.status === 403, `status ${rechazo.status}`);
  assert.deepEqual(llamadas, []);
  assert.deepEqual(correos, []);
});

/* ------------------------------------------------ 6: el campo del 400 */

test('un 400 del núcleo marca el campo que el núcleo señala, y ninguno si no lo señala', async () => {
  const galleta = conSesionDeCliente();
  const rechazo = (issues) => () => json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid request', details: issues === null ? undefined : { issues } } }, 400);
  nucleo.nuevoReclamo = rechazo([{ code: 'custom', path: ['paidAt'], message: 'x' }]);
  let res = await avisar({ codigo: CODIGO_CUENTA, operationNumber: '2026 1206 0003' }, { galleta });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.field, 'paidAt');

  nucleo.nuevoReclamo = rechazo([{ code: 'custom', path: ['operationNumber'], message: 'x' }]);
  res = await avisar({ codigo: CODIGO_CUENTA, operationNumber: '2026 1206 0004' }, { galleta });
  assert.equal((await res.json()).error.field, 'operationNumber');

  nucleo.nuevoReclamo = rechazo([{ code: 'unrecognized_keys', path: ['origin'], message: 'x' }]);
  res = await avisar({ codigo: CODIGO_CUENTA, operationNumber: '2026 1206 0005' }, { galleta });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.field, undefined, 'un campo que el cliente no escribe no se marca');
});

test('un 400 sin detalle no culpa al número de operación', async () => {
  const galleta = conSesionDeCliente();
  nucleo.nuevoReclamo = () => json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid request' } }, 400);
  const res = await avisar({ codigo: CODIGO_CUENTA, operationNumber: '2026 1206 0006' }, { galleta });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.field, undefined);
});

/* ------------------------------------------------ 7: a medida */

test('un pedido a medida da 422 PLAN_NOT_PRICED sin llamar al núcleo', async () => {
  const res = await avisar({ codigo: CODIGO_A_MEDIDA, operationNumber: '2026 1206 0007', billingPeriod: 'MONTHLY' });
  assert.equal(res.status, 422);
  assert.equal((await res.json()).error.code, 'PLAN_NOT_PRICED');
  assert.ok(llamadas.every((l) => !l.url.includes('/claims')));
});

/* ------------------------------------------------ 4: la base se lee una vez, no una por código */

const lecturasDePedidos = () => lecturas.filter((l) => /FROM operations\.service_inquiry/u.test(l.sql) && /ORDER BY created_at/u.test(l.sql));

test('MEDIDA: 200 consultas de códigos DISTINTOS leen la tabla de pedidos UNA vez (antes: una por código)', async () => {
  const muchos = Array.from({ length: 3_000 }, (_, i) => ({
    id: randomUUID(),
    plan_code: 'analista',
    created_at: new Date(Date.UTC(2026, 10, 1) + i * 60_000),
  }));
  filasDePedidos = [...muchos, ...filasDePedidos];
  const ajenos = Array.from({ length: 200 }, () => orderCode(randomUUID()));
  for (const codigo of ajenos) {
    const res = await consultar(codigo);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { claim: null });
  }
  assert.equal(lecturasDePedidos().length, 1, `lecturas de service_inquiry: ${lecturasDePedidos().length}`);
  // Y la lectura es una sola consulta acotada, de columnas sin datos personales.
  assert.match(lecturasDePedidos()[0].sql, /LIMIT \$2::integer/u);
  assert.ok(!/full_name|email/u.test(lecturasDePedidos()[0].sql));
});

test('un pedido conocido sale del índice sin leer otra vez, y el POST llega al núcleo con el origen del servidor', async () => {
  const direccion = '203.0.113.77';
  const salida = await avisar(
    { codigo: CODIGO_PEDIDO.toLowerCase(), billingPeriod: 'MONTHLY', operationNumber: '2026 1206 0008', origin: '10.0.0.0/24', subscriberAccountId: randomUUID(), planCode: 'institucional' },
    { direccion },
  );
  assert.equal(salida.status, 201);
  const publicacion = llamadas.find((l) => l.metodo === 'POST' && l.url.includes('/claims'));
  assert.equal(publicacion.cuerpo.origin, '203.0.113.0/24', 'el origen sale de la dirección confiable, no del cuerpo');
  assert.equal(publicacion.cuerpo.planCode, 'profesional', 'el plan es el del pedido, no el del cuerpo');
  assert.equal(publicacion.cuerpo.serviceInquiryId, PEDIDO);
  assert.ok(!('subscriberAccountId' in publicacion.cuerpo), 'la cuenta no la elige el navegador');
  assert.deepEqual(decodificarRoles(publicacion.autorizacion), ['SITE_SUBSCRIPTIONS'], 'el aviso viaja con el rol de sitio, nunca el de operador');
  assert.ok(llamadas.every((l) => !l.url.includes('/admin/')), 'el aviso no toca rutas de operador');
  await consultar(CODIGO_PEDIDO);
  assert.equal(lecturasDePedidos().length, 1);

  // El correo al operador sale DESPUÉS de responder (`after`), una línea por dato y sin identidad de operador.
  assert.equal(posteriores.length, 1);
  process.env.SERVICIOS_CORREO_OPERADOR = 'operador@ejemplo.bo';
  await posteriores[0]();
  const aviso = correos.find((correo) => correo.to.includes('operador@ejemplo.bo'));
  assert.ok(aviso, JSON.stringify(correos));
  assert.ok(aviso.text.includes(CODIGO_PEDIDO));
  assert.ok(llamadas.every((l) => !l.url.includes('/admin/')), 'avisar al operador no pide nada a rutas de operador');
});

test('un pedido ajeno con cuenta: el anónimo recibe lo mismo que ante un código inexistente', async () => {
  filaDeCuenta = randomUUID();
  const existente = await (await consultar(CODIGO_PEDIDO)).json();
  const inexistente = await (await consultar(orderCode(randomUUID()))).json();
  assert.deepEqual(existente, inexistente);
  assert.deepEqual(existente, { claim: null });
});

test('si la base no contesta, el GET falla cerrado y el POST dice 503 ORDER_LOOKUP_FAILED (no «no existe»)', async () => {
  globalThis.observatoryPool = {
    query: async () => {
      throw Object.assign(new Error('permission denied for table subscriber_account'), { code: '42501' });
    },
  };
  const estado = await consultar(CODIGO_PEDIDO);
  assert.deepEqual(await estado.json(), { claim: null });
  const salida = await avisar({ codigo: CODIGO_PEDIDO, billingPeriod: 'MONTHLY', operationNumber: '2026 1206 0009' });
  assert.equal(salida.status, 503);
  assert.equal((await salida.json()).error.code, 'ORDER_LOOKUP_FAILED');
  assert.ok(llamadas.every((l) => !l.url.includes('/claims')));
});
