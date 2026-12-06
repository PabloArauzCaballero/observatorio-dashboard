/*
 * Los topes por dirección de las rutas internas (el rodeo del pago).
 *
 * Correr con: node --test tests/unit/rodeo.test.mjs
 *
 * Se prueba la política (`rodeo-politicas.ts`) contra los contadores de verdad
 * (`ip-limit.ts`), no contra un doble: `server-only` se sustituye por un módulo
 * vacío, que es lo que hace Next al compilar para el servidor. Lo que no se
 * prueba aquí es el cableado de cada ruta (necesita Next y la base).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import { test } from 'node:test';

register(
  'data:text/javascript,' +
    encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === 'server-only') return { url: 'data:text/javascript,', shortCircuit: true };
  return next(specifier, context);
}`),
);

const { admit, remaining, reserve } = await import('../../src/lib/ip-limit.ts');
const { entrar, mensajeRodeo, notaRecorteAbierto, DIA_MS, HORA_MS } =
  await import('../../src/lib/rodeo-politicas.ts');
const { RODEO, SIN_IP, SIN_IP_FACTOR, LIBRE_A_PROPOSITO } =
  await import('../../src/lib/rodeo-constantes.ts');

const cupos = { admit, remaining, reserve };

/** Una dirección nueva por prueba: los contadores viven en la memoria del proceso. */
let contador = 0;
const direccion = () => `203.0.113.${++contador}`;

/** Un pedido tras otro hasta el primer rechazo; devuelve cuántos pasaron y el rechazo. */
function hasta(politica, ip, opciones = {}, maximo = 100_000) {
  let pasaron = 0;
  for (; pasaron < maximo; pasaron += 1) {
    const entrada = entrar(politica, ip, cupos, opciones);
    if (!entrada.ok) return { pasaron, rechazo: entrada };
    entrada.saldar(opciones.filasEsperadas ?? 0);
  }
  return { pasaron, rechazo: null };
}

test('prensa: los pedidos por hora se admiten hasta el tope y luego dan motivo «pedidos»', () => {
  const ip = direccion();
  const { pasaron, rechazo } = hasta(RODEO.prensa, ip);
  assert.equal(pasaron, RODEO.prensa.pedidosPorHora);
  assert.equal(rechazo.motivo, 'pedidos');
  assert.ok(rechazo.retryAfter >= 1 && rechazo.retryAfter <= 3600);
});

test('prensa: ciento cincuenta clics de filtro en una hora (uso muy activo) no se topan con nada', () => {
  const ip = direccion();
  for (let clic = 0; clic < 150; clic += 1) {
    const entrada = entrar(RODEO.prensa, ip, cupos, { filasEsperadas: 60 });
    assert.ok(entrada.ok, `el clic ${clic + 1} no debía toparse`);
    entrada.saldar(60);
  }
});

test('prensa: recorrer el archivo con desde=N se frena en las páginas profundas', () => {
  const ip = direccion();
  const { pasaron, rechazo } = hasta(RODEO.prensa, ip, { profunda: true, filasEsperadas: 60 });
  assert.equal(pasaron, RODEO.prensa.paginasProfundasPorHora);
  assert.equal(rechazo.motivo, 'paginas');
  // 60 páginas de 60 notas son 3.600: el archivo (~40.000) no se recorre en una hora.
  assert.ok(pasaron * 60 < 40_000 / 10);
});

test('prensa: las páginas profundas no gastan el cupo de quien solo mira primeras páginas', () => {
  const ip = direccion();
  hasta(RODEO.prensa, ip, { profunda: true, filasEsperadas: 60 });
  const primera = entrar(RODEO.prensa, ip, cupos, { filasEsperadas: 60 });
  assert.ok(primera.ok, 'una primera página sigue libre aunque las profundas se agotaron');
});

test('prensa: partir con filtros (todas primeras páginas) se frena por filas servidas', () => {
  const ip = direccion();
  const { pasaron, rechazo } = hasta(RODEO.prensa, ip, { filasEsperadas: 60 });
  assert.equal(rechazo.motivo, 'filas');
  assert.equal(pasaron, RODEO.prensa.filasPorHora / 60);
  assert.equal(rechazo.retryAfter, 900);
});

test('las filas se saldan con lo servido: un pedido que devolvió poco gasta poco', () => {
  const ip = direccion();
  for (let i = 0; i < 1000; i += 1) {
    const entrada = entrar(RODEO.prensa, ip, cupos, { filasEsperadas: 60 });
    if (!entrada.ok) break;
    entrada.saldar(0);
  }
  // Pasaron 900 pedidos (el tope por hora) y ninguno gastó filas.
  assert.ok(
    remaining('prensa:filas-h', ip, RODEO.prensa.filasPorHora, HORA_MS) ===
      RODEO.prensa.filasPorHora,
  );
});

test('un rechazo por pedidos no deja filas reservadas', () => {
  const ip = direccion();
  const politica = { id: 'p-reserva', pedidosPorHora: 1, filasPorHora: 100 };
  const uno = entrar(politica, ip, cupos, { filasEsperadas: 60 });
  assert.ok(uno.ok);
  uno.saldar(10);
  const dos = entrar(politica, ip, cupos, { filasEsperadas: 60 });
  assert.equal(dos.ok, false);
  assert.equal(remaining('p-reserva:filas-h', ip, 100, HORA_MS), 90);
});

test('el presupuesto de filas rechaza si no alcanza para lo esperado', () => {
  const ip = direccion();
  const politica = { id: 'p-filas', pedidosPorHora: 100, filasPorHora: 100 };
  const uno = entrar(politica, ip, cupos, { filasEsperadas: 60 });
  assert.ok(uno.ok);
  uno.saldar(60);
  const dos = entrar(politica, ip, cupos, { filasEsperadas: 60 });
  assert.equal(dos.ok, false);
  assert.equal(dos.motivo, 'filas');
});

test('el presupuesto por día corta lo que el de la hora deja pasar', () => {
  const ip = direccion();
  const politica = { id: 'p-dia', pedidosPorHora: 1000, filasPorHora: 1000, filasPorDia: 120 };
  let pasaron = 0;
  let rechazo = null;
  for (let i = 0; i < 10; i += 1) {
    const entrada = entrar(politica, ip, cupos, { filasEsperadas: 60 });
    if (!entrada.ok) {
      rechazo = entrada;
      break;
    }
    entrada.saldar(60);
    pasaron += 1;
  }
  assert.equal(pasaron, 2);
  assert.equal(rechazo.motivo, 'filas');
  assert.equal(rechazo.retryAfter, 3600);
  assert.ok(DIA_MS > HORA_MS);
});

test('direcciones distintas no se estorban', () => {
  const una = direccion();
  const otra = direccion();
  hasta(RODEO.familias, una);
  assert.equal(entrar(RODEO.familias, una, cupos).ok, false);
  assert.equal(entrar(RODEO.familias, otra, cupos).ok, true);
});

test('rutas distintas llevan contadores distintos para la misma dirección', () => {
  const ip = direccion();
  hasta(RODEO.familias, ip);
  assert.equal(entrar(RODEO.familias, ip, cupos).ok, false);
  assert.equal(entrar(RODEO.aduana, ip, cupos).ok, true);
  assert.equal(entrar(RODEO.bcbCatalogo, ip, cupos).ok, true);
});

test('la dirección común «sin-ip» recibe topes multiplicados, no el mismo', () => {
  assert.equal(SIN_IP, 'sin-ip');
  const comun = hasta(RODEO.familias, 'sin-ip-prueba-a', { factor: SIN_IP_FACTOR });
  assert.equal(comun.pasaron, RODEO.familias.pedidosPorHora * SIN_IP_FACTOR);
  assert.equal(comun.rechazo.motivo, 'pedidos');
});

test('directorio: recorrerlo entero (≈380 páginas) no cabe en un día desde una dirección', () => {
  const ip = direccion();
  let paginas = 0;
  for (let i = 0; i < 500; i += 1) {
    const entrada = entrar(RODEO.directorio, ip, cupos, { profunda: true, filasEsperadas: 10 });
    if (!entrada.ok) break;
    entrada.saldar(10);
    paginas += 1;
  }
  // El directorio tiene ~3.825 empresas en páginas de 10.
  assert.ok(paginas * 10 < 3_825);
});

test('bcb/serie: las series se cuentan por las pedidas y no caben las doce mil en un día', () => {
  const ip = direccion();
  let series = 0;
  for (let i = 0; i < 1000; i += 1) {
    const entrada = entrar(RODEO.bcbSerie, ip, cupos, { filasEsperadas: 8 });
    if (!entrada.ok) break;
    entrada.saldar(8);
    series += 8;
  }
  assert.ok(series <= RODEO.bcbSerie.filasPorDia);
  assert.ok(series < 12_000);
});

test('export: veinte archivos llenos por hora pasan, el vigésimo primero no', () => {
  const ip = direccion();
  const { pasaron, rechazo } = hasta(RODEO.export, ip, { filasEsperadas: 500 });
  assert.equal(pasaron, 20);
  assert.equal(rechazo.motivo, 'filas');
});

test('export: un archivo que salió corto devuelve el resto del presupuesto', () => {
  const ip = direccion();
  const primero = entrar(RODEO.export, ip, cupos, { filasEsperadas: 500 });
  assert.ok(primero.ok);
  primero.saldar(12);
  assert.equal(remaining('export:filas-h', ip, RODEO.export.filasPorHora, HORA_MS), 10_000 - 12);
});

test('toda política tiene un tope por hora y los topes diarios no son menores que los de la hora', () => {
  for (const [nombre, politica] of Object.entries(RODEO)) {
    assert.ok(politica.pedidosPorHora > 0, nombre);
    if (politica.pedidosPorDia !== undefined)
      assert.ok(politica.pedidosPorDia >= politica.pedidosPorHora, nombre);
    if (politica.filasPorDia !== undefined && politica.filasPorHora !== undefined) {
      assert.ok(politica.filasPorDia >= politica.filasPorHora, nombre);
    }
    if (
      politica.paginasProfundasPorDia !== undefined &&
      politica.paginasProfundasPorHora !== undefined
    ) {
      assert.ok(politica.paginasProfundasPorDia >= politica.paginasProfundasPorHora, nombre);
    }
  }
  const ids = Object.values(RODEO).map((politica) => politica.id);
  assert.equal(new Set(ids).size, ids.length, 'los id de contador no se repiten');
  // «lugares» y «lugares-filas» son del mapa: ninguna política los pisa.
  assert.ok(!ids.includes('lugares') && !ids.includes('lugares-filas'));
});

test('los mensajes del 429 están en español, dicen la salida y no prometen lo que no hay', () => {
  for (const motivo of ['pedidos', 'paginas', 'filas']) {
    const texto = mensajeRodeo(motivo);
    assert.match(texto, /plan de DatosBolivia\.com/u);
    assert.match(texto, /\/api\/v1/u);
    assert.doesNotMatch(texto, /rate limit|too many/iu);
  }
});

test('la nota de un archivo cortado en el tope no inventa el total', () => {
  const nota = notaRecorteAbierto('500', '/servicios');
  assert.match(nota, /primeras 500 filas de una selección mayor/u);
  assert.match(nota, /datosbolivia\.com\/servicios/u);
  assert.doesNotMatch(nota, /\d de \d/u);
});

test('la lista de lo que queda libre a propósito trae ruta y razón', () => {
  assert.ok(LIBRE_A_PROPOSITO.length >= 5);
  for (const fila of LIBRE_A_PROPOSITO) {
    assert.ok(fila.ruta.length > 3 && fila.razon.length > 10);
  }
});

test('las rutas llaman a la puerta antes de leer: prensa, bcb, aduana, directorio, familias, export', () => {
  const lee = (ruta) =>
    readFileSync(new URL(`../../src/app/api/${ruta}/route.ts`, import.meta.url), 'utf8');
  const casos = [
    ['prensa', /puerta\(request, RODEO\.prensa[\s\S]*readPressPage\(/u],
    ['bcb', /puerta\(request, RODEO\.bcbCatalogo[\s\S]*searchBcb\(/u],
    ['bcb/serie', /puerta\(request, RODEO\.bcbSerie[\s\S]*readBcbSeries\(codes\)/u],
    ['comercio-exterior/aduana', /puerta\(request, RODEO\.aduana[\s\S]*readTradeViews\(/u],
    [
      'tejido-empresarial/directorio',
      /puerta\(request, RODEO\.directorio[\s\S]*readBusinessDirectory\(/u,
    ],
    ['familias', /puerta\(request, RODEO\.familias[\s\S]*readPlaceFamilies\(/u],
    ['export', /puerta\(request, RODEO\.export[\s\S]*await collect\(/u],
  ];
  for (const [ruta, patron] of casos) assert.match(lee(ruta), patron, ruta);
});

test('export: sin plan lee 501 filas de prensa y lugares, no 60.000', () => {
  const fuente = readFileSync(
    new URL('../../src/app/api/export/route.ts', import.meta.url),
    'utf8',
  );
  assert.match(fuente, /FREE_ROW_CAP \+ 1/u);
  assert.match(fuente, /readCap \?\? 60_000/u);
  assert.match(fuente, /readCap \?\? EXPORT_PLACE_LIMIT/u);
});
