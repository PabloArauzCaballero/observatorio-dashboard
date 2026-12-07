/*
 * La ruta de avisos, su latido y lo que lo alimenta, con los módulos REALES del
 * servidor (el resolvedor de pruebas deja pasar `server-only` y el alias `@/`)
 * y `fetch` simulado: la ruta POST/GET, el contador de 401, la excepción
 * anotada, `sendMail` anotando el fallo, `remoteHeartbeat()` y
 * `publicOrigin(request)`. Nada sale a la red ni toca una base.
 *
 * Correr con: node --test tests/unit/avisos-ruta.test.mjs
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { beforeEach, test } from 'node:test';

await import('./_resolver-ts.mjs');
const ruta = await import('../../src/app/api/servicios/avisos/route.ts');
const latido = await import('../../src/lib/cuenta/latido.ts');
const { remoteHeartbeat } = await import('../../src/lib/cuenta/latido-remoto.ts');
const { sendMail } = await import('../../src/lib/cuenta/correo.ts');
const admin = await import('../../src/lib/cuenta/admin.ts');

const SECRETO = 'secreto-de-prueba-de-avisos-0123456789';
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

const VARIABLES = [
  'AVISOS_SECRET',
  'CORE_API_URL',
  'ADMIN_JWT_PRIVATE_KEY',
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
const errorOriginal = console.error;
let llamadas;

/** Entorno vacío, el estado del latido en blanco y un `fetch` que anota lo que se le pide. */
beforeEach(() => {
  for (const nombre of VARIABLES) delete process.env[nombre];
  delete globalThis[Symbol.for('observatorio.avisos.latido')];
  llamadas = [];
  globalThis.fetch = fetchOriginal;
  console.error = () => {};
});

const responder = (respuestas) => {
  globalThis.fetch = async (url, init = {}) => {
    llamadas.push({ url: String(url), init });
    const siguiente = typeof respuestas === 'function' ? respuestas(String(url), init) : respuestas;
    if (siguiente instanceof Error) throw siguiente;
    return siguiente;
  };
};
const json = (cuerpo, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => cuerpo,
});

const todoConfigurado = () => {
  process.env.AVISOS_SECRET = SECRETO;
  process.env.CORE_API_URL = 'http://nucleo.interno:3000';
  process.env.ADMIN_JWT_PRIVATE_KEY = PEM;
  process.env.RESEND_API_KEY = 're_prueba';
  process.env.SERVICIOS_CORREO_REMITENTE = 'DatosBolivia <avisos@ejemplo.bo>';
  process.env.SITE_ORIGIN = 'https://test.datosbolivia.com';
};

const pedir = (metodo, portador) =>
  new Request('http://localhost:3000/api/servicios/avisos', {
    method: metodo,
    headers: portador === undefined ? {} : { authorization: `Bearer ${portador}` },
  });
const POST = (portador = SECRETO) => ruta.POST(pedir('POST', portador));
const GET = (portador = SECRETO) => ruta.GET(pedir('GET', portador));
const codigo = async (respuesta) => (await respuesta.json()).error?.code;

/* --------------------------------- POST ---------------------------------- */

test('POST sin AVISOS_SECRET: 503 NOT_CONFIGURED y sin corrida anotada', async () => {
  const res = await POST();
  assert.equal(res.status, 503);
  assert.equal(await codigo(res), 'NOT_CONFIGURED');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(latido.heartbeatSnapshot().lastRun, null);
  assert.equal(latido.heartbeatSnapshot().unauthorized, null);
});

test('POST con portador malo o ausente: 401, y se CUENTA sin anotar una corrida ni datos del que llama', async () => {
  todoConfigurado();
  assert.equal((await POST('otra-clave')).status, 401);
  assert.equal((await ruta.POST(pedir('POST', undefined))).status, 401);
  const instantanea = latido.heartbeatSnapshot();
  assert.equal(instantanea.lastRun, null);
  assert.equal(instantanea.unauthorized.count, 2);
  assert.deepEqual(Object.keys(instantanea.unauthorized).sort(), ['count', 'lastAt']);
  assert.equal(llamadas.length, 0);
});

test('POST sin núcleo configurado: 503 CORE_NOT_CONFIGURED, anotado en el latido', async () => {
  todoConfigurado();
  delete process.env.CORE_API_URL;
  const res = await POST();
  assert.equal(res.status, 503);
  assert.equal(await codigo(res), 'CORE_NOT_CONFIGURED');
  const corrida = latido.heartbeatSnapshot().lastRun;
  assert.equal(corrida.ok, false);
  assert.equal(corrida.errorCode, 'CORE_NOT_CONFIGURED');
  assert.equal(corrida.httpStatus, 503);
});

test('POST sin correo configurado: 503 MAIL_NOT_CONFIGURED y no se reclama nada', async () => {
  todoConfigurado();
  delete process.env.RESEND_API_KEY;
  responder(json({ data: { items: [] } }));
  const res = await POST();
  assert.equal(await codigo(res), 'MAIL_NOT_CONFIGURED');
  assert.equal(llamadas.length, 0);
});

test('POST fuera de producción y sin SITE_ORIGIN: 503 ORIGIN_NOT_CONFIGURED, nada se reclama y el latido lo dice', async () => {
  todoConfigurado();
  delete process.env.SITE_ORIGIN;
  responder(json({ data: { items: [] } }));
  const res = await POST();
  assert.equal(res.status, 503);
  assert.equal(await codigo(res), 'ORIGIN_NOT_CONFIGURED');
  assert.equal(llamadas.length, 0, 'ni siquiera se le pidieron candidatas al núcleo');
  assert.equal(latido.heartbeatSnapshot().lastRun.errorCode, 'ORIGIN_NOT_CONFIGURED');
  const vistoPorGet = await (await GET()).json();
  assert.ok(vistoPorGet.findings.some((f) => f.level === 'bad' && /SITE_ORIGIN/.test(f.message)));
});

test('POST con producción DECLARADA y sin SITE_ORIGIN SÍ corre (el predeterminado es producción)', async () => {
  todoConfigurado();
  delete process.env.SITE_ORIGIN;
  process.env.NODE_ENV = 'production';
  process.env.ADMIN_ENVIRONMENT_LABEL = 'produccion';
  responder(json({ data: { items: [] } }));
  const res = await POST();
  assert.equal(res.status, 200);
});

test('POST en producción SIN etiqueta (entorno desconocido) y sin SITE_ORIGIN: 503, nada se reclama (falla cerrado)', async () => {
  todoConfigurado();
  delete process.env.SITE_ORIGIN;
  process.env.NODE_ENV = 'production';
  responder(json({ data: { items: [] } }));
  const res = await POST();
  assert.equal(res.status, 503);
  assert.equal(await codigo(res), 'ORIGIN_NOT_CONFIGURED');
  assert.equal(llamadas.length, 0);
});

test('POST con todo en orden y sin candidatas: 200 con cifras, y la corrida queda anotada', async () => {
  todoConfigurado();
  responder(json({ data: { items: [] } }));
  const res = await POST();
  assert.equal(res.status, 200);
  const cuerpo = await res.json();
  assert.equal(cuerpo.candidates, 0);
  assert.equal(typeof cuerpo.durationMs, 'number');
  assert.equal(llamadas.length, 1);
  assert.match(llamadas[0].url, /\/api\/v1\/site\/subscriptions\/notices\/candidates$/);
  const corrida = latido.heartbeatSnapshot().lastRun;
  assert.equal(corrida.ok, true);
  assert.equal(corrida.httpStatus, 200);
  assert.equal(corrida.errorCode, null);
});

test('POST con el núcleo caído: 502 CORE_UNAVAILABLE anotado', async () => {
  todoConfigurado();
  responder(new Error('ECONNREFUSED'));
  const res = await POST();
  assert.equal(res.status, 502);
  assert.equal(await codigo(res), 'CORE_UNAVAILABLE');
  assert.equal(latido.heartbeatSnapshot().lastRun.errorCode, 'CORE_UNAVAILABLE');
});

test('POST que lanza una excepción: se anota (500 RUN_FAILED) y no sale un 500 de Next sin rastro', async () => {
  todoConfigurado();
  // El núcleo contesta 200 con `null`: leer `.data` lanza TypeError dentro de runNotices.
  responder(json(null));
  const res = await POST();
  assert.equal(res.status, 500);
  assert.equal(await codigo(res), 'RUN_FAILED');
  const corrida = latido.heartbeatSnapshot().lastRun;
  assert.equal(corrida.ok, false);
  assert.equal(corrida.errorCode, 'RUN_FAILED');
  assert.equal(corrida.httpStatus, 500);
  // El latido ya no dice «ninguna corrida»: dice cómo terminó la última.
  const hallazgos = (await (await GET()).json()).findings;
  assert.ok(hallazgos.some((f) => /terminó en error \(HTTP 500, RUN_FAILED\)/.test(f.message)));
});

/* ----------------------------------- GET ---------------------------------- */

test('GET sin secreto: 503; con portador malo: 401 contado; con el bueno: instantánea y hallazgos', async () => {
  assert.equal((await GET()).status, 503);
  todoConfigurado();
  assert.equal((await GET('mala')).status, 401);
  assert.equal(latido.heartbeatSnapshot().unauthorized.count, 1);
  const res = await GET();
  assert.equal(res.status, 200);
  const cuerpo = await res.json();
  assert.ok(Array.isArray(cuerpo.findings) && cuerpo.findings.length > 0);
  assert.equal(cuerpo.unauthorized.count, 1);
  assert.equal(typeof cuerpo.processStartedAt, 'string');
  // Sin correos, identificadores ni secretos.
  assert.doesNotMatch(JSON.stringify(cuerpo), new RegExp(`${SECRETO}|@`, 'u'));
});

test('GET: sin corrida y con 401 acumulados, el latido distingue «llega con otra clave» de «no llega»', async () => {
  todoConfigurado();
  await POST('clave-vieja');
  // Procesos viejos: el reloj de la alerta parte del arranque, hace más de 3 h.
  globalThis[Symbol.for('observatorio.avisos.latido')].processStartedAt = new Date(
    Date.now() - 5 * 60 * 60 * 1000,
  ).toISOString();
  const { findings } = await (await GET()).json();
  assert.ok(findings.some((f) => /SÍ recibió 1 petición/.test(f.message)));
  assert.ok(!findings.some((f) => /no llega a la ruta/.test(f.message)));
});

/* ---------------------- sendMail anota su resultado ----------------------- */

test('sendMail anota el HTTP del rechazo de Resend, la falta de respuesta y el envío bueno; nunca el destinatario', async () => {
  process.env.RESEND_API_KEY = 're_prueba';
  process.env.SERVICIOS_CORREO_REMITENTE = 'DatosBolivia <avisos@ejemplo.bo>';
  const mensaje = { to: 'persona@ejemplo.bo', subject: 'Hola', text: 'texto', html: '<p>texto</p>' };

  responder(json({}, 422));
  assert.deepEqual(await sendMail(mensaje), { sent: false });
  assert.equal(latido.heartbeatSnapshot().mail.lastFailure.status, 422);
  assert.equal(latido.heartbeatSnapshot().mail.failuresSinceStart, 1);

  responder(new Error('timeout'));
  assert.deepEqual(await sendMail(mensaje), { sent: false });
  assert.equal(latido.heartbeatSnapshot().mail.lastFailure.status, null);
  assert.equal(latido.heartbeatSnapshot().mail.failuresSinceStart, 2);

  responder(json({ id: 'x' }, 200));
  assert.deepEqual(await sendMail(mensaje), { sent: true });
  assert.ok(latido.heartbeatSnapshot().mail.lastSuccessAt);
  assert.doesNotMatch(JSON.stringify(latido.heartbeatSnapshot()), /persona@ejemplo\.bo/);

  // Sin llave no se intenta nada.
  delete process.env.RESEND_API_KEY;
  llamadas.length = 0;
  assert.deepEqual(await sendMail(mensaje), { sent: false });
  assert.equal(llamadas.length, 0);
});

/* ------------------------------ remoteHeartbeat ------------------------------ */

const HALLAZGO = { level: 'ok', message: 'Última corrida hace 20 min.' };

test('remoteHeartbeat sin AVISOS_SECRET: skipped y no sale ninguna petición', async () => {
  process.env.SITE_ORIGIN = 'https://test.datosbolivia.com';
  const r = await remoteHeartbeat();
  assert.equal(r.state, 'skipped');
  assert.match(r.reason, /AVISOS_SECRET/);
  assert.equal(llamadas.length, 0);
});

test('remoteHeartbeat sin SITE_ORIGIN: skipped (no mide producción desde un portal de pruebas)', async () => {
  process.env.AVISOS_SECRET = SECRETO;
  const r = await remoteHeartbeat();
  assert.equal(r.state, 'skipped');
  assert.match(r.reason, /SITE_ORIGIN/);
  assert.equal(llamadas.length, 0);
});

test('remoteHeartbeat NO manda el secreto por http:// a otra máquina (IP cruda de Contabo): skipped', async () => {
  process.env.AVISOS_SECRET = SECRETO;
  process.env.SITE_ORIGIN = 'http://161.97.85.216:3050';
  responder(json({ findings: [HALLAZGO] }));
  const r = await remoteHeartbeat();
  assert.equal(r.state, 'skipped');
  assert.match(r.reason, /http:\/\//);
  assert.match(r.reason, /en claro/);
  assert.equal(llamadas.length, 0, 'el portador no salió');
});

test('remoteHeartbeat por http://localhost sí consulta, con el portador en la cabecera', async () => {
  process.env.AVISOS_SECRET = SECRETO;
  process.env.SITE_ORIGIN = 'http://localhost:3000';
  responder(json({ findings: [HALLAZGO] }));
  const r = await remoteHeartbeat();
  assert.equal(r.state, 'ok');
  assert.equal(llamadas[0].url, 'http://localhost:3000/api/servicios/avisos');
  assert.equal(llamadas[0].init.headers.authorization, `Bearer ${SECRETO}`);
});

test('remoteHeartbeat por https: ok con los hallazgos; ignora los que no tienen forma', async () => {
  process.env.AVISOS_SECRET = SECRETO;
  process.env.SITE_ORIGIN = 'https://test.datosbolivia.com/';
  responder(json({ findings: [HALLAZGO, { level: 'raro', message: 'x' }, 'texto', null] }));
  const r = await remoteHeartbeat();
  assert.deepEqual(r, { state: 'ok', origin: 'https://test.datosbolivia.com', findings: [HALLAZGO] });
  assert.equal(llamadas[0].url, 'https://test.datosbolivia.com/api/servicios/avisos');
});

test('remoteHeartbeat: 503, 401, otro HTTP, formato viejo y falta de respuesta, cada uno con su nivel', async () => {
  process.env.AVISOS_SECRET = SECRETO;
  process.env.SITE_ORIGIN = 'https://test.datosbolivia.com';

  responder(json({}, 503));
  let r = await remoteHeartbeat();
  assert.equal(r.state, 'unavailable');
  assert.equal(r.level, 'bad');
  assert.match(r.reason, /503/);

  responder(json({}, 401));
  r = await remoteHeartbeat();
  assert.equal(r.level, 'bad');
  assert.match(r.reason, /401/);
  assert.match(r.reason, /no es el mismo valor/);

  responder(json({}, 500));
  r = await remoteHeartbeat();
  assert.equal(r.level, 'warn');
  assert.match(r.reason, /HTTP 500/);

  responder(json({ findings: [] }));
  r = await remoteHeartbeat();
  assert.equal(r.level, 'warn');
  assert.match(r.reason, /formato del latido/);

  responder(new Error('timeout'));
  r = await remoteHeartbeat();
  assert.equal(r.level, 'warn');
  assert.match(r.reason, /no respondió a tiempo/);
});

/* ------------------------ publicOrigin(request), admin ------------------------ */

const conCabeceras = (cabeceras) => new Request('http://contenedor:3000/api/admin/clientes', { headers: cabeceras });

test('publicOrigin: con SITE_ORIGIN manda la variable; el Host de la petición no cambia el enlace', () => {
  process.env.SITE_ORIGIN = 'https://test.datosbolivia.com';
  assert.equal(
    admin.publicOrigin(conCabeceras({ 'x-forwarded-host': 'portal.evil.example', 'x-forwarded-proto': 'https' })),
    'https://test.datosbolivia.com',
  );
});

test('publicOrigin: sin variable, el host del operador solo sirve si no es el del portal', () => {
  process.env.ADMIN_HOST = 'portal.test.datosbolivia.com';
  assert.equal(
    admin.publicOrigin(conCabeceras({ 'x-forwarded-host': 'test.datosbolivia.com', 'x-forwarded-proto': 'https' })),
    'https://test.datosbolivia.com',
  );
  assert.equal(
    admin.publicOrigin(conCabeceras({ 'x-forwarded-host': 'test.datosbolivia.com:8443', 'x-forwarded-proto': 'http' })),
    'http://test.datosbolivia.com:8443',
  );
  // Desde el host del portal: el predeterminado, no el dominio del portal.
  assert.equal(
    admin.publicOrigin(conCabeceras({ 'x-forwarded-host': 'portal.test.datosbolivia.com' })),
    'https://datosbolivia.com',
  );
});

test('linkOriginRefusal: 503 ORIGIN_NOT_CONFIGURED fuera de producción con el origen predeterminado; null en lo demás', async () => {
  process.env.ADMIN_HOST = 'portal.test.datosbolivia.com';
  const desdeElPortal = conCabeceras({ 'x-forwarded-host': 'portal.test.datosbolivia.com' });
  const rechazo = admin.linkOriginRefusal(desdeElPortal);
  assert.equal(rechazo.status, 503);
  assert.equal(await codigo(rechazo), 'ORIGIN_NOT_CONFIGURED');
  // Con variable: nada que rechazar.
  process.env.SITE_ORIGIN = 'https://test.datosbolivia.com';
  assert.equal(admin.linkOriginRefusal(desdeElPortal), null);
  // Producción declarada explícitamente: el predeterminado ES el origen.
  delete process.env.SITE_ORIGIN;
  process.env.NODE_ENV = 'production';
  process.env.ADMIN_ENVIRONMENT_LABEL = 'produccion';
  assert.equal(admin.linkOriginRefusal(desdeElPortal), null);
  // Producción SIN etiqueta: desconocida, se rechaza.
  delete process.env.ADMIN_ENVIRONMENT_LABEL;
  assert.equal((admin.linkOriginRefusal(desdeElPortal)).status, 503);
  // Contenedor de test (NODE_ENV=production con etiqueta): se rechaza.
  process.env.ADMIN_ENVIRONMENT_LABEL = 'test';
  assert.equal(admin.linkOriginRefusal(desdeElPortal).status, 503);
});

/* --------------------- El contador de 401 tiene tope --------------------- */

const conIp = (ip, portador = 'otra-clave') =>
  new Request('http://localhost:3000/api/servicios/avisos', {
    method: 'POST',
    headers: { authorization: `Bearer ${portador}`, 'x-forwarded-for': ip },
  });

test('401: una ráfaga de una misma dirección responde 401 siempre, pero solo cuenta los primeros 10 por hora', async () => {
  todoConfigurado();
  for (let i = 0; i < 40; i += 1) assert.equal((await ruta.POST(conIp('203.0.113.7'))).status, 401);
  assert.equal(latido.heartbeatSnapshot().unauthorized.count, 10);
  // Otra dirección aún cuenta (el tope es por dirección), y GET comparte el mismo tope.
  assert.equal((await ruta.POST(conIp('203.0.113.8'))).status, 401);
  assert.equal(latido.heartbeatSnapshot().unauthorized.count, 11);
  assert.equal((await ruta.GET(new Request('http://localhost:3000/api/servicios/avisos', {
    headers: { authorization: 'Bearer mala', 'x-forwarded-for': '203.0.113.7' },
  }))).status, 401);
  assert.equal(latido.heartbeatSnapshot().unauthorized.count, 11);
});

test('401: el tope total por hora (100) frena a quien rota de dirección', async () => {
  todoConfigurado();
  for (let i = 1; i <= 120; i += 1) assert.equal((await ruta.POST(conIp(`192.0.2.${i}`))).status, 401);
  // El cupo total vive en la memoria del proceso y las pruebas de arriba ya gastaron parte: nunca pasa de 100.
  const contados = latido.heartbeatSnapshot().unauthorized.count;
  assert.ok(contados <= 100 && contados < 120, `contados ${contados}`);
  // Agotado el total, una dirección nueva responde 401 pero ya no suma.
  assert.equal((await ruta.POST(conIp('192.0.2.200'))).status, 401);
  assert.equal(latido.heartbeatSnapshot().unauthorized.count, contados);
});
