/*
 * La tabla de precios definitiva (6 de diciembre de 2026), su escalera de
 * límites, el JSON-LD de la página de planes y la barrida «solo Yape».
 *
 * Los precios se escriben UNA vez, en `PRECIO_MENSUAL_BOB` de `plans.ts`; casi
 * todo lo de aquí lee de esa constante. La única excepción es la prueba
 * «la tabla definitiva», que fija la decisión del usuario para que cambiar una
 * cifra sea una decisión y no un descuido.
 *
 * Correr con: node --test tests/unit/precios.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import {
  MESES_PAGADOS_POR_ANIO,
  PLANS,
  PLAN_CURRENCY,
  PRECIO_MENSUAL_BOB,
  ahorroAnualBob,
  bolivianos,
  equivalenteMensualBob,
  equivalenteMensualTexto,
  jsonLdParaScript,
  limitesDelPlan,
  miles,
  planesJsonLd,
  precioAnualBob,
  tablaDePrecios,
} from '../../src/lib/plans.ts';
import { TERMS_VERSION } from '../../src/lib/cuenta/puro.ts';

const RAIZ = path.resolve(import.meta.dirname, '..', '..');
const leer = (ruta) => fs.readFileSync(path.join(RAIZ, ruta), 'utf8').replace(/\r\n/g, '\n');

const planesDePago = PLANS.filter((plan) => plan.code !== 'gratis');
const porCodigo = (code) => PLANS.find((plan) => plan.code === code);

/* ------------------------------------------------------------------ precios */

test('la tabla definitiva: 150, 500 y 1.500 al mes; 10 meses al año', () => {
  assert.deepEqual(PRECIO_MENSUAL_BOB, { analista: 150, profesional: 500, institucional: 1500 });
  assert.equal(MESES_PAGADOS_POR_ANIO, 10);
  assert.deepEqual(
    tablaDePrecios().map((f) => [f.code, f.mensual, f.anual, f.ahorro, f.equivalente]),
    [
      ['analista', 150, 1500, 300, 125],
      ['profesional', 500, 5000, 1000, 417],
      ['institucional', 1500, 15000, 3000, 1250],
    ],
  );
});

test('PLANS toma sus precios de la constante: ningún plan trae «desde» ni precio nulo', () => {
  for (const plan of planesDePago) {
    assert.equal(plan.mensual, PRECIO_MENSUAL_BOB[plan.code], plan.code);
    assert.equal(plan.anual, precioAnualBob(PRECIO_MENSUAL_BOB[plan.code]), plan.code);
    assert.notEqual(plan.desde, true, `${plan.code} es un precio fijo, no un piso`);
    assert.ok(plan.mensual > 0 && plan.anual > 0, plan.code);
  }
  assert.equal(porCodigo('gratis').mensual, 0);
});

test('el ahorro anual son los dos meses que no se cobran y el equivalente mensual sale del anual', () => {
  for (const plan of planesDePago) {
    const mensual = plan.mensual;
    assert.equal(ahorroAnualBob(mensual), 2 * mensual, plan.code);
    assert.equal(ahorroAnualBob(mensual), mensual * 12 - plan.anual, plan.code);
    assert.ok(Math.abs(equivalenteMensualBob(mensual) * 12 - plan.anual) < 1e-9, plan.code);
  }
  assert.equal(equivalenteMensualTexto(PRECIO_MENSUAL_BOB.analista), 'Bs 125');
  assert.equal(equivalenteMensualTexto(PRECIO_MENSUAL_BOB.profesional), '≈ Bs 417');
  assert.equal(equivalenteMensualTexto(PRECIO_MENSUAL_BOB.institucional), 'Bs 1.250');
});

test('el Institucional es el triple del Profesional y el tope mensual es Bs 1.500', () => {
  assert.equal(PRECIO_MENSUAL_BOB.institucional, 3 * PRECIO_MENSUAL_BOB.profesional);
  assert.equal(Math.max(...Object.values(PRECIO_MENSUAL_BOB)), 1500);
});

/* ---------------------------------------------------------------- escalera */

test('Institucional >= Profesional >= Analista en usuarios, llaves, API, chat y descargas', () => {
  const [analista, profesional, institucional] = ['analista', 'profesional', 'institucional'].map(porCodigo);
  // `null` es «completo»: vale más que cualquier número.
  const valor = (x) => (x === null ? Number.POSITIVE_INFINITY : x);
  for (const campo of ['usuarios', 'llaves', 'apiPorMes', 'apiPorMinuto', 'chatPorDia', 'filasPorArchivo', 'lugaresPorDescarga']) {
    assert.ok(valor(profesional[campo]) >= valor(analista[campo]), `Profesional >= Analista en ${campo}`);
    assert.ok(valor(institucional[campo]) >= valor(profesional[campo]), `Institucional >= Profesional en ${campo}`);
  }
});

test('las cifras escritas en el texto de cada plan coinciden con sus campos', () => {
  for (const plan of planesDePago) {
    const texto = [...plan.incluye, plan.valor].join(' | ');
    assert.ok(texto.includes(miles(plan.apiPorMes)), `${plan.code}: API ${miles(plan.apiPorMes)}`);
    if (plan.lugaresPorDescarga !== null) {
      assert.ok(texto.includes(miles(plan.lugaresPorDescarga)), `${plan.code}: lugares`);
    }
    if (plan.code !== 'analista') assert.ok(texto.includes(String(plan.usuarios)), `${plan.code}: usuarios`);
    if (plan.code === 'profesional') assert.ok(texto.includes(String(plan.chatPorDia)), 'Profesional: chat');
    if (plan.code === 'analista') assert.ok(texto.includes(String(plan.chatPorDia)), 'Analista: chat');
  }
});

test('los límites en texto no prometen «sin tope» y el gratis dice sus 500 filas y su falta de API', () => {
  for (const plan of PLANS) {
    const texto = limitesDelPlan(plan).map((l) => `${l.rotulo}: ${l.valor}`).join('\n');
    assert.doesNotMatch(texto, /sin tope/i, plan.code);
  }
  const gratis = limitesDelPlan(porCodigo('gratis')).map((l) => `${l.rotulo}: ${l.valor}`).join('\n');
  assert.match(gratis, /500 filas por archivo/);
  assert.match(gratis, /Llaves de API: Sin API/);
  const profesional = limitesDelPlan(porCodigo('profesional')).map((l) => `${l.rotulo}: ${l.valor}`).join('\n');
  assert.match(profesional, /Filas por archivo: La selección completa, sin el recorte de 500 filas/);
});

/* ----------------------------------------------------------------- JSON-LD */

test('el JSON-LD tiene una oferta mensual y una anual por plan de pago, en BOB, igual que plans.ts', () => {
  const ld = JSON.parse(jsonLdParaScript(planesJsonLd('https://datosbolivia.com/')));
  assert.equal(ld['@context'], 'https://schema.org');
  const items = ld.itemListElement;
  assert.equal(items.length, planesDePago.length, 'tres planes y no el gratis');
  items.forEach((entrada, i) => {
    const plan = planesDePago[i];
    const producto = entrada.item;
    assert.equal(producto.name, `Plan ${plan.nombre}`);
    assert.equal(producto.offers.length, 2);
    const [mensual, anual] = producto.offers;
    assert.equal(mensual.price, plan.mensual, `${plan.code} mensual`);
    assert.equal(anual.price, plan.anual, `${plan.code} anual`);
    for (const oferta of producto.offers) {
      assert.equal(oferta['@type'], 'Offer');
      assert.equal(oferta.priceCurrency, 'BOB');
      assert.equal(PLAN_CURRENCY, 'BOB');
      assert.equal(oferta.priceSpecification.price, oferta.price);
      assert.equal(oferta.priceSpecification.priceCurrency, 'BOB');
      assert.ok(oferta.url.startsWith('https://datosbolivia.com/servicios?plan='), oferta.url);
    }
    assert.equal(mensual.priceSpecification.unitCode, 'MON');
    assert.equal(anual.priceSpecification.unitCode, 'ANN');
    // UN/CEFACT: ANN es un año; billingDuration 12 con ANN diria «doce años».
    assert.equal(anual.priceSpecification.billingDuration, 1);
    assert.equal(mensual.priceSpecification.billingDuration, 1);
  });
});

test('el JSON-LD se arma de los planes que recibe y no ofrece un plan sin precio fijo', () => {
  const ld = planesJsonLd('https://x.test', [{ ...porCodigo('analista'), mensual: 999, anual: 9990 }]);
  assert.equal(ld.itemListElement[0].item.offers[0].price, 999);
  // Un plan sin precio fijo no se ofrece: no hay oferta que anunciar.
  assert.equal(planesJsonLd('https://x.test', [{ ...porCodigo('analista'), anual: null }]).itemListElement.length, 0);
  // Un plan «desde» (precio piso) tampoco: publicaría el piso como si fuera el precio.
  assert.equal(planesJsonLd('https://x.test', [{ ...porCodigo('analista'), desde: true }]).itemListElement.length, 0);
});

test('el JSON-LD para <script> no deja pasar «</script>»', () => {
  const texto = jsonLdParaScript({ a: '</script><b>' });
  assert.ok(!texto.includes('<'));
  assert.deepEqual(JSON.parse(texto), { a: '</script><b>' });
});

/* ------------------------------------------------------ páginas y textos */

/**
 * Todo el código de `src/`: la barrida «solo Yape» y la de «ningún precio a mano»
 * recorren el árbol entero y no una lista de archivos que se queda atrás cuando
 * nace un archivo nuevo. Lo que NO se mira está en las dos listas de abajo, con
 * su motivo; una exclusión que ya no hace falta (el archivo no existe o ya no
 * tiene lo que la justificaba) falla la prueba para que la lista no se pudra.
 */
const EXTENSIONES = /\.(?:tsx?|mjs|js|json|css)$/u;
function archivosDeSrc(carpeta = 'src') {
  return fs.readdirSync(path.join(RAIZ, carpeta), { withFileTypes: true }).flatMap((entrada) => {
    const ruta = `${carpeta}/${entrada.name}`;
    if (entrada.isDirectory()) return archivosDeSrc(ruta);
    return EXTENSIONES.test(entrada.name) ? [ruta] : [];
  });
}
const ARCHIVOS = archivosDeSrc();

/** `true`: el archivo entero no se mira; una expresión: se permiten las líneas que la cumplan. Cada una con su motivo. */
const EXCLUIDOS_YAPE = new Map([
  // Conjuntos de datos y ruido de nombres: nada de cobro.
  ['src/data/', true], // datasets (macro, clima, automotor, personas) y no textos del sitio
  ['src/app/globals.css', /clima-stripes/u], // «stripes» de las franjas climáticas
  ['src/components/climate-figures.tsx', true], // ClimateStripes
  ['src/components/climate-page.tsx', /stripe/iu], // ClimateStripes
  // Macro, BCB y fiscal: «transferencias», «depósitos» y «efectivo» como conceptos económicos.
  ['src/lib/bcb-titles.ts', true],
  ['src/components/accounts-panorama.tsx', true],
  ['src/lib/public-accounts-board.ts', true],
  ['src/lib/institutions-board.ts', true],
  ['src/lib/indicator-glossary.ts', true],
  ['src/lib/tax-norms.ts', true],
  ['src/lib/environment-board.ts', /efectivo/iu],
  ['src/components/environment-explorer.tsx', true],
  ['src/components/automotive-study-page.tsx', /costo efectivo/iu],
  // Vocabularios de comercio de terceros (ventas en vivo, aduana): las formas de pago DE ELLOS, no las del sitio.
  ['src/lib/live-commerce-board.ts', true],
  ['src/components/trade-vocabulary.ts', true],
  // Palabras clave y variables: «depósito» de logística, `glosa` como nombre de variable.
  ['src/lib/place-sectors.ts', /DEPOSITO/u],
  ['src/lib/asistente/alcance.ts', /depositos/u],
  ['src/lib/asistente/paquetes.ts', /\bglosa\b/u],
  // «Efectivo» en el sentido de «vigente»: estado efectivo, tema efectivo.
  ['src/components/admin/clientes.tsx', /estado guardado, no el efectivo/u],
  ['src/components/theme-toggle.tsx', /tema efectivo/u],
  // Nombre de un instrumento de la bolsa (DPF), no una forma de pago.
  ['src/lib/bbv-yields.ts', /plazo fijo/u],
  ['src/lib/cuenta/admin.ts', /estado efectivo/u],
  ['src/app/admin/(private)/downloads/page.tsx', /transferencia completa/u],
]);

/** Montos en bolivianos que el sitio escribe como DATO (macro, impuestos, fletes), no como precio de un plan. */
const EXCLUIDOS_PRECIO = new Map([
  ['src/data/', true],
  ['src/components/accounts-panorama.tsx', true], // gasto público y PIB
  ['src/components/accounts-revenue.tsx', true], // cuadro de ingresos del Estado
  ['src/lib/public-accounts-board.ts', true],
  ['src/components/business-owners-explorer.tsx', true], // umbral del impuesto a las grandes fortunas y tipo de cambio
  ['src/components/freight-references.tsx', true], // fletes citados de la prensa
  ['src/lib/tax-norms.ts', true], // normas impositivas
  // El tipo de cambio oficial fijo (6,96 Bs por dólar hasta el 27-jun-2026): un dato de mercado, no un precio de plan.
  ['src/components/currencies-explorer.tsx', /6,96 Bs/u],
  ['src/components/fx-summary.tsx', /6,96 Bs/u],
]);

/** Las líneas de `texto` que cumplen `buscado` y que la exclusión de `ruta` no permite. */
function lineasQue(ruta, texto, buscado, excluidos) {
  const excepcion = [...excluidos].find(([prefijo]) => ruta === prefijo || (prefijo.endsWith('/') && ruta.startsWith(prefijo)))?.[1];
  if (excepcion === true) return [];
  return texto
    .split('\n')
    .map((linea, i) => ({ linea, numero: i + 1 }))
    .filter(({ linea }) => buscado.test(linea) && !(excepcion instanceof RegExp && excepcion.test(linea)));
}

const sinComentarios = (texto) => texto.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** Cada exclusión debe seguir existiendo y seguir haciendo falta. */
function exclusionesVigentes(excluidos, buscado, preparar = (texto) => texto) {
  const obsoletas = [];
  for (const [prefijo, permiso] of excluidos) {
    const archivos = ARCHIVOS.filter((ruta) => ruta === prefijo || (prefijo.endsWith('/') && ruta.startsWith(prefijo)));
    if (archivos.length === 0) obsoletas.push(`${prefijo}: ya no existe`);
    else if (!archivos.some((ruta) => preparar(leer(ruta)).split('\n').some((linea) => buscado.test(linea)))) {
      obsoletas.push(`${prefijo}: ya no tiene nada que excluir`);
    }
  }
  return obsoletas;
}

/** «Bs 150», «Bs. 150», «BOB 150», «150 Bs», «150 BOB»: cualquier forma de escribir un monto en bolivianos. */
const BS_CON_CIFRA = /\b(?:Bs\.?|BOB)\s*\d|\d\s*(?:Bs\.?|BOB)\b/u;
const PROHIBIDO_EN_COBRO =
  /transferencia|dep[oó]sito|cuenta bancaria|cuenta de ahorros|pagar en (?:el )?banco|ir al banco|ventanilla|tarjeta de (?:cr[eé]dito|d[eé]bito)|stripe|paypal|efectivo|formas? de pago|PAGO_BANCO|\bglosa\b/iu;

test('las barridas atrapan las formas de escribir un monto y las de nombrar otro medio de pago', () => {
  for (const monto of ['Bs 150', 'Bs. 150', 'Bs.150', 'BOB 150', 'BOB150', '150 Bs', '150 Bs.', '1.500 BOB']) {
    assert.match(monto, BS_CON_CIFRA, monto);
  }
  for (const no of ['Bs', 'Bolivia 2026', 'bs de campo', 'BOB el constructor']) assert.doesNotMatch(no, BS_CON_CIFRA, no);
  for (const medio of ['pagar en el banco', 'Ir al banco', 'en ventanilla', 'cuenta de ahorros', 'un depósito', 'cuenta bancaria', 'transferencia']) {
    assert.match(medio, PROHIBIDO_EN_COBRO, medio);
  }
  assert.doesNotMatch('Pagar por Yape con el QR y el número de operación.', PROHIBIDO_EN_COBRO);
});

test('la barrida recorre todo src/: hay cientos de archivos y los de cobro están dentro', () => {
  assert.ok(ARCHIVOS.length > 300, `solo ${ARCHIVOS.length} archivos`);
  for (const ruta of ['src/app/servicios/page.tsx', 'src/lib/cobro-puro.ts', 'src/app/api/servicios/contacto/route.ts', 'src/lib/plans.ts']) {
    assert.ok(ARCHIVOS.includes(ruta), ruta);
  }
});

test('ninguna página ni módulo de src/ escribe un precio a mano: salen de la constante', () => {
  const infractores = [];
  for (const ruta of ARCHIVOS.filter((r) => /\.tsx?$/u.test(r))) {
    for (const { linea, numero } of lineasQue(ruta, sinComentarios(leer(ruta)), BS_CON_CIFRA, EXCLUIDOS_PRECIO)) {
      infractores.push(`${ruta}:${numero} → ${linea.trim().slice(0, 120)}`);
    }
  }
  assert.deepEqual(infractores, [], 'un monto en bolivianos escrito a mano (si es un dato y no un precio, agregarlo a EXCLUIDOS_PRECIO con su motivo)');
  assert.deepEqual(exclusionesVigentes(EXCLUIDOS_PRECIO, BS_CON_CIFRA, sinComentarios), []);
});

/** Las notas de docs/ pueden decir que NO hay transferencia; el código y los textos del sitio no la nombran. */
test('solo Yape: ningún archivo de src/ nombra transferencia, depósito, tarjeta, Stripe, PayPal, efectivo ni formas de pago', () => {
  const infractores = [];
  for (const ruta of ARCHIVOS) {
    for (const { linea, numero } of lineasQue(ruta, leer(ruta), PROHIBIDO_EN_COBRO, EXCLUIDOS_YAPE)) {
      infractores.push(`${ruta}:${numero} → ${linea.trim().slice(0, 120)}`);
    }
  }
  assert.deepEqual(infractores, [], 'otro medio de pago nombrado (si es ruido de otro tema, agregarlo a EXCLUIDOS_YAPE con su motivo)');
  assert.deepEqual(exclusionesVigentes(EXCLUIDOS_YAPE, PROHIBIDO_EN_COBRO), []);
});

/**
 * Frases con las que un texto del tablero prometería que NO revela si un correo ya
 * tenía cuenta. La lista de equipo sí lo delata (la fila «Sin activar» solo existe
 * si el núcleo creó al miembro: riesgo residual aceptado, docs §10), así que ninguna
 * pantalla, mensaje ni comentario puede prometer lo contrario.
 */
const PROMESA_DE_NO_REVELAR = new RegExp(
  [
    String.raw`no (?:le |te )?(?:dice|revela|indica|muestra|informa|distingue)[^.\n]{0,50}(?:ya )?(?:ten[ií]a|tiene|era|es|existe)[^.\n]{0,30}(?:cuenta|cliente)`,
    String.raw`no se (?:revela|dice|sabe|indica|muestra)[^.\n]{0,50}(?:ten[ií]a|tiene|era|es|existe)[^.\n]{0,30}(?:cuenta|cliente)`,
    String.raw`sin (?:revelar|decir|delatar)[^.\n]{0,40}(?:cuenta|cliente)`,
    String.raw`no (?:se )?(?:puede|podr[aá]) (?:saber|inferir|deducir|probar|distinguir)[^.\n]{0,60}(?:cuenta|cliente)`,
    String.raw`(?:indistinguible|imposible de distinguir)[^.\n]{0,60}(?:cuenta|cliente|correo)`,
  ].join('|'),
  'iu',
);

test('la frase buscada de «no revelar» atrapa las formas de prometerlo (y no las neutras)', () => {
  for (const promesa of [
    'Por seguridad esta pantalla no dice si ya tenía una cuenta.',
    'No revela si el correo ya tenía cuenta.',
    'no se sabe si ya era cliente',
    'La respuesta es indistinguible entre un correo nuevo y un cliente.',
    'No se puede saber si el correo es cliente.',
  ]) {
    assert.match(promesa, PROMESA_DE_NO_REVELAR, promesa);
  }
  assert.doesNotMatch('Si ese correo puede invitarse, le llegará la invitación con el enlace para fijar su contraseña.', PROMESA_DE_NO_REVELAR);
});

test('ningún texto de src/ promete que invitar no revela si el correo ya tenía cuenta', () => {
  const infractores = [];
  for (const ruta of ARCHIVOS.filter((r) => /\.tsx?$/u.test(r))) {
    for (const { linea, numero } of lineasQue(ruta, leer(ruta), PROMESA_DE_NO_REVELAR, new Map())) {
      infractores.push(`${ruta}:${numero} → ${linea.trim().slice(0, 140)}`);
    }
  }
  assert.deepEqual(infractores, [], 'una promesa de no revelar: la lista del equipo lo delata (docs §10); redactar sin prometerlo');
});

test('/servicios no promete «sin tope», «desde», «cotización» ni garantías de devolución', () => {
  for (const ruta of ['src/app/servicios/page.tsx', 'src/components/planes-escalera.tsx', 'src/lib/plans.ts']) {
    const sin = leer(ruta).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(sin, /sin tope/i, `${ruta}: sin tope`);
    assert.doesNotMatch(sin, /\bdesde Bs|desde \$|Pedir una cotizaci/i, `${ruta}: desde / cotización`);
    assert.doesNotMatch(sin, /reembolso|devoluci[oó]n|garant[ií]a de (?:devoluci|satisfacci)/i, `${ruta}: garantía`);
  }
});

test('la versión de los términos es la de la pantalla de activación y cambió con este texto', () => {
  assert.match(TERMS_VERSION, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(TERMS_VERSION >= '2026-12-06', 'los términos cambiaron el 6 de diciembre de 2026');
  assert.match(leer('src/app/terminos/page.tsx'), /const VERSION = TERMS_VERSION;/);
});
