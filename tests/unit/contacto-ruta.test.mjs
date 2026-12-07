/*
 * El formulario de Servicios (`POST /api/servicios/contacto`) ejecutado con la
 * RUTA REAL y los módulos reales (`ip-limit`, `cobro-puro`, `correo`, el cliente
 * del núcleo); solo se simulan `fetch` (núcleo y Resend) y `after` de Next, que
 * aquí se limita a anotar la tarea para que la prueba la espere.
 *
 * Cubre los correos de un pedido nuevo: el acuse (tope global ANTES del cupo por
 * buzón; `ana@gmail.com.` es el mismo buzón que `ana@gmail.com`) y el aviso al
 * operador (tope por hora con un resumen único). Nada sale a la red.
 *
 * Correr con: node --test tests/unit/contacto-ruta.test.mjs
 */
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { registerHooks } from 'node:module';
import { beforeEach, test } from 'node:test';

// `after` fuera de una petición de Next lanza: se cambia por un doble que anota la tarea.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') {
      return {
        url: 'data:text/javascript,export const after = (tarea) => { globalThis.__tareasAfter.push(tarea); };',
        shortCircuit: true,
      };
    }
    return nextResolve(specifier, context);
  },
});
globalThis.__tareasAfter = [];

await import('./_resolver-ts.mjs');
const ruta = await import('../../src/app/api/servicios/contacto/route.ts');
const { limpiarVencidas, DAY_MS } = await import('../../src/lib/ip-limit.ts');

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PEM = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const OPERADOR = 'operador@ejemplo.bo';
const VARIABLES = [
  'CORE_API_URL',
  'ADMIN_JWT_PRIVATE_KEY',
  'RESEND_API_KEY',
  'SERVICIOS_CORREO_REMITENTE',
  'SERVICIOS_CORREO_OPERADOR',
  'SERVICIOS_ACUSES_POR_DIA',
  'PROXY_SALTOS',
];
const fetchOriginal = globalThis.fetch;
const errorOriginal = console.error;
let correos;
let secuencia;

beforeEach(() => {
  for (const nombre of VARIABLES) delete process.env[nombre];
  process.env.CORE_API_URL = 'http://nucleo.interno:3000';
  process.env.ADMIN_JWT_PRIVATE_KEY = PEM;
  process.env.RESEND_API_KEY = 're_prueba';
  process.env.SERVICIOS_CORREO_REMITENTE = 'DatosBolivia <avisos@ejemplo.bo>';
  process.env.SERVICIOS_CORREO_OPERADOR = OPERADOR;
  // Los contadores de `ip-limit` viven en el proceso: se vacían entre pruebas (todas las ventanas son de a lo más un día).
  limpiarVencidas(Date.now() + 2 * DAY_MS);
  globalThis.__tareasAfter = [];
  correos = [];
  secuencia = 0;
  console.error = () => {};
  globalThis.fetch = async (url, init = {}) => {
    const direccion = String(url);
    if (direccion.startsWith('https://api.resend.com/')) {
      const cuerpo = JSON.parse(init.body);
      correos.push({ para: cuerpo.to[0], asunto: cuerpo.subject, texto: cuerpo.text });
      return { ok: true, status: 200, json: async () => ({ id: 'x' }) };
    }
    if (direccion.endsWith('/api/v1/admin/inquiries')) {
      secuencia += 1;
      const id = `00000000-0000-4000-8000-${String(secuencia).padStart(12, '0')}`;
      return { ok: true, status: 201, json: async () => ({ data: { serviceInquiryId: id, status: 'NEW', duplicate: false } }) };
    }
    throw new Error(`fetch inesperado: ${direccion}`);
  };
});
process.on('exit', () => {
  globalThis.fetch = fetchOriginal;
  console.error = errorOriginal;
});

let ip = 0;
/** Un pedido válido desde una dirección nueva (el tope por IP no estorba) y con las tareas de `after` ya esperadas. */
async function pedir(correo, { direccion } = {}) {
  ip += 1;
  const respuesta = await ruta.POST(
    new Request('http://localhost:3000/api/servicios/contacto', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': direccion ?? `198.51.${Math.floor(ip / 250)}.${(ip % 250) + 1}` },
      body: JSON.stringify({
        abierto: Date.now() - 60_000,
        requestId: '11111111-1111-4111-8111-111111111111',
        fullName: 'Persona de Prueba',
        email: correo,
        organization: '',
        phone: '',
        planCode: 'analista',
        message: 'Quiero contratar el plan para mi equipo.',
        sourceRoute: '/servicios',
      }),
    }),
  );
  const tareas = globalThis.__tareasAfter.splice(0);
  await Promise.all(tareas.map((tarea) => tarea()));
  return respuesta;
}
const acusesA = (correo) => correos.filter((c) => c.para === correo);
const avisos = () => correos.filter((c) => c.para === OPERADOR);

test('un pedido bueno: 202 con código, un aviso al operador y un acuse a quien lo hizo', async () => {
  const respuesta = await pedir('persona@empresa.com.bo');
  assert.equal(respuesta.status, 202);
  assert.match((await respuesta.json()).codigo, /^DB-/u);
  assert.equal(avisos().length, 1);
  assert.match(avisos()[0].asunto, /^Pedido nuevo DB-/u);
  assert.equal(acusesA('persona@empresa.com.bo').length, 1);
});

test('el tope global de acuses se mira ANTES del cupo por buzón: un pedido rechazado por el tope no le gasta el cupo a su buzón', async () => {
  process.env.SERVICIOS_ACUSES_POR_DIA = '1';
  await pedir('ana@empresa.com.bo'); // gasta el único acuse global del día
  await pedir('ana@empresa.com.bo'); // el tope global lo rechaza: NO debe contar para el buzón
  assert.equal(acusesA('ana@empresa.com.bo').length, 1);
  // Al día siguiente del tope (aquí: se sube) el buzón conserva su segundo acuse.
  process.env.SERVICIOS_ACUSES_POR_DIA = '100';
  await pedir('ana@empresa.com.bo');
  assert.equal(acusesA('ana@empresa.com.bo').length, 2, 'con el orden viejo el buzón ya habría gastado sus dos y no habría acuse');
  await pedir('ana@empresa.com.bo');
  assert.equal(acusesA('ana@empresa.com.bo').length, 2, 'el tercero del mismo buzón sí se corta');
});

test('un buzón que ya agotó sus dos acuses devuelve el cupo global: no le gasta el día a los demás', async () => {
  process.env.SERVICIOS_ACUSES_POR_DIA = '3';
  await pedir('beto@empresa.com.bo');
  await pedir('beto@empresa.com.bo');
  await pedir('beto@empresa.com.bo'); // buzón agotado: no se envía y el global se devuelve
  assert.equal(acusesA('beto@empresa.com.bo').length, 2);
  await pedir('clara@empresa.com.bo'); // queda 1 de los 3 globales
  assert.equal(acusesA('clara@empresa.com.bo').length, 1, 'el pedido rechazado de beto no consumió el cupo global');
});

test('ana@gmail.com. (punto final), a.na@gmail.com y ana+x@googlemail.com son UN buzón: el tercer acuse se corta', async () => {
  await pedir('ana@gmail.com.');
  await pedir('a.na@gmail.com');
  await pedir('ana+x@googlemail.com');
  const alBuzon = correos.filter((c) => c.para !== OPERADOR);
  assert.equal(alBuzon.length, 2, `dos acuses a un mismo buzón y el resto cortado: ${alBuzon.map((c) => c.para).join(', ')}`);
});

test('dos correos que comparten los primeros 64 caracteres son DOS buzones: cada uno conserva sus dos acuses', async () => {
  // Largos a propósito: con el correo en claro como clave, `ip-limit` la recorta a 64 y los dos compartirían contador.
  const prefijo = `persona@${'a'.repeat(56)}`; // 64 caracteres exactos
  const uno = `${prefijo}.empresa-uno.bo`;
  const otro = `${prefijo}.empresa-dos.bo`;
  assert.equal(uno.slice(0, 64), otro.slice(0, 64));
  assert.notEqual(uno, otro);
  await pedir(uno);
  await pedir(otro);
  await pedir(uno);
  await pedir(otro);
  assert.equal(acusesA(uno).length, 2, 'el primer buzón recibe sus dos acuses');
  assert.equal(acusesA(otro).length, 2, 'el segundo no comparte el contador del primero');
  await pedir(uno);
  assert.equal(acusesA(uno).length, 2, 'y el tercero del mismo buzón sí se corta');
});

test('el aviso al operador tiene tope por hora: pasado el tope sale UN resumen y los pedidos se siguen aceptando', async () => {
  const respuestas = [];
  for (let i = 0; i < 34; i += 1) respuestas.push(await pedir(`persona${i}@empresa.com.bo`));
  assert.ok(respuestas.every((respuesta) => respuesta.status === 202), 'ningún pedido se rechaza por el tope de avisos');
  const alOperador = avisos();
  const individuales = alOperador.filter((c) => /^Pedido nuevo DB-/u.test(c.asunto));
  const resumenes = alOperador.filter((c) => /tope de avisos por hora/u.test(c.asunto));
  assert.equal(individuales.length, 30, 'treinta avisos individuales por hora');
  assert.equal(resumenes.length, 1, 'y un solo resumen, no uno por pedido');
  assert.match(resumenes[0].texto, /30 pedidos en una hora/u);
  assert.doesNotMatch(resumenes[0].texto, /Persona de Prueba|persona\d+@/u, 'el resumen no lleva nada escrito en el formulario');
  assert.equal(alOperador.length, 31, 'el buzón del operador recibe 31 correos de 34 pedidos');
  assert.equal(correos.filter((c) => c.para !== OPERADOR).length, 34, 'los acuses a los clientes no dependen del tope de avisos');
});
