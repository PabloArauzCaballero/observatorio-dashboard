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
      url: 'data:text/javascript,export const entitledPlan = async () => null; export const recordUsage = () => undefined;',
      shortCircuit: true,
    };
  }
  // La lectura de la base (route de lugares): un doble que sirve tantos lugares como pida el tope.
  if (specifier === '@/lib/places') {
    return {
      url: 'data:text/javascript,export const readPlaces = async (c, f, limite) => ({ places: Array.from({ length: Math.min(limite, 5000) }, (_, i) => ({ i })), total: 99999 });',
      shortCircuit: true,
    };
  }
  if (specifier.startsWith('@/')) {
    return next(pathToFileURL(SRC + specifier.slice(2) + '.ts').href, context);
  }
  // Los relativos sin extensión (ip-limit.ts importa './client-address', de #25), como lo hace Next.
  if (/^\\.\\.?\\//u.test(specifier) && !/\\.[a-z]+$/u.test(specifier) && context.parentURL) {
    return next(new URL(specifier + '.ts', context.parentURL).href, context);
  }
  return next(specifier, context);
}`),
);

const {
  admit,
  remaining,
  reserve,
  waitFor,
  limpiarVencidas,
  tamanosDeContadores,
  MAX_CLAVES_POR_CONTADOR,
  MAX_LARGO_CLAVE,
  CUOTA_POR_PREFIJO,
  CUBOS_DE_DESBORDE,
  ESCALA_DESBORDE,
  ESCALA_DESBORDE_FILAS,
  CONTADORES_CON_DESBORDE_AMPLIADO,
  ESCALA_PREFIJO,
  claveCompuesta,
  prefijoDe,
} = await import('../../src/lib/ip-limit.ts');
const { puerta, puertaDeExport, reservarPresupuestoDelMapa } = await import('../../src/lib/rodeo.ts');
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

const llenar = (nombre, cuantas, maximo = 1) => {
  for (let i = 0; i < cuantas; i += 1) {
    assert.ok(admit(nombre, `172.16.${Math.floor(i / 250)}.${i % 250}`, maximo, HORA_MS).ok);
  }
};

test('contadores: con el mapa lleno de direcciones en su límite, la bloqueada SIGUE bloqueada y las nuevas caen en cubos de desborde acotados', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_600_000_000 });
  try {
    // Diez mil direcciones activas, cada una en su límite (1 de 1): nadie se puede desalojar.
    llenar('t-lleno', MAX_CLAVES_POR_CONTADOR);
    assert.equal(admit('t-lleno', '172.16.0.0', 1, HORA_MS).ok, false, 'la bloqueada sigue bloqueada');
    // Quien rota direcciones (cada una de un /24 distinto) no obtiene un cupo entero cada vez:
    // van a los cubos de desborde, cuyo total es un múltiplo pequeño del límite individual.
    let admitidas = 0;
    let rechazadas = 0;
    for (let i = 0; i < 9_000; i += 1) {
      const resultado = admit('t-lleno', `198.${18 + Math.floor(i / 250 / 250)}.${Math.floor(i / 250) % 250}.${i % 250}`, 1, HORA_MS);
      if (resultado.ok) admitidas += 1;
      else {
        rechazadas += 1;
        assert.ok(resultado.retryAfter >= 1 && resultado.retryAfter <= 3_600);
      }
    }
    assert.ok(rechazadas > 0, 'falla cerrado: el desborde también se agota');
    assert.ok(admitidas <= CUBOS_DE_DESBORDE * ESCALA_DESBORDE, `admitió ${admitidas}`);
    assert.ok(admitidas >= 1);
    // Reparto: los 9.000 recién llegados se repartieron entre todos los cubos (el hash lleva una
    // sal aleatoria por proceso), y la memoria no pasó del tope más los cubos.
    const cubos = tamanosDeContadores()['pedidos:t-lleno'] - MAX_CLAVES_POR_CONTADOR;
    assert.equal(cubos, CUBOS_DE_DESBORDE);
    // Las bloqueadas siguen bloqueadas tras toda esa rotación.
    assert.equal(admit('t-lleno', '172.16.0.1', 1, HORA_MS).ok, false);
    assert.equal(admit('t-lleno', '172.16.0.0', 1, HORA_MS).ok, false);
    // Al vencer la ventana se barren las vencidas y una dirección nueva vuelve a tener su cupo.
    mock.timers.tick(HORA_MS + 2_000);
    assert.equal(admit('t-lleno', '203.0.113.210', 1, HORA_MS).ok, true);
    assert.equal(admit('t-lleno', '203.0.114.211', 1, HORA_MS).ok, true);
    assert.ok(tamanosDeContadores()['pedidos:t-lleno'] < MAX_CLAVES_POR_CONTADOR);
  } finally {
    mock.timers.reset();
  }
});

test('contadores: el desborde total es un múltiplo pequeño y documentado del límite de una dirección', () => {
  assert.ok(CUBOS_DE_DESBORDE * ESCALA_DESBORDE <= 8);
  assert.ok(ESCALA_DESBORDE_FILAS >= ESCALA_DESBORDE && CUBOS_DE_DESBORDE * ESCALA_DESBORDE_FILAS <= 32);
  assert.ok(ESCALA_PREFIJO >= 1 && ESCALA_PREFIJO <= 2);
});

test('contadores: las identidades que no son direcciones no reciben presupuesto ampliado en el desborde (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_620_000_000 });
  try {
    // Diez mil correos activos, cada uno en su límite (5 de 5).
    for (let i = 0; i < MAX_CLAVES_POR_CONTADOR; i += 1) {
      for (let k = 0; k < 5; k += 1) assert.ok(admit('t-correos', `persona${i}@ejemplo.bo`, 5, HORA_MS).ok);
    }
    // Quien presenta correos nuevos solo obtiene el límite individual por cubo: 8 cubos × 5.
    let admitidos = 0;
    for (let i = 0; i < 2_000; i += 1) if (admit('t-correos', `nuevo${i}@ejemplo.bo`, 5, HORA_MS).ok) admitidos += 1;
    assert.ok(admitidos <= CUBOS_DE_DESBORDE * 5, `admitió ${admitidos}`);
    assert.equal(admit('t-correos', 'persona0@ejemplo.bo', 5, HORA_MS).ok, false);
  } finally {
    mock.timers.reset();
  }
});

test('contadores: 5.000 direcciones de un mismo /64 con límite 10 admiten EXACTAMENTE 10 y los demás /64 no se afectan (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_650_000_000 });
  try {
    // Medio mapa de otras redes, activas y con pocos pedidos.
    llenar('t-prefijo', 5_000, 3);
    const antes = tamanosDeContadores()['pedidos:t-prefijo'];
    // Quien controla un /64 rota 5.000 direcciones, una vez cada una, con límite 10.
    let admitidas = 0;
    for (let i = 0; i < 5_000; i += 1) {
      if (admit('t-prefijo-64', `2001:db8:abcd:12::${i.toString(16)}`, 10, HORA_MS).ok) admitidas += 1;
    }
    assert.equal(admitidas, 10, 'el /64 es la identidad del cupo de ritmo');
    // Y la memoria: UNA sola entrada para el /64, no 5.000.
    assert.equal(tamanosDeContadores()['pedidos:t-prefijo-64'], 1);
    // Con las direcciones escritas de otras formas del mismo /64 pasa lo mismo (mayúsculas, ceros, otra cola).
    for (const igual of ['2001:DB8:abcd:0012:ffff:0:0:2', '2001:db8:abcd:12:1:2:3:4', '2001:db8:abcd:12::']) {
      assert.equal(admit('t-prefijo-64', igual, 10, HORA_MS).ok, false, igual);
    }
    // Otro /64 y una IPv4 no se afectan: cada uno tiene su cupo completo, y su propio tope.
    for (const otra of ['2001:db8:abcd:13::1', '2001:db8:9999:1::5', '203.0.113.7', '203.0.113.8']) {
      for (let i = 0; i < 10; i += 1) assert.equal(admit('t-prefijo-64', otra, 10, HORA_MS).ok, true, `${otra} pedido ${i + 1}`);
      assert.equal(admit('t-prefijo-64', otra, 10, HORA_MS).ok, false, `${otra} tope propio`);
    }
    // Las IPv4 siguen por dirección: dos direcciones de un mismo /24 NO comparten cupo.
    assert.equal(admit('t-prefijo-64', '203.0.113.9', 10, HORA_MS).ok, true);
    // El contador del otro nombre, con 5.000 direcciones de otras redes, no se tocó.
    assert.equal(tamanosDeContadores()['pedidos:t-prefijo'], antes);
  } finally {
    mock.timers.reset();
  }
});

test('contadores: IPv6 con cola IPv4 punteada se reduce al /64 y la IPv4 mapeada en hexadecimal no comparte clave con ::1 (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_657_000_000 });
  try {
    // 3.000 direcciones de UN /64 escritas con cola punteada, limite 10: admiten exactamente 10 y 1 entrada.
    let admitidas = 0;
    for (let i = 0; i < 3_000; i += 1) {
      if (admit('t-cola-punteada', `2001:db8:1:2::${i % 250}.${Math.floor(i / 250)}.7.${i % 200}`, 10, HORA_MS).ok) admitidas += 1;
    }
    assert.equal(admitidas, 10, 'la cola punteada no escapa a la regla del /64');
    assert.equal(tamanosDeContadores()['pedidos:t-cola-punteada'], 1);
    // Mezclada con la forma hexadecimal del mismo /64, es el mismo cupo.
    assert.equal(admit('t-cola-punteada', '2001:db8:1:2:dead:beef:0:1', 10, HORA_MS).ok, false);

    // 300 IPv4 distintas escritas como mapeadas en hexadecimal: cada una es una IPv4 con su cupo, no un solo /64 «::».
    for (let i = 0; i < 300; i += 1) {
      const ip = `::ffff:6401:${(i + 1).toString(16)}`;
      for (let veces = 0; veces < 10; veces += 1) assert.equal(admit('t-mapeada-hex', ip, 10, HORA_MS).ok, true, `${ip} pedido ${veces + 1}`);
      assert.equal(admit('t-mapeada-hex', ip, 10, HORA_MS).ok, false, `${ip} su propio tope`);
    }
    // Y ::1 (la propia maquina, si un proxy la escribe) conserva el suyo entero.
    for (let veces = 0; veces < 10; veces += 1) assert.equal(admit('t-mapeada-hex', '::1', 10, HORA_MS).ok, true);
  } finally {
    mock.timers.reset();
  }
});

test('contadores de filas: un /64 comparte UN presupuesto de filas, también al rotar direcciones (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_655_000_000 });
  try {
    // Presupuesto de 100 filas por hora; quien rota 5.000 direcciones del /64 pide 10 cada vez.
    let servidas = 0;
    for (let i = 0; i < 5_000; i += 1) {
      const ip = `2001:db8:abcd:12::${i.toString(16)}`;
      const quedan = remaining('t-filas-64', ip, 100, HORA_MS);
      const pide = Math.min(10, quedan);
      if (pide <= 0) continue;
      reserve('t-filas-64', ip, pide, HORA_MS).saldar(pide);
      servidas += pide;
    }
    assert.equal(servidas, 100, 'el /64 entero se lleva un solo presupuesto');
    assert.equal(tamanosDeContadores()['filas:t-filas-64'], 1);
    // Otro /64 conserva el suyo entero.
    assert.equal(remaining('t-filas-64', '2001:db8:abcd:13::1', 100, HORA_MS), 100);
    // Y la espera la mide el mismo contador del /64, no una dirección «nueva».
    assert.ok(waitFor('t-filas-64', '2001:db8:abcd:12::dead', 100, HORA_MS, 1) >= 1);
    // Pasada la ventana el /64 recupera su presupuesto.
    mock.timers.tick(HORA_MS + 1_000);
    assert.equal(remaining('t-filas-64', '2001:db8:abcd:12::beef', 100, HORA_MS), 100);
  } finally {
    mock.timers.reset();
  }
});

test('contadores: una LAN legítima detrás de un /64 comparte el cupo (costo documentado), la IPv4 mapeada cuenta como IPv4 (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_656_000_000 });
  try {
    // Tres equipos de la misma LAN IPv6 (mismo /64): el cupo de 3 es de todos juntos.
    const equipos = ['2001:db8:5:5::10', '2001:db8:5:5::11', '2001:db8:5:5::12'];
    for (const ip of equipos) assert.equal(admit('t-lan', ip, 3, HORA_MS).ok, true);
    for (const ip of equipos) assert.equal(admit('t-lan', ip, 3, HORA_MS).ok, false);
    // IPv4 mapeada en IPv6: se trata como la IPv4 (por dirección), no como un /64 del prefijo ::ffff:0:0.
    assert.equal(admit('t-lan', '::ffff:203.0.113.20', 1, HORA_MS).ok, true);
    assert.equal(admit('t-lan', '::ffff:203.0.113.21', 1, HORA_MS).ok, true);
    assert.equal(admit('t-lan', '::ffff:203.0.113.20', 1, HORA_MS).ok, false);
    // Las identidades que no son direcciones (hash de correo, 'sin-ip') no cambian de clave.
    const hash = claveCompuesta('a@ejemplo.bo');
    assert.equal(admit('t-lan', hash, 1, HORA_MS).ok, true);
    assert.equal(admit('t-lan', hash, 1, HORA_MS).ok, false);
    assert.equal(admit('t-lan', 'sin-ip', 1, HORA_MS).ok, true);
  } finally {
    mock.timers.reset();
  }
});

test('contadores: con el mapa lleno, 5.000 direcciones de un /64 no desplazan a nadie ni se salen del cupo del /64 (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_657_000_000 });
  try {
    llenar('t-prefijo-lleno', MAX_CLAVES_POR_CONTADOR - 1, 3);
    let admitidas = 0;
    for (let i = 0; i < 5_000; i += 1) {
      if (admit('t-prefijo-lleno', `2001:db8:abcd:12::${i.toString(16)}`, 3, HORA_MS).ok) admitidas += 1;
    }
    assert.equal(admitidas, 3);
    assert.ok(tamanosDeContadores()['pedidos:t-prefijo-lleno'] <= MAX_CLAVES_POR_CONTADOR);
    // Un cliente de otra red entra con su cupo completo.
    for (let i = 0; i < 3; i += 1) assert.equal(admit('t-prefijo-lleno', '2001:db8:9999:1::5', 3, HORA_MS).ok, true);
  } finally {
    mock.timers.reset();
  }
});

test('contadores: tras vencer la ventana, el /64 recupera su cupo y sigue siendo una sola entrada (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_660_000_000 });
  try {
    for (let i = 0; i < 300; i += 1) admit('t-prefijo-vence', `2001:db8:1:2::${i.toString(16)}`, 3, HORA_MS);
    mock.timers.tick(HORA_MS + 1_000);
    const nueva = '2001:db8:1:2::ffff';
    for (let i = 0; i < 3; i += 1) assert.equal(admit('t-prefijo-vence', nueva, 3, HORA_MS).ok, true);
    assert.equal(admit('t-prefijo-vence', nueva, 3, HORA_MS).ok, false);
    assert.equal(tamanosDeContadores()['pedidos:t-prefijo-vence'], 1);
  } finally {
    mock.timers.reset();
  }
});

test('contadores: el prefijo de red agrupa IPv4 por /24 e IPv6 por /64 y no inventa prefijos', () => {
  assert.ok(CUOTA_POR_PREFIJO >= 256, 'la cuota por prefijo no baja de los hosts de un /24 (nunca se activa con direcciones reales)');
  assert.equal(prefijoDe('203.0.113.7'), '4:203.0.113');
  assert.equal(prefijoDe('203.0.113.200'), '4:203.0.113');
  assert.equal(prefijoDe('::ffff:203.0.113.9'), '4:203.0.113');
  assert.equal(prefijoDe('2001:db8:abcd:12::1'), prefijoDe('2001:DB8:abcd:0012:ffff:0:0:2'));
  assert.notEqual(prefijoDe('2001:db8:abcd:12::1'), prefijoDe('2001:db8:abcd:13::1'));
  assert.equal(prefijoDe('::1'), '6:0:0:0:0');
  // Cola IPv4 punteada que no es ::ffff: son los dos ultimos grupos: el prefijo es el /64.
  assert.equal(prefijoDe('2001:db8:1:2::1.2.3.4'), prefijoDe('2001:db8:1:2::ffff:1'));
  assert.equal(prefijoDe('2001:db8:1:2::1.2.3.4'), '6:2001:db8:1:2');
  assert.equal(prefijoDe('2001:db8:1:2:3:4:1.2.3.4'), '6:2001:db8:1:2');
  // IPv4 mapeada escrita en hexadecimal: 6401:1 es 100.1.0.1, no el prefijo ::/64.
  assert.equal(prefijoDe('::ffff:6401:1'), '4:100.1.0');
  assert.equal(prefijoDe('::FFFF:6401:1'), prefijoDe('::ffff:100.1.0.1'));
  assert.equal(prefijoDe('0:0:0:0:0:ffff:cb00:7109'), '4:203.0.113');
  assert.notEqual(prefijoDe('::ffff:6401:1'), prefijoDe('::1'));
  for (const noEs of ['sin-ip', 'correo@ejemplo.bo', '1.2.3', '1:2:3', 'zzzz::1', '~d:3', '1::2::3', '2001:db8::1.2.3.300', '2001:db8::1.2.3']) {
    assert.equal(prefijoDe(noEs), null, noEs);
  }
});

test('contadores: con el mapa lleno de direcciones con pocos pedidos, la navegación normal no se frena', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_700_000_000 });
  try {
    // Diez mil direcciones con un pedido de cinco posibles: ninguna está en su límite.
    llenar('t-normal', MAX_CLAVES_POR_CONTADOR, 5);
    const lectora = direccion();
    for (let i = 0; i < 5; i += 1) assert.equal(admit('t-normal', lectora, 5, HORA_MS).ok, true, `pedido ${i + 1}`);
    assert.equal(admit('t-normal', lectora, 5, HORA_MS).ok, false, 'su propio tope sigue valiendo');
    // Otra lectora nueva tampoco comparte nada con la primera.
    const otra = direccion();
    for (let i = 0; i < 5; i += 1) assert.equal(admit('t-normal', otra, 5, HORA_MS).ok, true);
    assert.ok(tamanosDeContadores()['pedidos:t-normal'] <= MAX_CLAVES_POR_CONTADOR);
  } finally {
    mock.timers.reset();
  }
});

test('contadores de filas: con el mapa lleno de direcciones agotadas, las nuevas caen en cubos de desborde con presupuesto acotado', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_800_000_000 });
  try {
    for (let i = 0; i < MAX_CLAVES_POR_CONTADOR; i += 1) {
      const ip = `172.20.${Math.floor(i / 250)}.${i % 250}`;
      assert.equal(remaining('t-filas-lleno', ip, 10, HORA_MS), 10);
      reserve('t-filas-lleno', ip, 10, HORA_MS).saldar(10);
    }
    assert.equal(remaining('t-filas-lleno', '172.20.0.0', 10, HORA_MS), 0, 'la agotada sigue agotada');
    // Una dirección nueva tiene el presupuesto de su cubo (mayor que el individual, finito).
    const nuevo = remaining('t-filas-lleno', '203.0.113.231', 10, HORA_MS);
    // 't-filas-lleno' NO está en la lista de desborde ampliado: escala 1 por cubo.
    assert.equal(CONTADORES_CON_DESBORDE_AMPLIADO.has('t-filas-lleno'), false);
    assert.equal(nuevo, 10 * ESCALA_DESBORDE);
    assert.ok(CUBOS_DE_DESBORDE * ESCALA_DESBORDE_FILAS <= 32, 'el total del desborde de lecturas está documentado: 32');
    // Gastado el cubo, quien cae en él se queda sin nada: falla cerrado.
    reserve('t-filas-lleno', '203.0.113.231', nuevo, HORA_MS).saldar(nuevo);
    assert.equal(remaining('t-filas-lleno', '203.0.113.231', 10, HORA_MS), 0);
    assert.ok(tamanosDeContadores()['filas:t-filas-lleno'] <= MAX_CLAVES_POR_CONTADOR + CUBOS_DE_DESBORDE);
  } finally {
    mock.timers.reset();
  }
});

test('contadores: una clave larguísima se recorta y no pesa más que el tope', () => {
  const base = 'x'.repeat(MAX_LARGO_CLAVE);
  assert.equal(admit('t-larga', `${base}-a${'y'.repeat(20_000)}`, 1, HORA_MS).ok, true);
  // Comparte los primeros 64 caracteres: no es una dirección distinta, es la misma clave recortada.
  assert.equal(admit('t-larga', `${base}-b`, 1, HORA_MS).ok, false);
  assert.equal(tamanosDeContadores()['pedidos:t-larga'], 1);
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

const CONJUNTOS_DE_EXPORT = [
  'series',
  'macro',
  'panel',
  'filings',
  'prensa',
  'temas',
  'lugares',
  'mundo',
  'transporte-terrestre',
];

test('export: ningún conjunto reserva cero filas para quien no tiene plan, y lo anotado nunca pasa de lo reservado', async () => {
  for (const conjunto of CONJUNTOS_DE_EXPORT) {
    const ip = direccion();
    const antes = remaining('export:filas-h', ip, RODEO.export.filasPorHora, HORA_MS);
    const abierta = await puertaDeExport(pedido(ip), null, conjunto);
    assert.equal(abierta.ok, true, conjunto);
    assert.equal(abierta.tope, 500, conjunto);
    assert.equal(abierta.reducido, false, conjunto);
    // Reservó antes de leer: el presupuesto ya bajó, aunque todavía no se haya servido nada.
    assert.equal(
      remaining('export:filas-h', ip, RODEO.export.filasPorHora, HORA_MS),
      antes - 500,
      `${conjunto} reserva 500 antes de leer`,
    );
    // Una cuenta que dijera haber servido más de lo reservado queda recortada a lo reservado.
    abierta.saldar(60_000);
    assert.equal(remaining('export:filas-h', ip, RODEO.export.filasPorHora, HORA_MS), antes - 500, conjunto);
    // Y lo servido de menos devuelve la diferencia.
    const otra = await puertaDeExport(pedido(ip), null, conjunto);
    otra.saldar(40);
    assert.equal(remaining('export:filas-h', ip, RODEO.export.filasPorHora, HORA_MS), antes - 540, conjunto);
  }
});

test('export: repetir la descarga de un conjunto chico gasta presupuesto hasta agotarlo', async () => {
  const ip = direccion();
  let descargas = 0;
  for (; descargas < 100; descargas += 1) {
    const abierta = await puertaDeExport(pedido(ip), null, 'macro');
    if (!abierta.ok) break;
    abierta.saldar(12);
  }
  // 40 pedidos por hora: el tope por pedidos llega antes que el de filas, y sirviendo 12 filas
  // cada vez el presupuesto de filas se anota por lo servido, no por 0.
  assert.equal(descargas, RODEO.export.pedidosPorHora);
  assert.equal(
    remaining('export:filas-h', ip, RODEO.export.filasPorHora, HORA_MS),
    RODEO.export.filasPorHora - 12 * RODEO.export.pedidosPorHora,
  );
});

test('export: con menos presupuesto que 500 se sirve lo que queda, con aviso; sin nada, 429', async () => {
  const ip = direccion();
  // Quedan 300 de las 10.000 filas de la hora.
  remaining('export:filas-h', ip, RODEO.export.filasPorHora, HORA_MS);
  reserve('export:filas-h', ip, 9_700, HORA_MS).saldar(9_700);
  const corta = await puertaDeExport(pedido(ip), null, 'series');
  assert.equal(corta.ok, true);
  assert.equal(corta.tope, 300);
  assert.equal(corta.reducido, true);
  corta.saldar(300);
  assert.equal(remaining('export:filas-h', ip, RODEO.export.filasPorHora, HORA_MS), 0);
  const nada = await puertaDeExport(pedido(ip), null, 'series');
  assert.equal(nada.ok, false);
  assert.equal(nada.response.status, 429);
  assert.ok(Number(nada.response.headers.get('retry-after')) >= 1);
  assert.equal((await nada.response.json()).motivo, 'filas');
});

test('export: quien tiene un plan vigente no reserva ni tiene tope', async () => {
  const ip = direccion();
  const abierta = await puertaDeExport(pedido(ip), suscriptor, 'prensa');
  assert.equal(abierta.ok, true);
  assert.equal(abierta.tope, null);
  assert.equal(remaining('export:filas-h', ip, RODEO.export.filasPorHora, HORA_MS), RODEO.export.filasPorHora);
});

test('export de lugares: descuenta del presupuesto del mapa, sale más chico al final y sin saldo da 429 con espera real', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_800_500_000_000 });
  try {
    const ip = direccion();
    // El mapa (otra ruta) ya se llevó 19.200 lugares de los 20.000 de la hora.
    reserve('lugares-filas', ip, 19_200, HORA_MS).saldar(19_200);
    mock.timers.tick(20 * 60 * 1000);
    // Un export de lugares que sirve 120 filas descuenta 120 del mismo presupuesto.
    const primero = await puertaDeExport(pedido(ip), null, 'lugares');
    assert.equal(primero.ok, true);
    assert.equal(primero.tope, 500);
    primero.saldar(120);
    assert.equal(remaining('lugares-filas', ip, 20_000, HORA_MS), 20_000 - 19_200 - 120);
    // Quedan 680: otro export reserva 500 y deja 180.
    const segundo = await puertaDeExport(pedido(ip), null, 'lugares');
    assert.equal(segundo.tope, 500);
    segundo.saldar(500);
    // Con 180 por servir el archivo sale de 180 filas y lo dice; no es un 429.
    const tercero = await puertaDeExport(pedido(ip), null, 'lugares');
    assert.equal(tercero.ok, true);
    assert.equal(tercero.tope, 180);
    assert.equal(tercero.reducido, true);
    tercero.saldar(9_999);
    assert.equal(remaining('lugares-filas', ip, 20_000, HORA_MS), 0, 'no se anota más de lo reservado');
    // Sin nada que servir sí hay 429, con la espera real.
    const cuarto = await puertaDeExport(pedido(ip), null, 'lugares');
    assert.equal(cuarto.ok, false);
    assert.equal(cuarto.response.status, 429);
    // Lo que el mapa gastó primero venció a los 60 minutos de 19.200: faltan 40.
    const espera = Number(cuarto.response.headers.get('retry-after'));
    assert.equal(espera, 40 * 60);
    const cuerpo = await cuarto.response.json();
    assert.equal(cuerpo.motivo, 'filas');
    assert.match(cuerpo.error, /40 minutos/u);
    // El rechazo no deja filas reservadas en el contador de la ruta: solo 120 + 500 + 180.
    assert.equal(
      remaining('export:filas-h', ip, RODEO.export.filasPorHora, HORA_MS),
      RODEO.export.filasPorHora - 800,
    );
    // Al vencer el gasto del mapa, vuelve a caber un archivo.
    mock.timers.tick(espera * 1_000 + 1_000);
    const quinto = await puertaDeExport(pedido(ip), null, 'lugares');
    assert.equal(quinto.ok, true);
  } finally {
    mock.timers.reset();
  }
});

// ---------------------------------------------------------------------------
// Revisión de la fase 3 (#21): el caso realista de ip-limit, la espera del mapa y la clave del ingreso.
// ---------------------------------------------------------------------------

/** Una dirección distinta por índice, cada una en su propio /24 (así la cuota por prefijo no interviene). */
const dirDe = (i) => `${11 + (i >> 16)}.${(i >> 8) & 255}.${i & 255}.7`;

test('contadores: 128 claves llenas al principio y 10.200 vivas detrás — los clientes nuevos con un pedido SE ADMITEN y las bloqueadas siguen bloqueadas (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_801_000_000_000 });
  try {
    const N = 't-realista';
    // Un atacante deja 128 direcciones en su límite (10 de 10): son las más antiguas del mapa.
    const llenas = Array.from({ length: 128 }, (_, k) => `198.51.${k}.9`);
    for (const ip of llenas) for (let j = 0; j < 10; j += 1) assert.ok(admit(N, ip, 10, HORA_MS).ok);
    // Y rota 10.200 direcciones más (con un pedido cada una): el mapa llega al tope.
    for (let i = 0; i < 10_200; i += 1) admit(N, dirDe(i), 10, HORA_MS);
    assert.equal(tamanosDeContadores()[`pedidos:${N}`], MAX_CLAVES_POR_CONTADOR);
    // Doscientos clientes legítimos nuevos, con UN pedido cada uno: hay miles de entradas
    // desalojables detrás de las 128 llenas, así que todos entran (antes: 0 de 200).
    let admitidos = 0;
    for (let n = 0; n < 200; n += 1) if (admit(N, `192.0.${n % 200}.${(n * 7) % 250 + 1}`, 10, HORA_MS).ok) admitidos += 1;
    assert.equal(admitidos, 200);
    // Las bloqueadas siguen bloqueadas, y el mapa sigue acotado.
    for (const ip of llenas) assert.equal(admit(N, ip, 10, HORA_MS).ok, false);
    assert.ok(tamanosDeContadores()[`pedidos:${N}`] <= MAX_CLAVES_POR_CONTADOR + CUBOS_DE_DESBORDE);
  } finally {
    mock.timers.reset();
  }
});

test('contadores: con más claves llenas que las que mira una búsqueda, el cursor rota y los nuevos vuelven a entrar tras unos pedidos (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_801_100_000_000 });
  try {
    const N = 't-rotativo';
    // 400 llenas (más del triple de lo que salta una búsqueda) y el resto del mapa con pedidos sueltos.
    const llenas = Array.from({ length: 400 }, (_, k) => `198.51.${100 + Math.floor(k / 250)}.${k % 250}`);
    for (const ip of llenas) for (let j = 0; j < 3; j += 1) admit(N, ip, 3, HORA_MS);
    for (let i = 0; i < MAX_CLAVES_POR_CONTADOR; i += 1) admit(N, dirDe(i), 3, HORA_MS);
    // Hasta cuatro pedidos de clientes nuevos pueden caer en el desborde mientras el cursor da la vuelta
    // por las llenas; después, todos entran. Nunca un cupo apreciable para quien rota.
    let rechazados = 0;
    for (let n = 0; n < 100; n += 1) if (!admit(N, `192.0.2.${n + 1}`, 3, HORA_MS).ok) rechazados += 1;
    assert.ok(rechazados <= 1, `rechazó ${rechazados} de 100 clientes nuevos`);
    for (const ip of llenas) assert.equal(admit(N, ip, 3, HORA_MS).ok, false);
  } finally {
    mock.timers.reset();
  }
});

test('contadores: el cursor falla cerrado de forma APROXIMADA: con k llenas al frente, los primeros ceil(k/128) nuevos caen al desborde (medido, reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_801_150_000_000 });
  try {
    /** `k` llenas al frente (3 de 3), `bajo` con un pedido detrás, y 400 clientes nuevos con límite 3. */
    const medir = (nombre, k, bajo) => {
      for (let i = 0; i < k; i += 1) for (let j = 0; j < 3; j += 1) admit(nombre, dirDe(i), 3, HORA_MS);
      for (let i = 0; i < bajo; i += 1) admit(nombre, dirDe(20_000 + i), 3, HORA_MS);
      let admitidos = 0;
      for (let n = 0; n < 400; n += 1) if (admit(nombre, dirDe(60_000 + n), 3, HORA_MS).ok) admitidos += 1;
      return admitidos;
    };
    // 5.000 llenas al frente y 5.000 bajo detrás: hay miles de desalojables y aun así los primeros
    // ceil(5000/128) = 40 nuevos caen al desborde (que admite 8 cubos × 3 = 24 pedidos): 15 rechazados, 385 admitidos.
    assert.equal(medir('t-cursor-a', 5_000, 5_000), 385);
    // 9.000 llenas al frente: 71 nuevos caen al desborde antes de dar la vuelta; 46 rechazados, 354 admitidos.
    assert.equal(medir('t-cursor-b', 9_000, 1_000), 354);
    // Con pocas llenas (300 al frente de un mapa casi lleno) la vuelta es corta (3 nuevos al desborde, que
    // admite 24): los 400 entran.
    assert.equal(medir('t-cursor-j', 300, 9_700), 400);
  } finally {
    mock.timers.reset();
  }
});

test('contadores: si TODAS las entradas están en su límite no hay a quién desalojar y los nuevos caen en el desborde acotado (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_801_200_000_000 });
  try {
    const N = 't-todas-llenas';
    for (let i = 0; i < MAX_CLAVES_POR_CONTADOR; i += 1) admit(N, dirDe(i), 1, HORA_MS);
    let admitidas = 0;
    const reloj = process.hrtime.bigint();
    for (let i = 0; i < 3_000; i += 1) if (admit(N, dirDe(40_000 + i), 1, HORA_MS).ok) admitidas += 1;
    assert.ok(admitidas <= CUBOS_DE_DESBORDE * ESCALA_DESBORDE, `admitió ${admitidas}`);
    // El costo por pedido es acotado (a lo más ~130 pasos), no un recorrido de las 10.000 entradas.
    assert.ok(Number(process.hrtime.bigint() - reloj) / 1e6 < 5_000);
  } finally {
    mock.timers.reset();
  }
});

test('ingreso: la clave de correo y dirección no se recorta — dos direcciones y correos largos no comparten contador', () => {
  const largo = `${'a'.repeat(60)}@x.bo`;
  for (let i = 0; i < 5; i += 1) assert.ok(admit('t-ingreso', claveCompuesta(largo, '203.0.113.1'), 5, HORA_MS).ok);
  assert.equal(admit('t-ingreso', claveCompuesta(largo, '203.0.113.1'), 5, HORA_MS).ok, false);
  // Otra dirección con el mismo correo largo: contador propio (antes compartía el recortado a 64).
  assert.equal(admit('t-ingreso', claveCompuesta(largo, '198.51.100.77'), 5, HORA_MS).ok, true);
  // Dos correos que solo difieren pasado el carácter 64 son cuentas distintas.
  const dosA = claveCompuesta(`${'b'.repeat(70)}1@x.bo`, '203.0.113.2');
  const dosB = claveCompuesta(`${'b'.repeat(70)}2@x.bo`, '203.0.113.2');
  assert.notEqual(dosA, dosB);
  for (let i = 0; i < 5; i += 1) assert.ok(admit('t-ingreso', dosA, 5, HORA_MS).ok);
  assert.equal(admit('t-ingreso', dosA, 5, HORA_MS).ok, false);
  assert.equal(admit('t-ingreso', dosB, 5, HORA_MS).ok, true);
  // IPv6 completa con un correo corto: la dirección entera cuenta.
  const v6a = claveCompuesta('nombre.apellido.largo@gmail.com', '2800:cd0:1:2:aaaa:bbbb:cccc:dddd');
  const v6b = claveCompuesta('nombre.apellido.largo@gmail.com', '2800:cd0:1:2:aaaa:bbbb:cccc:eeee');
  assert.notEqual(v6a, v6b);
  // La clave cabe en el tope: no se recorta ni se confunde con un contador interno.
  assert.equal(v6a.length, MAX_LARGO_CLAVE);
  assert.notEqual(v6a.charCodeAt(0), 126);
});

test('mapa: sin presupuesto la espera pedida es de UNA fila, no de las 500 de un archivo (reloj falso)', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_801_300_000_000 });
  try {
    const ip = direccion();
    remaining('lugares-filas', ip, 20_000, HORA_MS);
    reserve('lugares-filas', ip, 100, HORA_MS).saldar(100);
    mock.timers.tick(30 * 60 * 1000);
    reserve('lugares-filas', ip, 19_900, HORA_MS).saldar(19_900);
    mock.timers.tick(10 * 60 * 1000);
    assert.equal(remaining('lugares-filas', ip, 20_000, HORA_MS), 0);
    let anulado = false;
    const rechazo = reservarPresupuestoDelMapa(pedido(ip), { anular: () => (anulado = true) });
    assert.equal(rechazo.ok, false);
    assert.equal(anulado, true, 'anula lo que la puerta de la ruta ya anotó');
    // Vence primero el gasto de 100 (hace 40 de 60 minutos): con UNA fila basta, faltan 20.
    assert.equal(Number(rechazo.response.headers.get('retry-after')), 20 * 60);
  } finally {
    mock.timers.reset();
  }
});

test('ruta /api/lugares: el 429 por filas lleva la espera real, es de la puerta del rodeo y no deja anotado el pedido (reloj falso)', async () => {
  mock.timers.enable({ apis: ['Date'], now: 1_801_400_000_000 });
  try {
    const { GET } = await import('../../src/app/api/lugares/route.ts');
    const ip = direccion();
    const llamada = () =>
      GET(new Request('https://datosbolivia.test/api/lugares?ciudad=Santa%20Cruz', { headers: { 'x-forwarded-for': ip } }));
    // Un pedido con presupuesto entero sirve los lugares (el doble sirve a lo más 5.000) y anota lo servido.
    const bueno = await llamada();
    assert.equal(bueno.status, 200);
    const servidos = remaining('lugares-filas', ip, 20_000, HORA_MS);
    assert.equal(servidos, 20_000 - 4_000, 'anota lo servido (el tope del mapa es de 4.000)');
    // Se agota lo que queda, a los 30 minutos: la espera es hasta que venza el primer gasto (hace 30 min).
    mock.timers.tick(30 * 60 * 1000);
    reserve('lugares-filas', ip, servidos, HORA_MS).saldar(servidos);
    const rechazada = await llamada();
    assert.equal(rechazada.status, 429);
    assert.equal(Number(rechazada.headers.get('retry-after')), 30 * 60, 'no la cifra fija de 900 s');
    const cuerpo = await rechazada.json();
    assert.equal(cuerpo.motivo, 'filas');
    assert.equal(cuerpo.reintentarEnSegundos, 30 * 60);
    assert.match(cuerpo.error, /30 minutos/u);
    // El cuerpo ya trae el mensaje claro del mapa (el mismo que arma el panel), para quien llama a la API.
    assert.match(cuerpo.error, /^Se alcanzó el tope gratuito de lugares por hora en el mapa \(20\.000 lugares por hora\)\./u);
    assert.match(cuerpo.error, /Volverá a haber cupo en unos 30 minutos\./u);
    assert.match(cuerpo.error, /elegir menos ciudades o un solo rubro/u);
    assert.doesNotMatch(cuerpo.error, /sigue a la vista/u, 'el cuerpo de la API no habla de un mapa en pantalla');
    assert.equal(cuerpo.servicios, '/servicios');
    assert.deepEqual(cuerpo.limite, { maximo: 20_000, ventana: 'hora' });
    // Con la entrada de navegación el 429 es texto plano.
    const enlace = await GET(
      new Request('https://datosbolivia.test/api/lugares?ciudad=Santa%20Cruz', {
        headers: { 'x-forwarded-for': ip, accept: 'text/html' },
      }),
    );
    assert.match(enlace.headers.get('content-type'), /^text\/plain/u);
    assert.match(await enlace.text(), /Volverá a haber cupo en unos 30 minutos\./u);
    // Cuarenta rechazos por filas no gastan el cupo de pedidos (120 por hora): se deshacen.
    for (let i = 0; i < 40; i += 1) assert.equal((await llamada()).status, 429);
    let quedan = 0;
    while (admit('lugares', ip, 120, HORA_MS).ok) quedan += 1;
    assert.equal(quedan, 120 - 1, 'solo el primer pedido (el 200) cuenta');
  } finally {
    mock.timers.reset();
  }
});

test('contadores de filas: solo los nombrados reciben el desborde ampliado; los demás, la escala individual (reloj falso)', () => {
  mock.timers.enable({ apis: ['Date'], now: 1_801_500_000_000 });
  try {
    for (const nombre of ['lugares-filas', 't-filas-sensible']) {
      for (let i = 0; i < MAX_CLAVES_POR_CONTADOR; i += 1) {
        reserve(nombre, dirDe(i), 10, HORA_MS).saldar(10);
      }
    }
    const nuevo = dirDe(60_000);
    assert.equal(remaining('lugares-filas', nuevo, 10, HORA_MS), 10 * ESCALA_DESBORDE_FILAS);
    assert.equal(remaining('t-filas-sensible', nuevo, 10, HORA_MS), 10 * ESCALA_DESBORDE);
    assert.ok(ESCALA_DESBORDE_FILAS > ESCALA_DESBORDE);
    for (const nombre of ['lugares-filas', 'export:filas-h', 'export:filas-d', 'aduana:filas-h', 'aduana:filas-d']) {
      assert.ok(CONTADORES_CON_DESBORDE_AMPLIADO.has(nombre), nombre);
    }
    for (const nombre of ['prensa:filas-h', 'bcb-serie:filas-h', 'directorio:filas-d', 'cuenta-ingresar-correo']) {
      assert.equal(CONTADORES_CON_DESBORDE_AMPLIADO.has(nombre), false, nombre);
    }
  } finally {
    mock.timers.reset();
  }
});
