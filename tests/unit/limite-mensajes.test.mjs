/*
 * Qué dicen los paneles cuando una ruta responde 429 (tope por dirección) o 402
 * (puerta de planes): estado + cuerpo + Retry-After -> aviso. Pura.
 *
 * Correr con: node --test tests/unit/limite-mensajes.test.mjs
 */
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
register(
  'data:text/javascript,' +
    encodeURIComponent(`
import { pathToFileURL } from 'node:url';
const SRC = ${JSON.stringify(SRC)};
export async function resolve(specifier, context, next) {
  if (specifier.startsWith('@/')) return next(pathToFileURL(SRC + specifier.slice(2) + '.ts').href, context);
  return next(specifier, context);
}`),
);

const {
  avisoDeLimite,
  avisoDeError,
  avisoDelMapa,
  cuandoHayCupo,
  leerAvisoDeLimite,
  LimiteError,
  mensajeTopeLugares,
  RUTA_DE_PLANES,
} = await import('../../src/lib/limite-mensajes.ts');

test('429 de una ruta del rodeo: usa su mensaje, que ya dice la espera, y la espera en segundos', () => {
  const aviso = avisoDeLimite(
    429,
    {
      error: 'Demasiadas consultas (900 por hora). Vuelva a intentar en 10 minutos.',
      reintentarEnSegundos: 600,
      servicios: '/servicios',
    },
    '600',
  );
  assert.equal(aviso.tipo, 'tope');
  assert.equal(aviso.esperaSegundos, 600);
  assert.equal(aviso.mensaje, 'Demasiadas consultas (900 por hora). Vuelva a intentar en 10 minutos.');
  assert.equal(aviso.planes, '/servicios');
});

test('429 del mapa de lugares (sin espera en el cuerpo): se añade el tiempo del Retry-After', () => {
  const aviso = avisoDeLimite(
    429,
    { error: 'Se alcanzó el límite de consultas al mapa por hora.', servicios: '/servicios' },
    '900',
  );
  assert.equal(aviso.tipo, 'tope');
  assert.equal(aviso.esperaSegundos, 900);
  assert.match(aviso.mensaje, /límite de consultas al mapa por hora/u);
  assert.match(aviso.mensaje, /Vuelva a intentar en 15 minutos\./u);
});

test('429 sin cuerpo ni Retry-After: mensaje genérico de tope, sin inventar una espera', () => {
  const aviso = avisoDeLimite(429, null, null);
  assert.equal(aviso.tipo, 'tope');
  assert.equal(aviso.esperaSegundos, null);
  assert.match(aviso.mensaje, /límite gratuito de consultas por hora/u);
  assert.doesNotMatch(aviso.mensaje, /Vuelva a intentar en/u);
  assert.equal(aviso.planes, RUTA_DE_PLANES);
});

test('429 con una espera de horas se dice en horas', () => {
  const aviso = avisoDeLimite(429, { error: 'Tope diario.' }, '72000');
  assert.match(aviso.mensaje, /20 horas/u);
});

test('402 de «todos»: es el aviso de planes, sin espera', () => {
  const aviso = avisoDeLimite(
    402,
    { error: 'Ver todos los lugares es parte de los planes.', servicios: '/servicios' },
    null,
  );
  assert.equal(aviso.tipo, 'planes');
  assert.equal(aviso.esperaSegundos, null);
  assert.match(aviso.mensaje, /parte de los planes/u);
  assert.match(avisoDeLimite(402, {}, null).mensaje, /planes de DatosBolivia\.com/u);
});

test('las caídas no son un tope: 5xx, 404, 400 y 200 no dan aviso', () => {
  for (const estado of [200, 400, 404, 500, 502, 503]) {
    assert.equal(avisoDeLimite(estado, { error: 'x' }, '60'), null, String(estado));
  }
});

test('un Retry-After que no es un número de segundos se ignora', () => {
  assert.equal(avisoDeLimite(429, {}, 'Wed, 21 Oct 2026 07:28:00 GMT').esperaSegundos, null);
  assert.equal(avisoDeLimite(429, {}, '0').esperaSegundos, null);
  assert.equal(avisoDeLimite(429, {}, '-5').esperaSegundos, null);
});

test('leerAvisoDeLimite lee estado, cuerpo y encabezado de un Response; un cuerpo roto no lanza', async () => {
  const con429 = Response.json(
    { error: 'Tope.', reintentarEnSegundos: 120 },
    { status: 429, headers: { 'Retry-After': '120' } },
  );
  const aviso = await leerAvisoDeLimite(con429);
  assert.equal(aviso.esperaSegundos, 120);
  const roto = new Response('<html>', { status: 429, headers: { 'Retry-After': '30' } });
  const avisoRoto = await leerAvisoDeLimite(roto);
  assert.equal(avisoRoto.tipo, 'tope');
  assert.equal(avisoRoto.esperaSegundos, 30);
  assert.equal(await leerAvisoDeLimite(new Response('x', { status: 500 })), null);
});

test('LimiteError lleva el aviso hasta el catch de un panel; otros errores no', () => {
  const aviso = avisoDeLimite(429, { error: 'Tope.' }, '60');
  assert.equal(avisoDeError(new LimiteError(aviso)), aviso);
  assert.equal(avisoDeError(new Error('HTTP 500')), null);
  assert.equal(avisoDeError('texto'), null);
});

/* ---------- El mapa de lugares: tope gratuito de lugares por hora ---------- */

const TOPE = { maximo: 20_000, ventana: 'hora' };

test('cuandoHayCupo: minutos hacia arriba hasta el Retry-After', () => {
  const casos = [
    [1, 'en un minuto'],
    [59, 'en un minuto'],
    [60, 'en un minuto'],
    [61, 'en unos 2 minutos'],
    [90, 'en unos 2 minutos'],
    [3599, 'en unos 60 minutos'],
    [3600, 'en unos 60 minutos'],
    [3601, 'en unas 2 horas'],
    ['120', 'en unos 2 minutos'],
  ];
  for (const [segundos, dicho] of casos) assert.equal(cuandoHayCupo(segundos), dicho, String(segundos));
  for (const sin of [null, undefined, 0, -3, 'mañana', 'Wed, 21 Oct 2026 07:28:00 GMT']) {
    assert.equal(cuandoHayCupo(sin), 'más tarde', String(sin));
  }
});

test('429 del mapa con Retry-After 90: el texto literal, en español llano', () => {
  assert.equal(
    mensajeTopeLugares({ status: 429, retryAfter: 90, ...TOPE }),
    'Se alcanzó el tope gratuito de lugares por hora en el mapa (20.000 lugares por hora). ' +
      'Volverá a haber cupo en unos 2 minutos. ' +
      'Cuando vuelva, elegir menos ciudades o un solo rubro pide menos lugares y el cupo rinde más; también puede intentarlo de nuevo más tarde. ' +
      'Los planes de DatosBolivia.com no tienen este tope e incluyen las descargas completas.',
  );
});

test('429 del mapa: la espera sale del Retry-After en los bordes de minuto', () => {
  const pedido = (retryAfter) => mensajeTopeLugares({ status: 429, retryAfter, ...TOPE });
  assert.match(pedido(1), /Volverá a haber cupo en un minuto\./u);
  assert.match(pedido(59), /Volverá a haber cupo en un minuto\./u);
  assert.match(pedido(60), /Volverá a haber cupo en un minuto\./u);
  assert.match(pedido(61), /Volverá a haber cupo en unos 2 minutos\./u);
  assert.match(pedido(3599), /Volverá a haber cupo en unos 60 minutos\./u);
  assert.match(pedido(3600), /Volverá a haber cupo en unos 60 minutos\./u);
  assert.match(pedido('90'), /en unos 2 minutos/u);
});

test('429 del mapa sin Retry-After ni tope: no inventa ni la espera ni la cifra', () => {
  const mensaje = mensajeTopeLugares({ status: 429 });
  assert.match(mensaje, /Volverá a haber cupo más tarde\./u);
  assert.doesNotMatch(mensaje, /\(\d/u);
  assert.doesNotMatch(mensaje, /minuto/u);
});

test('429 del mapa: no culpa a quien mira y da las salidas', () => {
  const mensaje = mensajeTopeLugares({ status: 429, retryAfter: 600, ...TOPE });
  assert.doesNotMatch(mensaje, /uso normal|abus|excesiv|demasiad/iu);
  assert.match(mensaje, /elegir menos ciudades o un solo rubro/u);
  assert.match(mensaje, /intentarlo de nuevo más tarde/u);
  assert.match(mensaje, /planes de DatosBolivia\.com/u);
});

test('429 del mapa: lo del mapa que ya cargó solo se dice si hay uno a la vista', () => {
  const sin = mensajeTopeLugares({ status: 429, retryAfter: 600, ...TOPE });
  assert.doesNotMatch(sin, /sigue a la vista/u);
  const con = mensajeTopeLugares({ status: 429, retryAfter: 600, ...TOPE, mapaVisible: true });
  assert.match(con, /El mapa que ya cargó sigue a la vista\./u);
  assert.doesNotMatch(con, /selección anterior/u);
  const vieja = mensajeTopeLugares({
    status: 429,
    retryAfter: 600,
    ...TOPE,
    mapaVisible: true,
    seleccionAnterior: true,
  });
  assert.match(vieja, /sigue a la vista, aunque es el de la selección anterior\./u);
});

test('429 del mapa con ventana de un día dice «por día»', () => {
  const mensaje = mensajeTopeLugares({ status: 429, retryAfter: 7200, maximo: 50_000, ventana: 'dia' });
  assert.match(mensaje, /tope gratuito de lugares por día/u);
  assert.match(mensaje, /\(50\.000 lugares por día\)/u);
});

test('402 del mapa: dice que es de los planes y que se sigue con una vista acotada', () => {
  const mensaje = mensajeTopeLugares({ status: 402, mapaVisible: true });
  assert.match(mensaje, /parte de los planes de DatosBolivia\.com/u);
  assert.match(mensaje, /sigue a la vista/u);
  assert.doesNotMatch(mensaje, /Volverá a haber cupo/u);
});

test('otro estado no tiene mensaje especial del mapa', () => {
  for (const status of [200, 400, 404, 500, 503]) {
    assert.equal(mensajeTopeLugares({ status, retryAfter: 60, ...TOPE }), null, String(status));
  }
});

test('avisoDelMapa: el cuerpo real del 429 por filas se convierte en el mensaje del mapa, con el mapa a la vista', async () => {
  const cuerpo = {
    error: 'Se alcanzó el volumen de datos que se sirve a una misma dirección sin plan (20.000 filas por hora).',
    motivo: 'filas',
    reintentarEnSegundos: 90,
    limite: TOPE,
    servicios: '/servicios',
  };
  const respuesta = Response.json(cuerpo, { status: 429, headers: { 'Retry-After': '90' } });
  const aviso = await leerAvisoDeLimite(respuesta);
  assert.equal(aviso.motivo, 'filas');
  assert.deepEqual(aviso.limite, TOPE);
  const delMapa = avisoDelMapa(aviso, { mapaVisible: true, seleccionAnterior: false });
  assert.equal(delMapa.tipo, 'tope');
  assert.equal(delMapa.esperaSegundos, 90);
  assert.equal(delMapa.planes, '/servicios');
  assert.equal(
    delMapa.mensaje,
    mensajeTopeLugares({ status: 429, retryAfter: 90, ...TOPE, mapaVisible: true }),
  );
  assert.match(delMapa.mensaje, /en unos 2 minutos/u);
  assert.match(delMapa.mensaje, /sigue a la vista/u);
});

test('avisoDelMapa: el 402 usa el texto del mapa y el tope de pedidos conserva el del servidor', () => {
  const planes = avisoDeLimite(402, { error: 'Texto del servidor.', servicios: '/servicios' }, null);
  const delMapa = avisoDelMapa(planes, { mapaVisible: false, seleccionAnterior: false });
  assert.equal(delMapa.tipo, 'planes');
  assert.match(delMapa.mensaje, /Dibujar todos los lugares/u);
  const pedidos = avisoDeLimite(
    429,
    { error: 'Se alcanzó el límite de consultas al mapa por hora.', servicios: '/servicios' },
    '300',
  );
  assert.equal(pedidos.motivo, null);
  assert.equal(avisoDelMapa(pedidos, { mapaVisible: true, seleccionAnterior: false }), pedidos);
});
