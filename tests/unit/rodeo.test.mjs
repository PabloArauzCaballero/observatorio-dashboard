/*
 * Los topes por dirección de las rutas internas (el rodeo del pago).
 *
 * Correr con: node --test tests/unit/rodeo.test.mjs
 *
 * Se prueba la política (`rodeo-politicas.ts`) y la puerta (`rodeo.ts`) contra
 * los contadores de verdad (`ip-limit.ts`), no contra un doble: `server-only` se
 * sustituye por un módulo vacío, que es lo que hace Next al compilar para el
 * servidor, `@/` apunta a `src/` y la consulta del plan (`cuenta/servidor`, que
 * habla con el núcleo) es un doble que no encuentra suscriptor. Los plazos (el
 * tope diario, la espera real, el barrido) se prueban con el reloj falso de
 * `node:test`. Lo que no se prueba aquí es el cableado de cada ruta (necesita
 * Next y la base): eso lo cubre el tipado del CI y la lectura del código.
 */
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mock, test } from 'node:test';

const SRC = fileURLToPath(new URL('../../src/', import.meta.url));
register(
  'data:text/javascript,' +
    encodeURIComponent(`
import { pathToFileURL } from 'node:url';
const SRC = ${JSON.stringify(SRC)};
export async function resolve(specifier, context, next) {
  if (specifier === 'server-only') return { url: 'data:text/javascript,', shortCircuit: true };
  if (specifier === '@/lib/cuenta/servidor') {
    return {
      url: 'data:text/javascript,export const entitledPlan = async () => null;',
      shortCircuit: true,
    };
  }
  if (specifier.startsWith('@/')) {
    return next(pathToFileURL(SRC + specifier.slice(2) + '.ts').href, context);
  }
  return next(specifier, context);
}`),
);

const { admit, remaining, reserve, waitFor, limpiarVencidas, tamanosDeContadores, MAX_CLAVES_POR_CONTADOR } =
  await import('../../src/lib/ip-limit.ts');
const { puerta, reservarPresupuestoDelMapa } = await import('../../src/lib/rodeo.ts');
const { entrar, esperaLegible, mensajeRodeo, notaRecorteAbierto, DIA_MS, HORA_MS } =
  await import('../../src/lib/rodeo-politicas.ts');
const { RODEO, SIN_IP, SIN_IP_FACTOR, LIBRE_A_PROPOSITO } =
  await import('../../src/lib/rodeo-constantes.ts');

const cupos = { admit, remaining, reserve, waitFor };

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
  // La espera es hasta que venza el primer gasto de la ventana (una hora), no una cifra fija.
  assert.ok(rechazo.retryAfter > 3_000 && rechazo.retryAfter <= 3_600, String(rechazo.retryAfter));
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
  // Se agotó el presupuesto del día: la espera cuenta de un día, no de una hora.
  assert.ok(rechazo.retryAfter > 3_600 && rechazo.retryAfter <= 86_400, String(rechazo.retryAfter));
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

// ---------------------------------------------------------------------------
// Acotar los contadores: muchas direcciones distintas no agrandan la memoria.
// ---------------------------------------------------------------------------

test('contadores: 25.000 direcciones distintas no pasan el tope de claves y no se vuelve O(n)', () => {
  const desde = Date.now();
  for (let i = 0; i < 25_000; i += 1) {
    admit('t-crecimiento', `198.51.${Math.floor(i / 250)}.${i % 250}`, 5, HORA_MS);
    reserve('t-crecimiento-filas', `198.51.${Math.floor(i / 250)}.${i % 250}`, 10, HORA_MS).saldar(10);
  }
  const tamanos = tamanosDeContadores();
  assert.equal(tamanos['pedidos:t-crecimiento'], MAX_CLAVES_POR_CONTADOR);
  assert.equal(tamanos['filas:t-crecimiento-filas'], MAX_CLAVES_POR_CONTADOR);
  // Con el recorrido de todo el mapa por pedido (lo de antes), 50.000 llamadas sobre 10.000
  // claves eran ~5×10^8 pasos; con el descarte de la más antigua son 50.000.
  assert.ok(Date.now() - desde < 5_000, `tardó ${Date.now() - desde} ms`);
});

test('contadores: el tope de claves no suelta a una dirección legítima que sigue pidiendo', () => {
  const legitima = direccion();
  for (let i = 0; i < 3; i += 1) assert.ok(admit('t-legitima', legitima, 3, HORA_MS).ok);
  // Un atacante presenta 15.000 direcciones nuevas; la legítima insiste de vez en cuando.
  for (let i = 0; i < 15_000; i += 1) {
    admit('t-legitima', `192.0.2.${i % 250}-${Math.floor(i / 250)}`, 3, HORA_MS);
    if (i % 500 === 0) assert.equal(admit('t-legitima', legitima, 3, HORA_MS).ok, false, `vuelta ${i}`);
  }
  assert.equal(admit('t-legitima', legitima, 3, HORA_MS).ok, false);
  assert.ok(tamanosDeContadores()['pedidos:t-legitima'] <= MAX_CLAVES_POR_CONTADOR);
});

test('contadores: la política sigue limitando a una dirección con el mapa lleno de otras', () => {
  const ip = direccion();
  for (let i = 0; i < 12_000; i += 1) admit('familias:pedidos-h', `100.64.${Math.floor(i / 250)}.${i % 250}`, 60, HORA_MS);
  const { pasaron, rechazo } = hasta(RODEO.familias, ip);
  assert.equal(pasaron, RODEO.familias.pedidosPorHora);
  assert.equal(rechazo.motivo, 'pedidos');
});

test('contadores: el barrido quita las direcciones vencidas y deja las vigentes (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  try {
    for (let i = 0; i < 50; i += 1) admit('t-barrido', `203.0.113.${100 + i}`, 5, HORA_MS);
    for (let i = 0; i < 50; i += 1) reserve('t-barrido-filas', `203.0.113.${100 + i}`, 7, HORA_MS);
    mock.timers.tick(30 * 60 * 1000);
    admit('t-barrido', '203.0.113.99', 5, HORA_MS);
    mock.timers.tick(31 * 60 * 1000);
    // Las 50 primeras llevan 61 minutos; la que pidió hace 31 sigue vigente.
    const quitadas = limpiarVencidas();
    assert.ok(quitadas >= 100, `quitó ${quitadas}`);
    const tamanos = tamanosDeContadores();
    assert.equal(tamanos['pedidos:t-barrido'], 1);
    assert.equal(tamanos['filas:t-barrido-filas'], 0);
  } finally {
    mock.timers.reset();
  }
});

test('contadores: consultar el saldo de una dirección desconocida no crea una entrada', () => {
  const antes = tamanosDeContadores()['filas:t-consulta'] ?? 0;
  for (let i = 0; i < 500; i += 1) remaining('t-consulta', `10.9.${Math.floor(i / 250)}.${i % 250}`, 100, HORA_MS);
  assert.equal(tamanosDeContadores()['filas:t-consulta'] ?? 0, antes);
});

// ---------------------------------------------------------------------------
// Plazos con reloj falso: el tope diario y la espera real.
// ---------------------------------------------------------------------------

test('export: el tope por día corta lo que el de la hora deja pasar, y se libera al pasar el día (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_100_000_000 });
  try {
    const ip = direccion();
    let admitidos = 0;
    // 40 pedidos por hora son lo que deja la hora; en 4 horas se llega a 150 por día.
    for (let hora = 0; hora < 4; hora += 1) {
      for (let i = 0; i < RODEO.export.pedidosPorHora; i += 1) {
        const entrada = entrar(RODEO.export, ip, cupos, { filasEsperadas: 0 });
        if (!entrada.ok) break;
        entrada.saldar(10);
        admitidos += 1;
      }
      mock.timers.tick(HORA_MS + 1_000);
    }
    assert.equal(admitidos, RODEO.export.pedidosPorDia);
    const rechazo = entrar(RODEO.export, ip, cupos);
    assert.equal(rechazo.ok, false);
    assert.equal(rechazo.motivo, 'pedidos');
    assert.deepEqual(rechazo.limite, { maximo: RODEO.export.pedidosPorDia, ventana: 'dia' });
    // Han pasado cuatro horas y un poco: faltan unas veinte para que venza el primero.
    assert.ok(rechazo.retryAfter > 19 * 3_600 && rechazo.retryAfter < 20 * 3_600, String(rechazo.retryAfter));
    mock.timers.tick(rechazo.retryAfter * 1_000 + 1_000);
    assert.equal(entrar(RODEO.export, ip, cupos).ok, true);
  } finally {
    mock.timers.reset();
  }
});

test('Retry-After de filas es desde el primer gasto de la ventana, no una constante (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_200_000_000 });
  try {
    const ip = direccion();
    const politica = { id: 'p-espera', pedidosPorHora: 100, filasPorHora: 100 };
    const uno = entrar(politica, ip, cupos, { filasEsperadas: 60 });
    uno.saldar(60);
    mock.timers.tick(10 * 60 * 1000);
    const dos = entrar(politica, ip, cupos, { filasEsperadas: 40 });
    dos.saldar(40);
    mock.timers.tick(5 * 60 * 1000);
    // Presupuesto agotado (100 de 100). Para 30 filas hace falta que venza el primer gasto (60):
    // fue hace 15 minutos, así que faltan 45.
    const rechazo = entrar(politica, ip, cupos, { filasEsperadas: 30 });
    assert.equal(rechazo.ok, false);
    assert.equal(rechazo.motivo, 'filas');
    assert.equal(rechazo.retryAfter, 45 * 60);
    // Para 100 filas hace falta que venza todo: el segundo gasto fue hace 5 minutos.
    const todo = entrar(politica, ip, cupos, { filasEsperadas: 100 });
    assert.equal(todo.retryAfter, 55 * 60);
    // Y al esperar lo dicho, entra.
    mock.timers.tick(45 * 60 * 1000 + 1_000);
    assert.equal(entrar(politica, ip, cupos, { filasEsperadas: 30 }).ok, true);
  } finally {
    mock.timers.reset();
  }
});

test('con la hora y el día agotados, la espera es la del día', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_300_000_000 });
  try {
    const ip = direccion();
    const politica = { id: 'p-doble', pedidosPorHora: 1000, filasPorHora: 100, filasPorDia: 100 };
    entrar(politica, ip, cupos, { filasEsperadas: 100 }).saldar(100);
    mock.timers.tick(20 * 60 * 1000);
    const rechazo = entrar(politica, ip, cupos, { filasEsperadas: 10 });
    assert.equal(rechazo.ok, false);
    // La hora libera en 40 minutos, el día en 23 h 40 min: volver a los 40 sería otro 429.
    assert.equal(rechazo.retryAfter, 24 * 3_600 - 20 * 60);
    assert.deepEqual(rechazo.limite, { maximo: 100, ventana: 'dia' });
  } finally {
    mock.timers.reset();
  }
});

test('el mensaje del 429 dice cuánto esperar en minutos u horas y de cuánto es el tope', () => {
  assert.equal(esperaLegible(30), 'menos de un minuto');
  assert.equal(esperaLegible(600), '10 minutos');
  assert.equal(esperaLegible(3_000), '50 minutos');
  assert.equal(esperaLegible(7_200), '2 horas');
  assert.equal(esperaLegible(86_400), '24 horas');
  const pedidos = mensajeRodeo('pedidos', 600, { maximo: 900, ventana: 'hora' });
  assert.match(pedidos, /10 minutos/u);
  assert.match(pedidos, /900 por hora/u);
  assert.doesNotMatch(pedidos, /unos minutos/u);
  const dia = mensajeRodeo('filas', 20 * 3_600, { maximo: 1_000_000, ventana: 'dia' });
  assert.match(dia, /20 horas/u);
  assert.match(dia, /por día/u);
});

// ---------------------------------------------------------------------------
// Un rechazo no cuenta como pedido.
// ---------------------------------------------------------------------------

test('un pedido rechazado por páginas profundas no queda anotado como pedido', () => {
  const ip = direccion();
  const politica = { id: 'p-revertir', pedidosPorHora: 3, paginasProfundasPorHora: 1 };
  assert.ok(entrar(politica, ip, cupos, { profunda: true }).ok);
  for (let i = 0; i < 5; i += 1) {
    const rechazo = entrar(politica, ip, cupos, { profunda: true });
    assert.equal(rechazo.ok, false);
    assert.equal(rechazo.motivo, 'paginas');
  }
  // Sin revertir, los cinco rechazos habrían gastado los pedidos que quedan.
  assert.ok(entrar(politica, ip, cupos).ok);
  assert.ok(entrar(politica, ip, cupos).ok);
  assert.equal(entrar(politica, ip, cupos).motivo, 'pedidos');
});

test('un pedido rechazado por filas deshace el pedido y la página anotados', () => {
  const ip = direccion();
  const politica = { id: 'p-revertir-filas', pedidosPorHora: 2, paginasProfundasPorHora: 2, filasPorHora: 50 };
  assert.equal(entrar(politica, ip, cupos, { profunda: true, filasEsperadas: 60 }).ok, false);
  assert.equal(entrar(politica, ip, cupos, { profunda: true, filasEsperadas: 60 }).ok, false);
  assert.ok(entrar(politica, ip, cupos, { profunda: true, filasEsperadas: 10 }).ok);
  assert.ok(entrar(politica, ip, cupos, { profunda: true, filasEsperadas: 10 }).ok);
  assert.equal(entrar(politica, ip, cupos, { profunda: true, filasEsperadas: 10 }).motivo, 'pedidos');
});

// ---------------------------------------------------------------------------
// Aduana: presupuesto de filas calibrado sobre lo que carga el panel.
// ---------------------------------------------------------------------------

test('aduana: una hora de exploración muy intensa (cota alta del panel) no se topa con nada', () => {
  const ip = direccion();
  // Un cambio de filtro con la ficha de país abierta, en la cota alta de lo que pide cada vista:
  // explorador 392, mapa de crecimiento 2×300, ficha 40+31+300+300.
  const cambio = [392, 300, 300, 40, 31, 300, 300];
  for (let cambioDeFiltro = 0; cambioDeFiltro < 100; cambioDeFiltro += 1) {
    for (const filas of cambio) {
      const entrada = entrar(RODEO.aduana, ip, cupos, { filasEsperadas: filas });
      assert.ok(entrada.ok, `cambio ${cambioDeFiltro + 1}: el panel no debía toparse`);
      entrada.saldar(filas);
    }
  }
});

test('aduana: volcar con seis vistas de 300 filas por pedido se frena por filas mucho antes que por ritmo', () => {
  const ip = direccion();
  const { pasaron, rechazo } = hasta(RODEO.aduana, ip, { filasEsperadas: 1_800 });
  assert.equal(rechazo.motivo, 'filas');
  assert.equal(pasaron, Math.floor(RODEO.aduana.filasPorHora / 1_800));
  assert.ok(pasaron < RODEO.aduana.pedidosPorHora / 5, `pasaron ${pasaron} de ${RODEO.aduana.pedidosPorHora}`);
  // Lo que se lleva por hora: ~300.000 celdas, no los ~3.200.000 que dejaba el ritmo solo.
  assert.ok(pasaron * 1_800 <= RODEO.aduana.filasPorHora);
  assert.ok(RODEO.aduana.pedidosPorHora * 1_800 > 10 * RODEO.aduana.filasPorHora);
});

test('aduana: el tope diario de filas corta a quien reparte el volcado en varias horas (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_400_000_000 });
  try {
    const ip = direccion();
    let filas = 0;
    let rechazo = null;
    for (let hora = 0; hora < 24 && !rechazo; hora += 1) {
      for (let i = 0; i < 1_000; i += 1) {
        const entrada = entrar(RODEO.aduana, ip, cupos, { filasEsperadas: 1_800 });
        if (!entrada.ok) {
          rechazo = hora >= 3 ? entrada : rechazo;
          break;
        }
        entrada.saldar(1_800);
        filas += 1_800;
      }
      if (!rechazo) mock.timers.tick(HORA_MS + 1_000);
    }
    assert.ok(filas <= RODEO.aduana.filasPorDia, `sirvió ${filas}`);
    assert.ok(rechazo, 'el día termina rechazando');
    assert.equal(rechazo.motivo, 'filas');
    assert.equal(rechazo.limite.ventana, 'dia');
  } finally {
    mock.timers.reset();
  }
});

// ---------------------------------------------------------------------------
// La puerta (rodeo.ts): suscriptor, 429 legible, export y presupuesto del mapa.
// ---------------------------------------------------------------------------

process.env.PROXY_SALTOS = '1';
const pedido = (ip, cabeceras = {}) =>
  new Request('https://datosbolivia.test/api/familias', {
    headers: { 'x-forwarded-for': ip, ...cabeceras },
  });
const suscriptor = { plan: { code: 'analista' }, customer: { accountId: 'cuenta-de-prueba' } };

test('puerta: quien tiene un plan vigente pasa sin gastar nada del cupo de su dirección', async () => {
  const ip = direccion();
  for (let i = 0; i < RODEO.familias.pedidosPorHora * 3; i += 1) {
    const puertaAbierta = await puerta(pedido(ip), RODEO.familias, { suscriptor });
    assert.equal(puertaAbierta.ok, true);
    assert.equal(puertaAbierta.suscriptor, suscriptor);
  }
  // La dirección sigue con el cupo entero: el suscriptor no contó.
  for (let i = 0; i < RODEO.familias.pedidosPorHora; i += 1) {
    assert.equal((await puerta(pedido(ip), RODEO.familias, { suscriptor: null })).ok, true);
  }
  assert.equal((await puerta(pedido(ip), RODEO.familias, { suscriptor: null })).ok, false);
});

test('puerta: sin plan el 429 es JSON con Retry-After real y el motivo; como enlace de descarga, texto plano', async () => {
  const ip = direccion();
  for (let i = 0; i < RODEO.familias.pedidosPorHora; i += 1) {
    await puerta(pedido(ip), RODEO.familias, { suscriptor: null });
  }
  const json = await puerta(pedido(ip), RODEO.familias, { suscriptor: null });
  assert.equal(json.ok, false);
  assert.equal(json.response.status, 429);
  const espera = Number(json.response.headers.get('retry-after'));
  assert.ok(espera >= 1 && espera <= 3_600);
  assert.equal(json.response.headers.get('cache-control'), 'no-store');
  const cuerpo = await json.response.json();
  assert.equal(cuerpo.motivo, 'pedidos');
  assert.equal(cuerpo.reintentarEnSegundos, espera);
  assert.deepEqual(cuerpo.limite, { maximo: RODEO.familias.pedidosPorHora, ventana: 'hora' });
  assert.match(cuerpo.error, /minutos/u);
  // Quien abre /api/export como enlace ve el texto, no un objeto JSON.
  const enlace = await puerta(pedido(ip, { accept: 'text/html,application/xhtml+xml' }), RODEO.familias, { suscriptor: null });
  assert.equal(enlace.ok, false);
  assert.match(enlace.response.headers.get('content-type'), /^text\/plain/u);
  assert.match(await enlace.response.text(), /Demasiadas consultas/u);
});

test('export: un conjunto chico no reserva 500 filas, uno de prensa o lugares sí', async () => {
  const ip = direccion();
  const politica = { id: 'p-export-chico', pedidosPorHora: 100, filasPorHora: 800 };
  // Quedan 300 filas: un conjunto de pocas filas (reserva 0) pasa; uno de 500 reservadas, no.
  entrar(politica, ip, cupos, { filasEsperadas: 500 }).saldar(500);
  const chico = entrar(politica, ip, cupos, { filasEsperadas: 0 });
  assert.equal(chico.ok, true);
  chico.saldar(40);
  assert.equal(remaining('p-export-chico:filas-h', ip, 800, HORA_MS), 260);
  assert.equal(entrar(politica, ip, cupos, { filasEsperadas: 500 }).ok, false);
});

test('export: un conjunto que reservó cero anota al final lo que sirvió', () => {
  const ip = direccion();
  const politica = { id: 'p-export-cero', pedidosPorHora: 100, filasPorHora: 1_000 };
  for (let i = 0; i < 2; i += 1) entrar(politica, ip, cupos, { filasEsperadas: 0 }).saldar(500);
  assert.equal(entrar(politica, ip, cupos, { filasEsperadas: 0 }).ok, false);
});

test('export de lugares: descuenta del presupuesto del mapa, y sin saldo da 429 con espera real', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_500_000_000 });
  try {
    const ip = direccion();
    const abrir = async () => {
      const gate = await puerta(pedido(ip), RODEO.export, { suscriptor: null, filasEsperadas: 500 });
      assert.equal(gate.ok, true);
      return gate;
    };
    // El mapa (otra ruta) ya se llevó 19.200 lugares de los 20.000 de la hora.
    reserve('lugares-filas', ip, 19_200, HORA_MS).saldar(19_200);
    mock.timers.tick(20 * 60 * 1000);
    // Un export de lugares que sirve 120 filas descuenta 120 del mismo presupuesto.
    const primero = await abrir();
    const mapa = reservarPresupuestoDelMapa(pedido(ip), primero);
    assert.equal(mapa.ok, true);
    mapa.saldar(120);
    primero.saldar(120);
    assert.equal(remaining('lugares-filas', ip, 20_000, HORA_MS), 20_000 - 19_200 - 120);
    // Quedan 680: otro export reserva 500 y deja 180; el siguiente ya no cabe.
    const segundo = await abrir();
    const dos = reservarPresupuestoDelMapa(pedido(ip), segundo);
    assert.equal(dos.ok, true);
    dos.saldar(500);
    segundo.saldar(500);
    const tercero = await abrir();
    const tres = reservarPresupuestoDelMapa(pedido(ip), tercero);
    assert.equal(tres.ok, false);
    assert.equal(tres.response.status, 429);
    // Lo que el mapa gastó primero venció a los 60 minutos de 19.200: faltan 40.
    const espera = Number(tres.response.headers.get('retry-after'));
    assert.equal(espera, 40 * 60);
    const cuerpo = await tres.response.json();
    assert.equal(cuerpo.motivo, 'filas');
    assert.match(cuerpo.error, /40 minutos/u);
    // El rechazo no deja pedido anotado en el contador de la ruta ni filas reservadas.
    assert.equal(remaining('export:filas-h', ip, RODEO.export.filasPorHora, HORA_MS), RODEO.export.filasPorHora - 620);
    // Al vencer el gasto del mapa, vuelve a caber.
    mock.timers.tick(espera * 1_000 + 1_000);
    const cuarto = await abrir();
    assert.equal(reservarPresupuestoDelMapa(pedido(ip), cuarto).ok, true);
  } finally {
    mock.timers.reset();
  }
});
