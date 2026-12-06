/*
 * El cobro: código de pedido, datos de pago, monto escrito, fecha sugerida,
 * correos de un pedido y honestidad de la oferta.
 *
 * Correr con: node --test tests/unit/cobro.test.mjs
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  PAGO_VARIABLES,
  acuseCorreo,
  avisoOperadorCorreo,
  coberturaSugerida,
  cotejarMonto,
  formatAmount,
  isOrderCode,
  lineaDePrecio,
  orderCode,
  pagoEstado,
  parseAmount,
  precioDeLista,
  referenciaRepetida,
  sumarMeses,
} from '../../src/lib/cobro-puro.ts';
import { PLANS } from '../../src/lib/plans.ts';

/* ------------------------------------------------------------- código */

test('el código de pedido tiene la forma DB-XXXX-XXXX y sale siempre igual del mismo identificador', () => {
  const id = '3f2b8c1e-5d4a-4b7e-9c0f-1a2b3c4d5e6f';
  const code = orderCode(id);
  assert.match(code, /^DB-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/u);
  assert.equal(orderCode(id), code);
  assert.ok(isOrderCode(code));
  assert.ok(isOrderCode(code.toLowerCase()), 'se acepta en minúsculas: quien lo copia a mano no distingue');
  assert.ok(!isOrderCode('DB-0OIL-1234'), 'sin los símbolos que se confunden');
});

test('el código no se repite entre veinte mil pedidos', () => {
  const vistos = new Set();
  for (let i = 0; i < 20_000; i += 1) vistos.add(orderCode(randomUUID()));
  assert.equal(vistos.size, 20_000);
});

/* ------------------------------------------------------- datos de pago */

const ENTORNO = {
  SERVICIOS_QR_URL: '/cobro/qr.png',
  SERVICIOS_PAGO_BENEFICIARIO: 'Empresa de ejemplo S.R.L.',
  SERVICIOS_PAGO_BANCO: 'Banco de ejemplo',
  SERVICIOS_WHATSAPP: '+591 70000000',
  SERVICIOS_CORREO: 'ventas@example.com',
};

test('con las cinco variables el pago queda configurado y el WhatsApp se reduce a dígitos', () => {
  const estado = pagoEstado(ENTORNO);
  assert.equal(estado.configurado, true);
  assert.equal(estado.datos.whatsapp, '59170000000');
  assert.equal(estado.datos.qrUrl, '/cobro/qr.png');
});

test('sin configurar no hay datos: el estado nombra lo que falta y nunca inventa un valor', () => {
  const vacio = pagoEstado({});
  assert.equal(vacio.configurado, false);
  assert.deepEqual([...vacio.faltan], [...PAGO_VARIABLES]);
  assert.ok(!('datos' in vacio));
  for (const variable of PAGO_VARIABLES) {
    const sin = { ...ENTORNO, [variable]: undefined };
    const estado = pagoEstado(sin);
    assert.equal(estado.configurado, false, `sin ${variable}`);
    assert.deepEqual([...estado.faltan], [variable]);
  }
});

test('el QR solo puede ser una ruta del sitio o una dirección https', () => {
  for (const malo of ['javascript:alert(1)', 'data:image/svg+xml;base64,AAAA', '//evil.example/qr.png', 'http://x.example/qr.png', 'qr.png', '/a b.png']) {
    assert.equal(pagoEstado({ ...ENTORNO, SERVICIOS_QR_URL: malo }).configurado, false, malo);
  }
  assert.equal(pagoEstado({ ...ENTORNO, SERVICIOS_QR_URL: 'https://cdn.example.com/qr.png' }).configurado, true);
});

/* ---------------------------------------------------------- monto */

test('parseAmount lee el formato boliviano: punto de miles, coma decimal', () => {
  const casos = [
    ['350', 350],
    ['350,00', 350],
    ['350,5', 350.5],
    ['1.250,50', 1250.5],
    ['1.250', 1250],
    ['14.000', 14000],
    ['1.000.000', 1_000_000],
    ['350.5', 350.5],
    ['350.50', 350.5],
    ['Bs 3.500,00', 3500],
    [' 1 250,00 ', 1250],
  ];
  for (const [texto, esperado] of casos) {
    const leido = parseAmount(texto);
    assert.equal(leido.ok, true, texto);
    assert.equal(leido.value, esperado, texto);
  }
});

test('«1,250» no es 1,25: se rechaza por ambiguo en lugar de adivinar', () => {
  const leido = parseAmount('1,250');
  assert.equal(leido.ok, false);
  assert.match(leido.reason, /dos maneras/u);
  for (const texto of ['3,500', '1,250.50', '1,250,000', '1.250,505']) {
    assert.equal(parseAmount(texto).ok, false, texto);
  }
});

test('parseAmount rechaza lo que no es un monto', () => {
  for (const texto of ['', 'abc', '0', '0,00', '-350', '12.34.56', '1.2.3', '1,2,3', '350,', ',50', '1e3', '35 0 ,0 0 0']) {
    assert.equal(parseAmount(texto).ok, false, `«${texto}»`);
  }
});

test('formatAmount escribe lo que parseAmount lee', () => {
  assert.equal(formatAmount(350), '350,00');
  assert.equal(formatAmount(1250.5), '1.250,50');
  assert.equal(formatAmount(14000), '14.000,00');
  for (const valor of [0.5, 350, 1250.5, 3500, 14000, 1_000_000.25]) {
    assert.equal(parseAmount(formatAmount(valor)).value, valor);
  }
});

test('el precio de lista sale de los planes y el cotejo marca lo distinto', () => {
  const analista = precioDeLista(PLANS, 'analista', 'MONTHLY');
  assert.deepEqual(analista, { monto: 350, desde: false });
  assert.equal(precioDeLista(PLANS, 'analista', 'ANNUAL')?.monto, 3500);
  assert.equal(precioDeLista(PLANS, 'profesional', 'MONTHLY')?.monto, 1400);
  assert.equal(precioDeLista(PLANS, 'gratis', 'MONTHLY'), null);
  assert.equal(precioDeLista(PLANS, 'a-medida', 'MONTHLY'), null);

  assert.equal(cotejarMonto(350, analista), 'igual');
  assert.equal(cotejarMonto(0.01, analista), 'distinto', 'Bs 0,01 no activa un año');
  assert.equal(cotejarMonto(3500, analista), 'distinto');

  const institucional = precioDeLista(PLANS, 'institucional', 'MONTHLY');
  assert.deepEqual(institucional, { monto: 5000, desde: true });
  assert.equal(cotejarMonto(5000, institucional), 'igual');
  assert.equal(cotejarMonto(8000, institucional), 'igual', '«desde» es un piso');
  assert.equal(cotejarMonto(4000, institucional), 'distinto');
  const anualInstitucional = precioDeLista(PLANS, 'institucional', 'ANNUAL');
  assert.equal(anualInstitucional?.monto, null);
  assert.equal(cotejarMonto(50_000, anualInstitucional), 'sin-lista');
});

test('la línea de precio escribe mensual y anual', () => {
  assert.equal(lineaDePrecio(PLANS, 'analista'), 'Bs 350 por mes o Bs 3.500 por año');
  assert.equal(lineaDePrecio(PLANS, 'institucional'), 'desde Bs 5.000 por mes');
  assert.equal(lineaDePrecio(PLANS, 'a-medida'), null);
});

test('una referencia repetida se reconoce sin importar mayúsculas ni espacios', () => {
  const pagos = [{ reference: 'DB-AB23-CD45' }, { reference: null }];
  assert.equal(referenciaRepetida(' db-ab23-cd45 ', pagos), true);
  assert.equal(referenciaRepetida('DB-ZZZZ-2222', pagos), false);
  assert.equal(referenciaRepetida('', pagos), false);
});

/* --------------------------------------------------------------- fechas */

test('sumar meses recorta al último día del mes de llegada', () => {
  assert.equal(sumarMeses('2026-12-06', 1), '2027-01-06');
  assert.equal(sumarMeses('2027-01-31', 1), '2027-02-28');
  assert.equal(sumarMeses('2028-01-31', 1), '2028-02-29');
  assert.equal(sumarMeses('2026-12-06', 12), '2027-12-06');
});

test('la fecha sugerida parte del mayor entre hoy y la vigencia actual', () => {
  const ahora = Date.parse('2026-12-06T12:00:00Z'); // 06-dic, 08:00 en La Paz
  // Vigente hasta el 19-dic (La Paz): se suma al saldo, no se pierde.
  assert.equal(coberturaSugerida('2026-12-20T03:59:59Z', 'MONTHLY', ahora), '2027-01-19');
  // Vencida hace semanas: cuenta desde hoy.
  assert.equal(coberturaSugerida('2026-10-01T03:59:59Z', 'MONTHLY', ahora), '2027-01-06');
  // Sin vigencia (cuenta pendiente) o con un valor ilegible.
  assert.equal(coberturaSugerida(null, 'MONTHLY', ahora), '2027-01-06');
  assert.equal(coberturaSugerida('no es una fecha', 'ANNUAL', ahora), '2027-12-06');
  assert.equal(coberturaSugerida('2026-12-20T03:59:59Z', 'ANNUAL', ahora), '2027-12-19');
  // A las 22:00 del 06-dic en La Paz ya es 07-dic en Greenwich: sigue siendo 06.
  assert.equal(coberturaSugerida(null, 'MONTHLY', Date.parse('2026-12-07T02:00:00Z')), '2027-01-06');
});

/* ------------------------------------------------------------- correos */

test('el acuse lleva el código y solo muestra datos de pago si están configurados', () => {
  const base = { nombre: 'Ana <b>Pérez</b>', codigo: 'DB-AB23-CD45', planNombre: 'Analista', precio: 'Bs 350 por mes' };

  const sin = acuseCorreo({ ...base, pago: pagoEstado({}) });
  assert.ok(sin.subject.includes('DB-AB23-CD45'));
  assert.ok(sin.text.includes('Código de pedido: DB-AB23-CD45'));
  assert.ok(!sin.text.includes('Beneficiario'), 'sin configuración no se promete ningún dato de pago');
  assert.ok(!sin.text.includes('Banco'));

  const con = acuseCorreo({ ...base, pago: pagoEstado(ENTORNO) });
  assert.ok(con.text.includes('Beneficiario: Empresa de ejemplo S.R.L.'));
  assert.ok(con.text.includes('Bs 350 por mes'));
  assert.ok(con.text.includes('+59170000000'));
  assert.ok(!con.html.includes('<b>Pérez'), 'el nombre se escapa en el HTML');
  assert.ok(con.html.includes('&lt;b&gt;'));

  // Un plan que se cotiza no tiene monto que anunciar aunque el pago esté configurado.
  const cotiza = acuseCorreo({ ...base, precio: null, pago: pagoEstado(ENTORNO) });
  assert.ok(!cotiza.text.includes('Beneficiario'));
});

test('el aviso al operador trae el código, quién es y el mensaje, sin saltos de línea en el asunto', () => {
  const correo = avisoOperadorCorreo({
    codigo: 'DB-AB23-CD45',
    nombre: 'Ana\nPérez',
    correo: 'ana@example.com',
    organizacion: 'Gremio X',
    telefono: null,
    planNombre: 'Profesional',
    mensaje: 'Necesito la API.',
  });
  assert.ok(correo.subject.includes('DB-AB23-CD45'));
  assert.ok(!/[\r\n]/u.test(correo.subject));
  assert.ok(correo.text.includes('ana@example.com'));
  assert.ok(correo.text.includes('Gremio X'));
  assert.ok(correo.text.includes('Necesito la API.'));
  assert.ok(!correo.text.includes('Teléfono'));
});

/* ------------------------------------------------------ oferta honesta */

/** Lo que /servicios no puede vender como incluido mientras no exista. */
const NO_EXISTE = [/vistas guardadas/iu, /informe mensual/iu, /informe a pedido/iu, /informes? peri[oó]dicos?/iu, /volcado/iu];

test('ningún beneficio inexistente figura como incluido: va en «próximamente»', () => {
  for (const plan of PLANS) {
    for (const linea of plan.incluye) {
      for (const patron of NO_EXISTE) assert.ok(!patron.test(linea), `${plan.code}: «${linea}» no existe todavía`);
    }
    assert.ok(Array.isArray(plan.proximamente), plan.code);
    for (const linea of plan.proximamente) assert.ok(!plan.incluye.includes(linea));
  }
  const todo = PLANS.flatMap((plan) => plan.proximamente).join('|');
  for (const patron of NO_EXISTE) assert.ok(patron.test(todo), `${patron} sigue anunciado, rotulado`);
});
