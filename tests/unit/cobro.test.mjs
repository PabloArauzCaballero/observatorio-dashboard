/*
 * El cobro por Yape: código de pedido, datos de pago, monto escrito, referencia,
 * límite del acuse, fecha sugerida y correos de un pedido.
 *
 * Correr con: node --test tests/unit/cobro.test.mjs
 *
 * Ninguna prueba depende de que exista `public/cobro/`: el QR se simula con una
 * función `existeEnPublic` y, donde se toca disco, con un directorio temporal.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  MONTO_MAXIMO,
  PAGO_DEFAULTS,
  PAGO_VARIABLES,
  PAGO_VARIABLES_OPCIONALES,
  acuseCorreo,
  avisoOperadorCorreo,
  claveCorreo,
  claveReferencia,
  coberturaSugerida,
  copiarTexto,
  cotejarMonto,
  formatAmount,
  isOrderCode,
  lineaDePrecio,
  montoExacto,
  orderCode,
  pagoEstado,
  parseAmount,
  precioDeLista,
  qrUrlValida,
  referenciaRepetida,
  rutaPublicaDeQr,
  sumarMeses,
} from '../../src/lib/cobro-puro.ts';
import { PLANS } from '../../src/lib/plans.ts';

/** Planes de fixture: las pruebas de lógica no dependen de los precios de plans.ts. */
const PLANES = [
  { code: 'gratis', mensual: 0, anual: 0 },
  { code: 'basico', mensual: 100, anual: 1000 },
  { code: 'piso', mensual: 5000, anual: null, desde: true },
  { code: 'fijo', mensual: 1500, anual: 15000 },
];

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

test('el código no se repite entre veinte mil identificadores (la entrada es fija, no aleatoria)', () => {
  const vistos = new Set();
  for (let i = 0; i < 20_000; i += 1) vistos.add(orderCode(`pedido-${String(i).padStart(6, '0')}`));
  assert.equal(vistos.size, 20_000);
});

/* ------------------------------------------------------- datos de pago */

test('sin variables el pago queda configurado con los valores por defecto, sin banco ni WhatsApp', () => {
  const estado = pagoEstado({});
  assert.equal(estado.configurado, true);
  assert.deepEqual(estado.datos, {
    qrUrl: '/cobro/yape-qr-tarjeta.png',
    beneficiario: 'Pablo Arauz Caballero',
    medio: 'Yape',
    whatsapp: null,
    correo: null,
  });
  assert.deepEqual(PAGO_DEFAULTS, { qrUrl: '/cobro/yape-qr-tarjeta.png', beneficiario: 'Pablo Arauz Caballero', medio: 'Yape' });
  assert.ok(!('banco' in estado.datos), 'no hay banco: el único medio es Yape');
  assert.ok(![...PAGO_VARIABLES, ...PAGO_VARIABLES_OPCIONALES].includes('SERVICIOS_PAGO_BANCO'));
});

test('las variables reemplazan los valores por defecto y las vacías no los borran', () => {
  const estado = pagoEstado({
    SERVICIOS_QR_URL: 'https://cdn.example.com/qr.png',
    SERVICIOS_PAGO_BENEFICIARIO: '  Empresa   de ejemplo ',
    SERVICIOS_PAGO_MEDIO: 'Yape Empresas',
  });
  assert.equal(estado.configurado, true);
  assert.equal(estado.datos.qrUrl, 'https://cdn.example.com/qr.png');
  assert.equal(estado.datos.beneficiario, 'Empresa de ejemplo');
  assert.equal(estado.datos.medio, 'Yape Empresas');

  const vacias = pagoEstado({ SERVICIOS_QR_URL: '  ', SERVICIOS_PAGO_BENEFICIARIO: '', SERVICIOS_PAGO_MEDIO: undefined });
  assert.equal(vacias.configurado, true);
  assert.equal(vacias.datos.qrUrl, PAGO_DEFAULTS.qrUrl);
  assert.equal(vacias.datos.beneficiario, PAGO_DEFAULTS.beneficiario);
});

test('WhatsApp y correo son opcionales: aparecen si son válidos y no bloquean si faltan o están mal', () => {
  const con = pagoEstado({ SERVICIOS_WHATSAPP: '+591 70000000', SERVICIOS_CORREO: 'ventas@example.com' });
  assert.equal(con.configurado, true);
  assert.equal(con.datos.whatsapp, '59170000000');
  assert.equal(con.datos.correo, 'ventas@example.com');

  const mal = pagoEstado({ SERVICIOS_WHATSAPP: '123', SERVICIOS_CORREO: 'no es un correo' });
  assert.equal(mal.configurado, true);
  assert.equal(mal.datos.whatsapp, null);
  assert.equal(mal.datos.correo, null);
});

test('un valor inválido no se disimula con el valor por defecto: el pago queda en configuración y se nombra la variable', () => {
  for (const malo of ['javascript:alert(1)', 'data:image/svg+xml;base64,AAAA', '//evil.example/qr.png', 'http://x.example/qr.png', 'qr.png', '/a b.png']) {
    const estado = pagoEstado({ SERVICIOS_QR_URL: malo });
    assert.equal(estado.configurado, false, malo);
    assert.deepEqual([...estado.faltan], ['SERVICIOS_QR_URL']);
  }
  assert.deepEqual([...pagoEstado({ SERVICIOS_PAGO_BENEFICIARIO: 'X' }).faltan], ['SERVICIOS_PAGO_BENEFICIARIO']);
  assert.deepEqual([...pagoEstado({ SERVICIOS_PAGO_MEDIO: 'Y' }).faltan], ['SERVICIOS_PAGO_MEDIO']);
  assert.equal(qrUrlValida('/cobro/yape-qr-tarjeta.png'), true);
  assert.equal(qrUrlValida('https://cdn.example.com/qr.png'), true);
});

test('un QR local que no existe deja el pago «en configuración»; uno https no se busca en disco', () => {
  const ausente = '/cobro/fixture-que-no-existe.png';
  const existe = (ruta) => ruta === 'cobro/fixture-que-existe.png';

  const sinArchivo = pagoEstado({ SERVICIOS_QR_URL: ausente }, existe);
  assert.equal(sinArchivo.configurado, false);
  assert.deepEqual([...sinArchivo.faltan], ['SERVICIOS_QR_URL']);

  assert.equal(pagoEstado({ SERVICIOS_QR_URL: '/cobro/fixture-que-existe.png' }, existe).configurado, true);
  assert.equal(pagoEstado({ SERVICIOS_QR_URL: '/cobro/fixture-que-existe.png?v=2' }, existe).configurado, true, 'la consulta no cuenta');

  let consultas = 0;
  const cuenta = () => {
    consultas += 1;
    return false;
  };
  assert.equal(pagoEstado({ SERVICIOS_QR_URL: 'https://cdn.example.com/qr.png' }, cuenta).configurado, true);
  assert.equal(consultas, 0);

  // Sin función de comprobación (el navegador) no se pregunta por archivos.
  assert.equal(pagoEstado({ SERVICIOS_QR_URL: ausente }).configurado, true);
});

test('la comprobación de archivo funciona sobre un directorio real de fixture, sin tocar public/', () => {
  const raiz = mkdtempSync(join(tmpdir(), 'cobro-fixture-'));
  try {
    mkdirSync(join(raiz, 'cobro'));
    writeFileSync(join(raiz, 'cobro', 'qr-de-prueba.png'), 'no es un png de verdad');
    const existe = (ruta) => existsSync(join(raiz, ruta));
    assert.equal(pagoEstado({ SERVICIOS_QR_URL: '/cobro/qr-de-prueba.png' }, existe).configurado, true);
    assert.equal(pagoEstado({ SERVICIOS_QR_URL: '/cobro/otro-que-no-esta.png' }, existe).configurado, false);
  } finally {
    rmSync(raiz, { recursive: true, force: true });
  }
});

test('la ruta del QR relativa a public/ no puede salirse de public/', () => {
  assert.equal(rutaPublicaDeQr('/cobro/yape-qr-tarjeta.png'), 'cobro/yape-qr-tarjeta.png');
  assert.equal(rutaPublicaDeQr('/cobro/a.png?v=3#x'), 'cobro/a.png');
  assert.equal(rutaPublicaDeQr('https://cdn.example.com/qr.png'), null);
  for (const mala of ['//evil/x.png', '/../etc/passwd', '/cobro/../../secreto', '/cobro/%2e%2e/x.png', '/a\\b.png', '/', '/%E0%A4%A']) {
    assert.equal(rutaPublicaDeQr(mala), null, mala);
  }
  // Una ruta que se sale nunca llega a preguntarse a disco: el pago queda en configuración.
  let preguntas = 0;
  const estado = pagoEstado({ SERVICIOS_QR_URL: '/cobro/%2e%2e/x.png' }, () => {
    preguntas += 1;
    return true;
  });
  assert.equal(estado.configurado, false);
  assert.equal(preguntas, 0);
});

/* ---------------------------------------------------------- monto */

test('parseAmount lee el formato boliviano: punto de miles, coma decimal', () => {
  const casos = [
    ['350', 350],
    ['350,00', 350],
    ['350,5', 350.5],
    ['0,50', 0.5],
    ['1.250,50', 1250.5],
    ['1.250', 1250],
    ['14.000', 14000],
    ['1.000.000', 1_000_000],
    ['350.5', 350.5],
    ['350.50', 350.5],
    ['0.5', 0.5],
    ['Bs 3.500,00', 3500],
    [' 1 250,00 ', 1250],
  ];
  for (const [texto, esperado] of casos) {
    const leido = parseAmount(texto);
    assert.equal(leido.ok, true, texto);
    assert.equal(leido.value, esperado, texto);
  }
});

test('«1,250», «0.500» y «01.250» no se adivinan: se rechazan', () => {
  const leido = parseAmount('1,250');
  assert.equal(leido.ok, false);
  assert.match(leido.reason, /dos maneras/u);
  for (const texto of ['3,500', '1,250.50', '1,250,000', '1.250,505', '0.500', '01.250', '00,50', '0350', '0.500,00']) {
    assert.equal(parseAmount(texto).ok, false, texto);
  }
});

test('parseAmount rechaza lo que no es un monto, lo que no cabe y el infinito', () => {
  const rechazados = ['', 'abc', '0', '0,00', '-350', '12.34.56', '1.2.3', '1,2,3', '350,', ',50', '1e3', '35 0 ,0 0 0', 'Infinity', 'NaN'];
  for (const texto of rechazados) assert.equal(parseAmount(texto).ok, false, `«${texto}»`);
  assert.equal(parseAmount('9'.repeat(400)).ok, false, 'más de 308 cifras no se vuelve Infinity');
  assert.equal(parseAmount('1'.repeat(21)).ok, false);
  assert.equal(parseAmount(`${'9'.repeat(15)},99`).ok, false);
});

test('el tope máximo se acepta exacto y se rechaza al pasarlo', () => {
  assert.equal(MONTO_MAXIMO, 10_000_000);
  assert.equal(parseAmount('10.000.000').value, 10_000_000);
  const sobra = parseAmount('10.000.001');
  assert.equal(sobra.ok, false);
  assert.match(sobra.reason, /no puede pasar/u);
});

test('formatAmount escribe lo que parseAmount lee', () => {
  assert.equal(formatAmount(350), '350,00');
  assert.equal(formatAmount(1250.5), '1.250,50');
  assert.equal(formatAmount(14000), '14.000,00');
  for (const valor of [0.5, 350, 1250.5, 3500, 14000, 1_000_000.25]) {
    assert.equal(parseAmount(formatAmount(valor)).value, valor);
  }
});

/* ----------------------------------------------------------- precios */

test('el monto exacto sale del precio recibido: sin precio fijo no hay monto que mostrar con el QR', () => {
  assert.equal(montoExacto(precioDeLista(PLANES, 'basico', 'MONTHLY')), 100);
  assert.equal(montoExacto(precioDeLista(PLANES, 'basico', 'ANNUAL')), 1000);
  assert.equal(montoExacto(precioDeLista(PLANES, 'fijo', 'MONTHLY')), 1500, 'un plan con precio fijo lo muestra, sea cual sea su nombre');
  assert.equal(montoExacto(precioDeLista(PLANES, 'piso', 'MONTHLY')), null, 'un piso «desde» no es un monto exacto');
  assert.equal(montoExacto(precioDeLista(PLANES, 'piso', 'ANNUAL')), null, 'sin precio anual se cotiza');
  assert.equal(montoExacto(precioDeLista(PLANES, 'a-medida', 'MONTHLY')), null);
  assert.equal(montoExacto(precioDeLista(PLANES, 'gratis', 'MONTHLY')), null);
  assert.equal(montoExacto(null), null);
});

test('el precio de lista sale de los planes y el cotejo marca lo distinto', () => {
  const basico = precioDeLista(PLANES, 'basico', 'MONTHLY');
  assert.deepEqual(basico, { monto: 100, desde: false });
  assert.equal(cotejarMonto(100, basico), 'igual');
  assert.equal(cotejarMonto(0.01, basico), 'distinto', 'Bs 0,01 no activa un año');
  assert.equal(cotejarMonto(1000, basico), 'distinto');

  const piso = precioDeLista(PLANES, 'piso', 'MONTHLY');
  assert.deepEqual(piso, { monto: 5000, desde: true });
  assert.equal(cotejarMonto(8000, piso), 'igual', '«desde» es un piso');
  assert.equal(cotejarMonto(4000, piso), 'distinto');
  assert.equal(cotejarMonto(50_000, precioDeLista(PLANES, 'piso', 'ANNUAL')), 'sin-lista');
});

test('la línea de precio escribe mensual y anual', () => {
  assert.equal(lineaDePrecio(PLANES, 'basico'), 'Bs 100 por mes o Bs 1.000 por año');
  assert.equal(lineaDePrecio(PLANES, 'piso'), 'desde Bs 5.000 por mes');
  assert.equal(lineaDePrecio(PLANES, 'a-medida'), null);
});

test('los planes reales y el cobro cuentan lo mismo: monto exacto solo donde hay precio fijo', () => {
  for (const plan of PLANS.filter((p) => p.code !== 'gratis')) {
    for (const [periodo, valor] of [['MONTHLY', plan.mensual], ['ANNUAL', plan.anual]]) {
      const precio = precioDeLista(PLANS, plan.code, periodo);
      const esperado = valor !== null && valor > 0 && plan.desde !== true ? valor : null;
      assert.equal(montoExacto(precio), esperado, `${plan.code} ${periodo}`);
    }
    // Lo que se vende no puede figurar a la vez como incluido y como «próximamente».
    for (const linea of plan.proximamente) assert.ok(!plan.incluye.includes(linea), `${plan.code}: «${linea}»`);
  }
  assert.equal(precioDeLista(PLANS, 'gratis', 'MONTHLY'), null);
  assert.equal(precioDeLista(PLANS, 'a-medida', 'MONTHLY'), null);
});

/* -------------------------------------------------------- referencia */

test('la clave de referencia es la del núcleo: NFKC, minúsculas, solo letras y dígitos ASCII', () => {
  assert.equal(claveReferencia('AB-12 34'), 'ab1234');
  assert.equal(claveReferencia('ab1234'), 'ab1234');
  assert.equal(claveReferencia('ab​1234'), 'ab1234', 'el ancho cero no hace distinta una referencia');
  assert.equal(claveReferencia('１２３４５６'), '123456', 'dígitos de ancho completo');
  assert.equal(claveReferencia('ÁB-12'), 'b12', 'una letra fuera de ASCII se descarta, no se disfraza');
  assert.equal(claveReferencia('  --  '), '');
});

test('una referencia repetida se reconoce sin importar mayúsculas, espacios ni guiones; solo avisa', () => {
  const pagos = [{ reference: 'DB-AB23-CD45' }, { reference: null }, { reference: 'Op 98765-4321', kind: 'PAYMENT' }];
  assert.equal(referenciaRepetida(' db ab23 cd45 ', pagos), true);
  assert.equal(referenciaRepetida('DBAB23CD45', pagos), true, 'quitar los guiones tampoco la hace nueva');
  assert.equal(referenciaRepetida('op987654321', pagos), true);
  assert.equal(referenciaRepetida('DB-ZZZZ-2222', pagos), false);
  assert.equal(referenciaRepetida('', pagos), false);
  assert.equal(referenciaRepetida('--', pagos), false, 'una referencia sin letras ni dígitos no se compara');
});

test('la fila de un reverso no cuenta como referencia gastada, y tampoco el pago anulado: el núcleo la libera', () => {
  // El libro como lo manda el núcleo: el reverso nombra al pago (`reversesPaymentId`) y el pago a su reverso.
  const pagos = [
    { subscriberPaymentId: 'p1', reference: 'OP-123456', kind: 'PAYMENT', reversedByPaymentId: 'r1' },
    { subscriberPaymentId: 'r1', reference: 'OP-123456', kind: 'REVERSAL', reversesPaymentId: 'p1' },
    { subscriberPaymentId: 'r2', reference: 'ANULACION-9', kind: 'REVERSAL' },
    { subscriberPaymentId: 'p2', reference: 'OP-777777', kind: 'PAYMENT' },
  ];
  assert.equal(referenciaRepetida('op123456', pagos), false, 'el pago anulado libera su referencia: puede registrarse de nuevo');
  assert.equal(referenciaRepetida('anulacion9', pagos), false, 'la fila del reverso no es un pago');
  assert.equal(referenciaRepetida('op777777', pagos), true, 'un pago en pie sí gasta su referencia');
});

test('un pago anulado solo por lo que dice su reverso (sin marca propia) tampoco gasta su referencia', () => {
  const pagos = [
    { subscriberPaymentId: 'p1', reference: 'OP-555555', kind: 'PAYMENT' },
    { subscriberPaymentId: 'r1', reference: 'OP-555555', kind: 'REVERSAL', reversesPaymentId: 'p1' },
  ];
  assert.equal(referenciaRepetida('OP-555555', pagos), false);
  // Si otro pago en pie usó la misma referencia, sigue repetida (no puede pasar en el núcleo, pero el aviso no se calla).
  assert.equal(referenciaRepetida('OP-555555', [...pagos, { subscriberPaymentId: 'p3', reference: 'op 555555', kind: 'PAYMENT' }]), true);
});

/* ------------------------------------------------------- portapapeles */

test('copiarTexto usa el portapapeles del navegador si existe', async () => {
  const copiados = [];
  const clipboard = { writeText: async (texto) => void copiados.push(texto) };
  let plan_b = 0;
  assert.equal(await copiarTexto('DB-AB23-CD45', { clipboard, execCommand: () => (plan_b += 1) > 0 }), true);
  assert.deepEqual(copiados, ['DB-AB23-CD45']);
  assert.equal(plan_b, 0);
});

test('copiarTexto sin navigator.clipboard (página http) cae al plan B y nunca lanza', async () => {
  const copiados = [];
  const planB = (texto) => {
    copiados.push(texto);
    return true;
  };
  assert.equal(await copiarTexto('X', { clipboard: undefined, execCommand: planB }), true);
  assert.equal(await copiarTexto('Y', { clipboard: null, execCommand: planB }), true);
  assert.equal(await copiarTexto('Z', { clipboard: {}, execCommand: planB }), true, 'clipboard sin writeText');
  assert.deepEqual(copiados, ['X', 'Y', 'Z']);

  const rechaza = { writeText: async () => Promise.reject(new Error('permiso denegado')) };
  assert.equal(await copiarTexto('W', { clipboard: rechaza, execCommand: planB }), true);

  assert.equal(await copiarTexto('V', {}), false);
  assert.equal(await copiarTexto('V', { clipboard: rechaza, execCommand: () => false }), false);
  assert.equal(await copiarTexto('V', { execCommand: () => { throw new Error('no soportado'); } }), false);
});

/* ------------------------------------------------------ límite del acuse */

test('la clave del correo junta las variantes de un mismo buzón', () => {
  const misma = ['Ana.Perez@gmail.com', 'anaperez@gmail.com', 'ana.perez+oferta@gmail.com', 'a.n.a.p.e.r.e.z@googlemail.com', ' ANAPEREZ+x@Gmail.COM '];
  for (const correo of misma) assert.equal(claveCorreo(correo), 'anaperez@gmail.com', correo);
  assert.equal(claveCorreo('ana.perez+a@empresa.com.bo'), 'ana.perez@empresa.com.bo', 'fuera de Gmail los puntos importan');
  assert.notEqual(claveCorreo('ana@empresa.com'), claveCorreo('ana@otra.com'));
  assert.equal(claveCorreo('ana​@empresa.com'), 'ana@empresa.com');
  assert.equal(claveCorreo('ＡＮＡ@empresa.com'), 'ana@empresa.com', 'NFKC');
  assert.equal(claveCorreo('ana@gmail。com'), 'ana@gmail.com', 'el punto ideográfico es un punto');
  assert.equal(claveCorreo('a.na@gmail。com'), 'ana@gmail.com');
  assert.equal(claveCorreo('ana@gmail.com\u0000'), 'ana@gmail.com', 'un NUL final no cambia de buzón');
  assert.equal(claveCorreo('ana@gmail.com\n'), 'ana@gmail.com');
  assert.equal(claveCorreo('sin-arroba'), 'sin-arroba');
  assert.equal(claveCorreo('ana@gmail.com.'), 'ana@gmail.com', 'el punto final del dominio (forma absoluta) es el mismo buzón');
  assert.equal(claveCorreo('Ana@GoogleMail.com..'), 'ana@gmail.com');
  assert.equal(claveCorreo('ana@empresa.com.'), 'ana@empresa.com');
  assert.equal(claveCorreo('+solo@x.com'), '+solo@x.com', 'un «+» al comienzo no es una etiqueta');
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
  assert.equal(coberturaSugerida('2026-12-20T03:59:59Z', 'MONTHLY', ahora), '2027-01-19');
  assert.equal(coberturaSugerida('2026-10-01T03:59:59Z', 'MONTHLY', ahora), '2027-01-06');
  assert.equal(coberturaSugerida(null, 'MONTHLY', ahora), '2027-01-06');
  assert.equal(coberturaSugerida('no es una fecha', 'ANNUAL', ahora), '2027-12-06');
  assert.equal(coberturaSugerida('2026-12-20T03:59:59Z', 'ANNUAL', ahora), '2027-12-19');
  assert.equal(coberturaSugerida(null, 'MONTHLY', Date.parse('2026-12-07T02:00:00Z')), '2027-01-06');
});

/* ------------------------------------------------------------- correos */

test('el acuse es texto fijo más el código: nada de lo escrito en el formulario entra al cuerpo', () => {
  const base = { codigo: 'DB-AB23-CD45', planNombre: 'Analista', precio: 'Bs 150 por mes', pago: pagoEstado({}) };
  const limpio = acuseCorreo(base);
  // Aunque un llamador pase datos de quien llenó el formulario, el acuse no los lee.
  const contaminado = acuseCorreo({
    ...base,
    nombre: 'Banco Falso S.A. <b>URGENTE</b>',
    fullName: 'Pague a la cuenta 123',
    mensaje: 'https://phishing.example/',
  });
  assert.deepEqual(contaminado, limpio);
  assert.ok(limpio.subject.includes('DB-AB23-CD45'));
  assert.ok(limpio.text.includes('Código de pedido: DB-AB23-CD45'));
  assert.ok(limpio.text.includes('Pago por Yape a nombre de Pablo Arauz Caballero'));
  assert.ok(limpio.text.includes('Bs 150 por mes'));
});

test('el acuse nombra solo las vías de contacto que están configuradas', () => {
  const base = { codigo: 'DB-AB23-CD45', planNombre: 'Analista', precio: 'Bs 150 por mes' };
  const sin = acuseCorreo({ ...base, pago: pagoEstado({}) });
  assert.ok(!sin.text.includes('WhatsApp'));
  assert.ok(!sin.text.includes('null'));
  assert.ok(!sin.text.includes('undefined'));

  const con = acuseCorreo({ ...base, pago: pagoEstado({ SERVICIOS_WHATSAPP: '+591 70000000', SERVICIOS_CORREO: 'ventas@example.com' }) });
  assert.ok(con.text.includes('ventas@example.com'));
  assert.ok(con.text.includes('+59170000000'));

  // Un plan que se cotiza no tiene monto que anunciar, aunque el pago esté configurado; y sin configuración tampoco.
  const cotiza = acuseCorreo({ ...base, precio: null, pago: pagoEstado({}) });
  assert.ok(!cotiza.text.includes('Pago por Yape a nombre de'));
  const sinPago = acuseCorreo({ ...base, pago: { configurado: false, faltan: ['SERVICIOS_QR_URL'] } });
  assert.ok(!sinPago.text.includes('Pago por Yape a nombre de'));
});

test('el aviso al operador lleva los datos del cliente, escapados en el HTML y sin saltos en el asunto', () => {
  const hostil = '<script>alert(1)</script> & "comillas" \'simples\'';
  const correo = avisoOperadorCorreo({
    codigo: 'DB-AB23-CD45',
    nombre: `Ana\nPérez ${hostil}`,
    correo: 'ana@example.com',
    organizacion: `Gremio ${hostil}`,
    telefono: null,
    planNombre: 'Profesional',
    mensaje: `Necesito la API. ${hostil}`,
  });
  assert.ok(correo.subject.includes('DB-AB23-CD45'));
  assert.ok(!/[\r\n]/u.test(correo.subject));
  assert.ok(correo.text.includes('ana@example.com'));
  assert.ok(correo.text.includes('Gremio'));
  assert.ok(correo.text.includes('Necesito la API.'));
  assert.ok(!correo.text.includes('Teléfono'));
  // En el HTML nada del cliente puede abrir una etiqueta.
  assert.ok(!correo.html.includes('<script'), 'el HTML no trae una etiqueta script');
  assert.ok(correo.html.includes('&lt;script&gt;'));
  assert.ok(correo.html.includes('&amp;'));
  assert.ok(correo.html.includes('&quot;comillas&quot;'));
  assert.ok(correo.html.includes('&#39;simples&#39;'));
  assert.ok(!/<(?!\/?(p|br)\b)[^>]*>/u.test(correo.html), 'solo <p> y <br> son etiquetas reales');
});
