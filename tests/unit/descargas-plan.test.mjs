/*
 * La política de descargas por plan, el almacén del navegador y el menú.
 *
 * Correr con: node --test tests/unit/descargas-plan.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import './helpers/cargar.mjs';

const plans = await import('../../src/lib/plans.ts');
const politica = await import('../../src/lib/descargas-plan.ts');
const cliente = await import('../../src/lib/descargas-plan-cliente.ts');

const { PLANS, FREE_ROW_CAP, FREE_MAP_PER_HOUR, FREE_MAP_PLACES_PER_HOUR } = plans;
const {
  politicaDeDescarga,
  topeDe,
  cortarPorPlan,
  etiquetaDeTope,
  textoDeFormato,
  etiquetaDeRuta,
  notaDeRecorte,
  planDeLaRespuesta,
  mensajeDeRechazo,
  nombreLegible,
  rutaRecortaPedido,
  RUTAS_DE_DESCARGA,
} = politica;

const filas = (n) => Array.from({ length: n }, (_, i) => ({ id: i }));

test('cada plan lee sus topes de plans.ts, sin cifras propias', () => {
  for (const plan of PLANS) {
    const p = politicaDeDescarga(plan.code);
    assert.equal(p.plan, plan.code);
    assert.equal(p.filasPorArchivo, plan.filasPorArchivo, plan.code);
    assert.equal(p.lugaresPorDescarga, plan.lugaresPorDescarga, plan.code);
    assert.equal(p.conPlan, plan.code !== 'gratis');
  }
});

test('sin plan, con null, undefined o un código que no existe: el tope gratis de quinientas filas', () => {
  for (const nada of [undefined, null, 'gratis', 'platino', '', 42]) {
    const p = politicaDeDescarga(nada);
    assert.equal(p.plan, 'gratis');
    assert.equal(p.conPlan, false);
    assert.equal(topeDe(p), FREE_ROW_CAP);
    assert.equal(topeDe(p, 'lugares'), FREE_ROW_CAP);
    assert.equal(p.cuota.mapaPedidosPorHora, FREE_MAP_PER_HOUR);
    assert.equal(p.cuota.mapaLugaresPorHora, FREE_MAP_PLACES_PER_HOUR);
  }
});

test('Analista, Profesional e Institucional: sin tope de filas del plan; el mapa, 5.000 y luego completo', () => {
  assert.equal(topeDe(politicaDeDescarga('analista')), Number.POSITIVE_INFINITY);
  assert.equal(topeDe(politicaDeDescarga('profesional')), Number.POSITIVE_INFINITY);
  assert.equal(topeDe(politicaDeDescarga('institucional')), Number.POSITIVE_INFINITY);
  assert.equal(topeDe(politicaDeDescarga('analista'), 'lugares'), 5000);
  assert.equal(topeDe(politicaDeDescarga('profesional'), 'lugares'), Number.POSITIVE_INFINITY);
  assert.equal(topeDe(politicaDeDescarga('institucional'), 'lugares'), Number.POSITIVE_INFINITY);
});

test('un plan superior nunca se lleva menos que uno inferior', () => {
  const orden = ['gratis', 'analista', 'profesional', 'institucional'];
  for (const tipo of ['filas', 'lugares']) {
    for (let i = 1; i < orden.length; i += 1) {
      assert.ok(
        topeDe(politicaDeDescarga(orden[i]), tipo) >= topeDe(politicaDeDescarga(orden[i - 1]), tipo),
        `${orden[i]} (${tipo})`,
      );
    }
  }
});

test('no existe cuota mensual de descargas en ningún plan, y el mapa por hora solo limita a quien no tiene plan', () => {
  for (const plan of PLANS) {
    const p = politicaDeDescarga(plan.code);
    assert.equal(p.cuota.descargasPorMes, null);
    if (p.conPlan) assert.equal(p.cuota.mapaPedidosPorHora, null);
  }
});

test('cortarPorPlan: sin plan 500, con plan todo, y el archivo lo dice', () => {
  const sin = cortarPorPlan(filas(1200), politicaDeDescarga(null));
  assert.equal(sin.filas.length, 500);
  assert.equal(sin.total, 1200);
  assert.equal(sin.recortado, true);
  assert.equal(sin.tope, 500);
  assert.match(sin.nota, /Archivo recortado: 500 de 1\.200 filas/u);
  assert.match(sin.nota, /planes de DatosBolivia\.com/u);

  for (const codigo of ['analista', 'profesional', 'institucional']) {
    const con = cortarPorPlan(filas(1200), politicaDeDescarga(codigo));
    assert.equal(con.filas.length, 1200, codigo);
    assert.equal(con.recortado, false, codigo);
    assert.equal(con.nota, null, codigo);
  }
});

test('cortarPorPlan: el mapa de Analista se corta a 5.000 y la nota nombra su plan', () => {
  const analista = cortarPorPlan(filas(5200), politicaDeDescarga('analista'), { tipo: 'lugares' });
  assert.equal(analista.filas.length, 5000);
  assert.match(analista.nota, /plan Analista: 5\.000 de 5\.200 lugares/u);
  assert.doesNotMatch(analista.nota, /La descarga completa es parte de los planes/u);
  const pro = cortarPorPlan(filas(5200), politicaDeDescarga('profesional'), { tipo: 'lugares' });
  assert.equal(pro.filas.length, 5200);
  assert.equal(pro.nota, null);
});

test('cortarPorPlan: una serie con fecha ascendente se corta por la cola; el orden explícito manda', () => {
  const serie = Array.from({ length: 600 }, (_, i) => [`${1970 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`, i]);
  const auto = cortarPorPlan(serie, politicaDeDescarga(null));
  assert.equal(auto.filas[0][1], 100, 'las 500 más recientes');
  assert.equal(auto.filas.at(-1)[1], 599);
  const cabeza = cortarPorPlan(serie, politicaDeDescarga(null), { orden: 'cabeza' });
  assert.equal(cabeza.filas[0][1], 0);
});

test('notaDeRecorte sin plan es la misma frase que ya llevaban los archivos', () => {
  assert.equal(notaDeRecorte(politicaDeDescarga(null), 1200), plans.freeCutNote(1200));
});

test('el texto del menú por plan: «hasta N filas (tu plan X)», «completa, hasta el techo del conjunto» y, sin plan, «hasta 500 filas · con plan, más»', () => {
  assert.equal(etiquetaDeTope(politicaDeDescarga(null)), 'hasta 500 filas · con plan, más');
  assert.equal(etiquetaDeTope(politicaDeDescarga('analista')), 'completa, hasta el techo del conjunto (tu plan Analista)');
  assert.equal(etiquetaDeTope(politicaDeDescarga('analista'), 'lugares'), 'hasta 5.000 lugares (tu plan Analista)');
  assert.equal(etiquetaDeTope(politicaDeDescarga('profesional')), 'completa, hasta el techo del conjunto (tu plan Profesional)');
  assert.equal(textoDeFormato(politicaDeDescarga(null), 'csv'), 'CSV · hasta 500 filas · con plan, más');
  assert.equal(
    textoDeFormato(politicaDeDescarga('institucional'), 'xlsx'),
    'XLSX · completa, hasta el techo del conjunto (tu plan Institucional)',
  );
  // Ningún plan con la selección completa dice «sin tope»: cada conjunto tiene su techo.
  for (const plan of PLANS) assert.doesNotMatch(etiquetaDeTope(politicaDeDescarga(plan.code)), /sin tope/u, plan.code);
  // Las imágenes no se cuentan en filas y no dicen que dependan del plan.
  assert.equal(textoDeFormato(politicaDeDescarga(null), 'png'), 'PNG · incluida en todos los planes');
  assert.equal(textoDeFormato(politicaDeDescarga('analista'), 'svg'), 'SVG · incluida en todos los planes');
});

test('cada plan de plans.ts tiene su texto y ninguno afirma más de lo que declara', () => {
  for (const plan of PLANS) {
    const texto = etiquetaDeTope(politicaDeDescarga(plan.code));
    if (plan.filasPorArchivo === null) assert.match(texto, /^completa, hasta el techo del conjunto/u, plan.code);
    else assert.match(texto, new RegExp(`^hasta ${plans.miles(plan.filasPorArchivo)} filas`, 'u'), plan.code);
  }
});

test('etiquetaDeRuta solo habla de las rutas de filas conocidas, y el mapa usa su tope', () => {
  const analista = politicaDeDescarga('analista');
  const completa = 'completa, hasta el techo del conjunto (tu plan Analista)';
  assert.equal(etiquetaDeRuta(analista, '/api/export?dataset=series&format=csv'), completa);
  assert.equal(etiquetaDeRuta(analista, '/api/export?dataset=lugares&format=csv'), 'hasta 5.000 lugares (tu plan Analista)');
  assert.equal(etiquetaDeRuta(analista, '/api/tejido-empresarial/excel?departamento=LP'), completa);
  assert.equal(etiquetaDeRuta(analista, '/otra/cosa.csv'), '');
  assert.equal(etiquetaDeRuta(analista, 'esto no es una dirección %%%'), '');
});

test('etiquetaDeRuta mira el formato: un enlace que la ruta no recorta no lleva la etiqueta del plan', () => {
  for (const politicaDelLector of [politicaDeDescarga(null), politicaDeDescarga('analista')]) {
    // Lo que la ruta sirve completo y sin puerta (la fuente interna de la página) no dice «hasta 500 filas».
    assert.equal(etiquetaDeRuta(politicaDelLector, '/api/transporte/precios?conjunto=vehiculos'), '');
    assert.equal(etiquetaDeRuta(politicaDelLector, '/api/transporte/estudio'), '');
    assert.equal(etiquetaDeRuta(politicaDelLector, '/api/exogenas/factores?series=X'), '');
    assert.equal(etiquetaDeRuta(politicaDelLector, '/api/transporte/precios?conjunto=vehiculos&formato=json'), '');
    // Lo que sí recorta la lleva.
    assert.notEqual(etiquetaDeRuta(politicaDelLector, '/api/transporte/precios?conjunto=vehiculos&formato=csv'), '');
    assert.notEqual(etiquetaDeRuta(politicaDelLector, '/api/transporte/estudio?formato=csv&conjunto=offers'), '');
    assert.notEqual(etiquetaDeRuta(politicaDelLector, '/api/exogenas/factores?series=X&format=csv'), '');
  }
  const gratis = politicaDeDescarga(null);
  // /api/export sin `format` es CSV (el valor por defecto de la ruta) y recorta; noticias recorta CSV y JSON.
  assert.equal(etiquetaDeRuta(gratis, '/api/export?dataset=series'), 'hasta 500 filas · con plan, más');
  assert.equal(etiquetaDeRuta(gratis, '/api/export?dataset=series&format=json'), 'hasta 500 filas · con plan, más');
  assert.equal(etiquetaDeRuta(gratis, '/api/noticias-empresas?formato=json'), 'hasta 500 filas · con plan, más');
  assert.equal(etiquetaDeRuta(gratis, '/api/noticias-empresas'), '', 'la vista de la página no es una descarga');
  assert.equal(rutaRecortaPedido('siempre', new URLSearchParams('')), true);
  assert.equal(rutaRecortaPedido({ parametro: 'formato', formatos: ['csv'] }, new URLSearchParams('formato=csv')), true);
  assert.equal(rutaRecortaPedido({ parametro: 'formato', formatos: ['csv'] }, new URLSearchParams('')), false);
});

test('toda ruta registrada declara en qué pedidos recorta', () => {
  for (const ruta of RUTAS_DE_DESCARGA) {
    assert.ok(ruta.corta === 'siempre' || (ruta.corta.parametro && ruta.corta.formatos.length > 0), ruta.ruta);
  }
});

test('nombreLegible: desescapa el nombre del archivo y no lanza con un % suelto', () => {
  assert.equal(nombreLegible('informe%20anual.csv'), 'informe anual.csv');
  assert.equal(nombreLegible('100%-oferta.csv'), '100%-oferta.csv');
  assert.equal(nombreLegible('%E0%A4%A.csv'), '%E0%A4%A.csv');
});

test('planDeLaRespuesta: lo desconocido es gratis', () => {
  assert.equal(planDeLaRespuesta({ plan: 'profesional' }), 'profesional');
  assert.equal(planDeLaRespuesta({ plan: 'oro' }), 'gratis');
  assert.equal(planDeLaRespuesta(null), 'gratis');
  assert.equal(planDeLaRespuesta('x'), 'gratis');
});

test('un rechazo se lee como frase: 429 con espera, 413, 402 y 5xx', () => {
  assert.match(mensajeDeRechazo(429, { error: 'x' }, 900), /límite de descargas\. Reintentar en 15 min\./u);
  assert.match(mensajeDeRechazo(429, 'texto', 7200), /Reintentar en 2 h\./u);
  assert.match(mensajeDeRechazo(429, null, null), /Reintentar en unos minutos\./u);
  assert.match(mensajeDeRechazo(429, null, null), /Con un plan el tope es más alto\./u);
  assert.equal(mensajeDeRechazo(413, { error: 'La descarga supera 20.000 puntos; reduce el rango.' }), 'La descarga supera 20.000 puntos; reduce el rango.');
  assert.match(mensajeDeRechazo(402, null), /planes de DatosBolivia\.com/u);
  assert.match(mensajeDeRechazo(503, { error: 'detalle interno' }), /No se pudo preparar el archivo/u);
  assert.doesNotMatch(mensajeDeRechazo(503, { error: 'host=10.0.0.1' }), /10\.0\.0\.1/u);
});

/* ------------------------- El almacén del navegador ------------------------- */

function redFalsa(respuestas) {
  const pedidos = [];
  const leer = async (direccion, opciones) => {
    pedidos.push({ direccion, opciones });
    const siguiente = respuestas.shift();
    if (siguiente instanceof Error) throw siguiente;
    return { ok: siguiente.ok ?? true, json: async () => siguiente.cuerpo };
  };
  return { leer, pedidos };
}

test('ochenta menús que preguntan a la vez hacen UNA sola llamada', async () => {
  const red = redFalsa([{ cuerpo: { plan: 'profesional' } }]);
  const almacen = cliente.crearAlmacenDePlan(red.leer);
  assert.equal(almacen.leer(), null, 'antes de la respuesta no se sabe');
  assert.equal(almacen.politica().plan, 'gratis', 'y se muestra como gratis');
  const resultados = await Promise.all(Array.from({ length: 80 }, () => almacen.obtener()));
  assert.equal(red.pedidos.length, 1);
  assert.equal(almacen.llamadas(), 1);
  assert.equal(red.pedidos[0].direccion, '/api/cuenta/plan');
  assert.equal(red.pedidos[0].opciones.credentials, 'same-origin');
  for (const p of resultados) assert.equal(p.plan, 'profesional');
  // Un menú que se monta después usa lo sabido: tampoco llama.
  assert.equal((await almacen.obtener()).plan, 'profesional');
  assert.equal(red.pedidos.length, 1);
});

test('todos los suscriptores se enteran cuando llega el plan', async () => {
  const red = redFalsa([{ cuerpo: { plan: 'analista' } }]);
  const almacen = cliente.crearAlmacenDePlan(red.leer);
  let avisos = 0;
  const bajas = Array.from({ length: 10 }, () => almacen.suscribir(() => (avisos += 1)));
  await almacen.obtener();
  assert.equal(avisos, 10);
  bajas.forEach((baja) => baja());
  assert.equal(almacen.leer(), 'analista');
});

test('si la llamada falla se queda en gratis, no insiste enseguida y reintenta pasada la espera', async () => {
  let ahora = 1_000_000;
  const red = redFalsa([new Error('sin red'), { cuerpo: { plan: 'institucional' } }]);
  const almacen = cliente.crearAlmacenDePlan(red.leer, () => ahora);
  assert.equal((await almacen.obtener()).plan, 'gratis');
  assert.equal((await almacen.obtener()).plan, 'gratis');
  assert.equal(red.pedidos.length, 1, 'tras el fallo, 30 s de espera');
  ahora += 31_000;
  assert.equal((await almacen.obtener()).plan, 'institucional');
  assert.equal(red.pedidos.length, 2);
});

test('una respuesta no ok (500) cuenta como fallo, y lo sabido vence a los cinco minutos', async () => {
  let ahora = 5_000_000;
  const red = redFalsa([{ ok: false }, { cuerpo: { plan: 'analista' } }, { cuerpo: { plan: 'gratis' } }]);
  const almacen = cliente.crearAlmacenDePlan(red.leer, () => ahora);
  assert.equal((await almacen.obtener()).plan, 'gratis');
  ahora += 31_000;
  assert.equal((await almacen.obtener()).plan, 'analista');
  ahora += 60_000;
  assert.equal((await almacen.obtener()).plan, 'analista');
  assert.equal(red.pedidos.length, 2, 'un minuto después sigue vigente');
  ahora += 5 * 60_000;
  assert.equal((await almacen.obtener()).plan, 'gratis', 'a los cinco minutos se vuelve a preguntar');
  assert.equal(red.pedidos.length, 3);
});

test('invalidar: tras ingresar o salir se olvida el plan de antes y se vuelve a preguntar', async () => {
  const ahora = 9_000_000;
  const red = redFalsa([{ cuerpo: { plan: 'profesional' } }, { cuerpo: { plan: 'gratis' } }]);
  const almacen = cliente.crearAlmacenDePlan(red.leer, () => ahora);
  assert.equal((await almacen.obtener()).plan, 'profesional');
  assert.equal(red.pedidos.length, 1);
  // Sin invalidar, dentro de los cinco minutos se sigue con lo sabido (comportamiento anterior).
  assert.equal((await almacen.obtener()).plan, 'profesional');
  assert.equal(red.pedidos.length, 1);
  let avisos = 0;
  almacen.suscribir(() => (avisos += 1));
  almacen.invalidar();
  assert.equal(almacen.leer(), null, 'ya no se afirma el plan de la sesión anterior');
  assert.equal(almacen.politica().plan, 'gratis');
  assert.equal(avisos, 1, 'los menús montados se enteran');
  assert.equal((await almacen.obtener()).plan, 'gratis', 'la sesión nueva es otra');
  assert.equal(red.pedidos.length, 2, 'dentro de la ventana de cinco minutos, pero se preguntó de nuevo');
});

test('invalidar con una respuesta en vuelo: la de la sesión anterior se descarta', async () => {
  const resolvedores = [];
  const pedidos = [];
  const leer = (direccion) => {
    pedidos.push(direccion);
    return new Promise((resolver) => resolvedores.push(resolver));
  };
  const almacen = cliente.crearAlmacenDePlan(leer);
  const primera = almacen.obtener();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(pedidos.length, 1);
  almacen.invalidar(); // la persona salió mientras la respuesta venía
  resolvedores[0]({ ok: true, json: async () => ({ plan: 'profesional' }) });
  await new Promise((r) => setImmediate(r));
  assert.equal(pedidos.length, 2, 'se volvió a preguntar');
  assert.equal(almacen.leer(), null, 'lo que llegó de la sesión anterior no se guardó');
  resolvedores[1]({ ok: true, json: async () => ({ plan: 'gratis' }) });
  assert.equal((await primera).plan, 'gratis');
  assert.equal(almacen.leer(), 'gratis');
});

test('invalidar con un menú montado: se vuelve a preguntar solo y el menú recibe la etiqueta del plan nuevo', async () => {
  const red = redFalsa([{ cuerpo: { plan: 'profesional' } }, { cuerpo: { plan: 'gratis' } }]);
  const almacen = cliente.crearAlmacenDePlan(red.leer);
  const vistos = [];
  almacen.suscribir(() => vistos.push(etiquetaDeTope(almacen.politica())));
  await almacen.obtener();
  assert.match(vistos.at(-1), /completa/u, 'con la sesión de Profesional el menú lo dice');
  almacen.invalidar(); // la persona salió; NADIE vuelve a montar un menú
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(red.pedidos.length, 2, 'preguntó sin que otro menú se montara');
  assert.equal(almacen.leer(), 'gratis');
  assert.match(vistos.at(-1), /hasta 500 filas · con plan, más/u);
  assert.doesNotMatch(vistos.at(-1), /completa/u, 'ya no promete el archivo completo');
});

test('invalidar sin ningún menú montado no hace ninguna llamada: la próxima consulta pregunta', async () => {
  const red = redFalsa([{ cuerpo: { plan: 'analista' } }, { cuerpo: { plan: 'gratis' } }]);
  const almacen = cliente.crearAlmacenDePlan(red.leer);
  await almacen.obtener();
  almacen.invalidar();
  await new Promise((r) => setImmediate(r));
  assert.equal(red.pedidos.length, 1, 'sin suscriptores no se gasta una llamada');
  assert.equal((await almacen.obtener()).plan, 'gratis');
  assert.equal(red.pedidos.length, 2);
});

test('JSON con varias tablas: se cuenta y se corta con el mismo criterio de plan que el CSV', () => {
  const documento = {
    study: { offers: filas(300), dealers: filas(300), sources: ['a', 'b'], observedAt: '2026-12-01', vacia: [] },
    catalogOrigin: 'snapshot',
  };
  assert.equal(politica.contarFilasJson(documento), 600, 'los arreglos de textos y los vacíos no son filas');
  assert.equal(politica.FILAS_JSON_SIN_PUERTA, FREE_ROW_CAP);
  const gratis = politica.cortarJsonPorPlan(documento, politicaDeDescarga(null));
  assert.equal(gratis.recortado, true);
  assert.equal(gratis.total, 600);
  assert.equal(gratis.servidas, 500);
  assert.equal(gratis.documento.study.offers.length, 300, 'la primera tabla entra entera');
  assert.equal(gratis.documento.study.dealers.length, 200, 'la segunda, hasta completar el tope');
  assert.deepEqual(gratis.documento.study.sources, ['a', 'b'], 'lo que no es tabla pasa intacto');
  assert.equal(gratis.documento.study.observedAt, '2026-12-01');
  assert.match(gratis.nota, /Archivo recortado: 500 de 600 filas/u);
  assert.equal(documento.study.dealers.length, 300, 'no muta el original');
  const pago = politica.cortarJsonPorPlan(documento, politicaDeDescarga('analista'));
  assert.equal(pago.recortado, false);
  assert.equal(pago.nota, null);
  assert.equal(pago.servidas, 600);
});

test('contarFilasJson cuenta como filas los arreglos mixtos, los de arreglos y las subtablas de una fila', () => {
  // Un null suelto en medio de 2.000 objetos no la vuelve «no tabla» con cero filas.
  const mixto = [...filas(1_000), null, ...filas(1_000)];
  assert.equal(politica.contarFilasJson({ datos: mixto }), 2_001);
  assert.equal(politica.contarFilasJson({ datos: filas(2_000) }), 2_000, 'el caso de siempre no cambia');
  // Arreglo de arreglos (series [fecha, valor]): cada elemento es una fila.
  const pares = Array.from({ length: 700 }, (_, i) => [2000 + i, i * 2]);
  assert.equal(politica.contarFilasJson({ serie: pares }), 700);
  // Lo que no tiene ni un objeto ni un arreglo adentro no es tabla: listas de textos, de años, vacías.
  assert.equal(politica.contarFilasJson({ a: ['x', 'y'], b: [1, 2, 3], c: [], d: [null, true] }), 0);
  // Diez filas con una subtabla de cien cada una son 1.010 filas, no 10.
  const anidada = Array.from({ length: 10 }, (_, i) => ({ id: i, detalle: filas(100) }));
  assert.equal(politica.contarFilasJson({ tabla: anidada }), 1_010);
  assert.ok(politica.contarFilasJson({ tabla: anidada }) > politica.FILAS_JSON_SIN_PUERTA, 'pasa del tope sin puerta y se trata como archivo');

  // El corte respeta el mismo tope: 10 filas + 490 de subtablas, y las subtablas de las filas servidas se recortan.
  const corte = politica.cortarJsonPorPlan({ tabla: anidada }, politicaDeDescarga(null));
  assert.equal(corte.total, 1_010);
  assert.equal(corte.servidas, 500);
  assert.equal(corte.recortado, true);
  assert.equal(corte.documento.tabla.length, 10);
  const servidasEnSubtablas = corte.documento.tabla.reduce((suma, fila) => suma + fila.detalle.length, 0);
  assert.equal(10 + servidasEnSubtablas, 500);
  // Una fila descartada por el tope no se sirve, pero sus subtablas siguen contando en el total.
  const larga = Array.from({ length: 600 }, (_, i) => ({ id: i, detalle: filas(2) }));
  const corte2 = politica.cortarJsonPorPlan({ tabla: larga }, politicaDeDescarga(null));
  assert.equal(corte2.total, 600 + 1_200);
  assert.equal(corte2.documento.tabla.length, 500);
});

test('un dato vivo más grande que el snapshot (lo que CI no ve) se detecta y se corta: los conjuntos reales, estirados al triple', async () => {
  const { readFileSync } = await import('node:fs');
  const leerDatos = (nombre) => JSON.parse(readFileSync(new URL(`../../src/data/${nombre}.json`, import.meta.url), 'utf8'));
  // Lo que `readAutomotiveStudy`/`readVehiclePrices` devolverian desde la base si el catalogo creciera: mismas formas, mas filas.
  const triple = (valor) => {
    if (Array.isArray(valor)) {
      const hijos = valor.map(triple);
      return valor.some((e) => typeof e === 'object' && e !== null) ? [...hijos, ...hijos, ...hijos] : hijos;
    }
    if (typeof valor === 'object' && valor !== null) return Object.fromEntries(Object.entries(valor).map(([k, v]) => [k, triple(v)]));
    return valor;
  };
  const conjuntos = {
    estudio: { study: leerDatos('automotive-study'), catalogOrigin: 'core' },
    carburantes: leerDatos('fuel-prices'),
    pasajes: leerDatos('passenger-fares'),
  };
  for (const [nombre, real] of Object.entries(conjuntos)) {
    const hoy = politica.contarFilasJson(real);
    const vivo = triple(real);
    const n = politica.contarFilasJson(vivo);
    assert.ok(n >= 2 * hoy, `${nombre}: ${hoy} filas hoy, ${n} estirado`);
    const corte = politica.cortarJsonPorPlan(vivo, politicaDeDescarga(null));
    const pasa = n > politica.FILAS_JSON_SIN_PUERTA;
    assert.equal(corte.recortado, pasa, `${nombre}: ${n} filas vs tope ${politica.FILAS_JSON_SIN_PUERTA}`);
    if (pasa) {
      assert.equal(corte.servidas, politica.FILAS_JSON_SIN_PUERTA, nombre);
      assert.equal(politica.contarFilasJson(corte.documento), politica.FILAS_JSON_SIN_PUERTA, `${nombre}: el documento servido lleva exactamente el tope`);
      assert.match(corte.nota, /Archivo recortado/u, nombre);
    }
    // La forma se conserva: un arreglo sigue siendo arreglo y un objeto trae las mismas claves, con o sin recorte.
    if (Array.isArray(vivo)) assert.ok(Array.isArray(corte.documento), nombre);
    else assert.deepEqual(Object.keys(corte.documento), Object.keys(vivo), nombre);
  }
});

test('los datos reales de transporte caben bajo el tope: la página no cambia con la guarda de tamaño', async () => {
  const { readFileSync } = await import('node:fs');
  const leerDatos = (nombre) => JSON.parse(readFileSync(new URL(`../../src/data/${nombre}.json`, import.meta.url), 'utf8'));
  const estudio = leerDatos('automotive-study');
  const conjuntos = {
    'estudio (study + catalogOrigin)': { study: estudio, catalogOrigin: 'snapshot' },
    carburantes: leerDatos('fuel-prices'),
    pasajes: leerDatos('passenger-fares'),
    vehiculos: leerDatos('vehicle-prices'),
  };
  for (const [nombre, datos] of Object.entries(conjuntos)) {
    const n = politica.contarFilasJson(datos);
    assert.ok(n <= politica.FILAS_JSON_SIN_PUERTA, `${nombre}: ${n} filas pasan del tope sin puerta`);
  }
});
