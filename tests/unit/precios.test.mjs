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
    assert.equal(anual.priceSpecification.billingDuration, 12);
  });
});

test('el JSON-LD se arma de los planes que recibe y no ofrece un plan sin precio fijo', () => {
  const ld = planesJsonLd('https://x.test', [{ ...porCodigo('analista'), mensual: 999, anual: 9990 }]);
  assert.equal(ld.itemListElement[0].item.offers[0].price, 999);
  // Un plan sin precio fijo no se ofrece: no hay oferta que anunciar.
  assert.equal(planesJsonLd('https://x.test', [{ ...porCodigo('analista'), anual: null }]).itemListElement.length, 0);
});

test('el JSON-LD para <script> no deja pasar «</script>»', () => {
  const texto = jsonLdParaScript({ a: '</script><b>' });
  assert.ok(!texto.includes('<'));
  assert.deepEqual(JSON.parse(texto), { a: '</script><b>' });
});

/* ------------------------------------------------------ páginas y textos */

const PAGINAS = [
  'src/app/servicios/page.tsx',
  'src/components/planes-escalera.tsx',
  'src/components/servicios-form.tsx',
  'src/app/terminos/page.tsx',
  'src/app/cuenta/page.tsx',
  'src/lib/plans.ts',
  'src/lib/cuenta/avisos-puro.ts',
  'src/lib/cuenta/puro.ts',
  'src/app/servicios/api/page.tsx',
  'src/app/api/v1/openapi.json/route.ts',
  'src/lib/api-v1/guia.ts',
  'src/lib/api-v1/guia-fuentes.ts',
];

test('ninguna página escribe un precio a mano: salen de la constante', () => {
  for (const ruta of ['src/app/servicios/page.tsx', 'src/components/planes-escalera.tsx', 'src/components/servicios-form.tsx']) {
    const sin = leer(ruta).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(sin, /\bBs\s*\d/, `${ruta} escribe un monto en bolivianos`);
  }
});

/** Las notas de docs/ pueden decir que NO hay transferencia; el código y los textos del sitio no la nombran. */
test('solo Yape: ningún texto de cobro nombra transferencia, depósito, tarjeta, Stripe, PayPal, efectivo ni formas de pago', () => {
  const prohibido =
    /transferencia|dep[oó]sito|cuenta bancaria|tarjeta de (?:cr[eé]dito|d[eé]bito)|stripe|paypal|efectivo|formas? de pago|PAGO_BANCO|\bglosa\b/iu;
  for (const ruta of PAGINAS) {
    const texto = leer(ruta);
    const linea = texto.split('\n').findIndex((l) => prohibido.test(l));
    assert.equal(linea, -1, `${ruta}:${linea + 1} → ${texto.split('\n')[linea]?.trim()}`);
  }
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
