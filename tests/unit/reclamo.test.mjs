/*
 * «Ya pagué»: el reclamo de pago por Yape con verificación del operador.
 *
 * Correr con: node --test tests/unit/reclamo.test.mjs
 *
 * Todo es puro o con dobles: ninguna prueba abre red, base ni correo. Lo que
 * prueban es lo que ESTE lado decide (qué se valida, qué se calcula, qué se
 * manda al núcleo, qué se dice al cliente y al operador); que el núcleo
 * conteste lo que aquí se supone lo prueban su propio CI y su contrato
 * (docs/endpoints/endpoints.md, migración 0111).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

await import('./_resolver-ts.mjs');
const puro = await import('../../src/lib/cuenta/reclamo-puro.ts');
const servicio = await import('../../src/lib/cuenta/reclamo-servicio.ts');
const aviso = await import('../../src/lib/cuenta/reclamo-aviso.ts');
const indice = await import('../../src/lib/cuenta/reclamo-indice.ts');
const cobro = await import('../../src/lib/cobro-puro.ts');
const adminPuro = await import('../../src/lib/cuenta/admin-puro.ts');
const cuentaPuro = await import('../../src/lib/cuenta/puro.ts');

const {
  normalizarCodigo,
  pedidoDeCodigo,
  esCodigoDeCuenta,
  validarOperacion,
  validarFecha,
  origenCanonico,
  cuerpoDelReclamo,
  reclamoRefusal,
  verificacionRefusal,
  siguienteEstado,
  estadoDelReclamo,
  etiquetaDelAviso,
  marcasDeReclamo,
  ordenarCola,
  precargaDePago,
  cuerpoDeVerificacion,
  motivoDeRechazo,
  avisoReclamoOperador,
  resumenReclamosOperador,
  pagoRecibidoCorreo,
  pagoRechazadoCorreo,
  pagoRecibidoSinPlanCorreo,
  textoDePagoVerificado,
  campoDelRechazo400,
  cuentaSinReactivar,
  mensajeDeVerificacion,
  planAdmiteAviso,
  decidirAviso,
  enlaceDeReclamo,
  enlaceAlSitio,
  fechaLarga,
  fechaHoraLarga,
  ORIGEN_SIN_DIRECCION,
} = puro;

const AHORA = Date.UTC(2026, 11, 6, 15, 0, 0);
const PEDIDO_ID = '4f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f';
const CUENTA_ID = '7d1c2a5e-3b4f-4c6d-8e9f-0a1b2c3d4e5f';
const CODIGO_PEDIDO = cobro.orderCode(PEDIDO_ID);
const CODIGO_CUENTA = cobro.orderCode(CUENTA_ID);

/* ------------------------------------------------------- código de pedido */

test('el alfabeto del código de pedido incluye la U y el comentario ya no dice lo contrario', () => {
  const fuente = readFileSync(new URL('../../src/lib/cobro-puro.ts', import.meta.url), 'utf8');
  assert.ok(!/Sin 0, 1, I, L, O ni U/u.test(fuente), 'el comentario falso sigue ahí');
  assert.match(fuente, /ALFABETO = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'/u);
  // Y el código real puede llevar U: se busca entre muchos identificadores.
  let conU = 0;
  for (let i = 0; i < 400 && conU === 0; i += 1) {
    if (cobro.orderCode(`${i.toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`).includes('U')) conU += 1;
  }
  assert.ok(conU > 0);
  assert.ok(cobro.isOrderCode('DB-UUUU-2222'));
});

test('normalizarCodigo perdona mayúsculas, espacios y guiones, y no perdona el alfabeto', () => {
  assert.equal(normalizarCodigo('db-2b3c-4d5e'), 'DB-2B3C-4D5E');
  assert.equal(normalizarCodigo(' DB 2B3C 4D5E '), 'DB-2B3C-4D5E');
  assert.equal(normalizarCodigo('DB2B3C4D5E'), 'DB-2B3C-4D5E');
  assert.equal(normalizarCodigo('DB-0B3C-4D5E'), null, 'el 0 no está en el alfabeto');
  assert.equal(normalizarCodigo('DB-2B3C-4D5'), null);
  assert.equal(normalizarCodigo('XX-2B3C-4D5E'), null);
  assert.equal(normalizarCodigo(undefined), null);
  assert.equal(normalizarCodigo('DB-2B3C-4D5E'.repeat(20)), null);
  // Es la misma forma que valida el núcleo y que genera el sitio.
  assert.equal(normalizarCodigo(CODIGO_PEDIDO), CODIGO_PEDIDO);
  assert.equal(normalizarCodigo(CODIGO_PEDIDO.toLowerCase()), CODIGO_PEDIDO);
});

test('el código tiene que corresponder a un pedido existente: orderCode(serviceInquiryId) === código', () => {
  const pedidos = [
    { serviceInquiryId: '11111111-1111-4111-8111-111111111111', planCode: 'analista' },
    { serviceInquiryId: PEDIDO_ID, planCode: 'profesional' },
  ];
  assert.equal(pedidoDeCodigo(CODIGO_PEDIDO, pedidos)?.planCode, 'profesional');
  assert.equal(pedidoDeCodigo(CODIGO_PEDIDO.toLowerCase(), pedidos)?.serviceInquiryId, PEDIDO_ID);
  // Un código con la forma correcta pero de ningún pedido no corresponde a nada.
  assert.equal(pedidoDeCodigo('DB-2222-2222', pedidos), null);
  assert.equal(pedidoDeCodigo('no es un código', pedidos), null);
  assert.equal(pedidoDeCodigo(CODIGO_PEDIDO, []), null);
});

test('esCodigoDeCuenta compara con orderCode(accountId) y nada más', () => {
  assert.equal(esCodigoDeCuenta(CODIGO_CUENTA, CUENTA_ID), true);
  assert.equal(esCodigoDeCuenta(CODIGO_CUENTA.toLowerCase(), CUENTA_ID), true);
  assert.equal(esCodigoDeCuenta(CODIGO_PEDIDO, CUENTA_ID), false);
  assert.equal(esCodigoDeCuenta('basura', CUENTA_ID), false);
});

/* ----------------------------------------------------- número de operación */

test('el número de operación usa la misma normalización que el libro (claveReferencia)', () => {
  const bueno = validarOperacion('  1234 5678-9012 ');
  assert.equal(bueno.ok, true);
  assert.equal(bueno.valor, '1234 5678-9012');
  assert.equal(bueno.clave, cobro.claveReferencia('1234 5678-9012'));
  assert.equal(bueno.clave, adminPuro.referenceKey('1234 5678-9012'));
  assert.equal(validarOperacion('AB12CD34').ok, true);
  assert.equal(validarOperacion('A'.repeat(32)).ok, false, 'un solo carácter repetido no es un número de operación');
  assert.equal(validarOperacion('ab'.repeat(16)).ok, false, 'solo dos caracteres distintos');
  assert.equal(validarOperacion('ab1'.repeat(10) + 'ab').ok, true, '32 caracteres con tres distintos y una cifra pasa');
});

test('el número de operación rechaza lo vacío, corto, largo, repetido y con marcas', () => {
  const razon = (valor) => {
    const leido = validarOperacion(valor);
    assert.equal(leido.ok, false, `debía rechazar ${JSON.stringify(valor)}`);
    return leido.razon;
  };
  assert.match(razon(''), /Falta el número/u);
  assert.match(razon('   '), /Falta el número/u);
  assert.match(razon(undefined), /Falta el número/u);
  assert.match(razon('12345'), /al menos 6/u);
  assert.match(razon('000000'), /repite casi las mismas/u);
  assert.match(razon('111111'), /repite casi las mismas/u);
  assert.match(razon('1'.repeat(65)), /64 caracteres/u);
  assert.match(razon('1a2b3c4d5e6f7g8h9i0j1k2l3m4n5o6p7q8r'), /como máximo 32/u);
  assert.match(razon('<script>alert(1)</script>'), /solo letras, cifras/u);
  assert.match(razon('123456\n<img src=x>'), /solo letras, cifras/u);
  assert.match(razon('-123456'), /solo letras, cifras/u, 'tiene que empezar por letra o cifra, como lo exige el núcleo');
  assert.equal(validarOperacion('A1-B2_C3 D4#E5/F6.G7').ok, true);
});

/* ------------------------------------------------------- fecha aproximada */

test('la fecha aproximada es opcional y no puede ser futura ni de hace más de 45 días', () => {
  assert.deepEqual(validarFecha(undefined, AHORA), { ok: true, valor: null });
  assert.deepEqual(validarFecha('', AHORA), { ok: true, valor: null });
  assert.deepEqual(validarFecha('2026-12-06T10:30:00-04:00', AHORA), { ok: true, valor: '2026-12-06T14:30:00.000Z' });
  assert.equal(validarFecha('2026-12-06T15:09:00Z', AHORA).ok, true, 'diez minutos de tolerancia');
  assert.equal(validarFecha('2026-12-06T15:11:00Z', AHORA).ok, false);
  assert.equal(validarFecha('2026-12-07T00:00:00Z', AHORA).ok, false);
  assert.equal(validarFecha('2026-10-22T15:00:00Z', AHORA).ok, true, '45 días justos');
  assert.equal(validarFecha('2026-10-21T14:00:00Z', AHORA).ok, false);
  assert.equal(validarFecha('mañana', AHORA).ok, false);
  assert.equal(validarFecha('2026-12-06', AHORA).ok, false, 'sin hora ni zona no se acepta');
  assert.equal(validarFecha(12345, AHORA).ok, false);
});

/* --------------------------------------------------------- origen de red */

test('el origen es el prefijo canónico IPv4 /24 o IPv6 /64 de la dirección confiable', () => {
  assert.equal(origenCanonico('203.0.113.77'), '203.0.113.0/24');
  assert.equal(origenCanonico('203.000.113.077'), '203.0.113.0/24');
  assert.equal(origenCanonico('::ffff:198.51.100.9'), '198.51.100.0/24');
  assert.equal(origenCanonico('2001:db8:0:1::7'), '2001:db8:0:1::/64');
  assert.equal(origenCanonico('2001:0DB8:0000:0001:aaaa:bbbb:cccc:dddd'), '2001:db8:0:1::/64');
  assert.equal(origenCanonico('2001:db8::1'), '2001:db8:0:0::/64');
  // Sin dirección confiable o con basura: un cubo común que falla cerrado.
  assert.equal(origenCanonico('sin-ip'), ORIGEN_SIN_DIRECCION);
  assert.equal(origenCanonico('999.1.1.1'), ORIGEN_SIN_DIRECCION);
  assert.equal(origenCanonico('<script>'), ORIGEN_SIN_DIRECCION);
  assert.equal(origenCanonico('1::2::3'), ORIGEN_SIN_DIRECCION);
  assert.equal(origenCanonico(''), ORIGEN_SIN_DIRECCION);
  // Lo que sale lo acepta el núcleo (misma forma que `normalizeOrigin` de payment-claim-rules.ts).
  for (const ip of ['203.0.113.77', '2001:db8:0:1::7', 'sin-ip', '::ffff:1.2.3.4']) {
    const origen = origenCanonico(ip);
    assert.ok(/^\d{1,3}\.\d{1,3}\.\d{1,3}\.0\/24$/u.test(origen) || /^[0-9a-f]{1,4}(:[0-9a-f]{1,4}){3}::\/64$/u.test(origen), origen);
  }
});

/* ------------------------------------------------------ cuerpo hacia el núcleo */

const entradaBase = {
  codigo: CODIGO_PEDIDO.toLowerCase(),
  planCode: 'profesional',
  billingPeriod: 'MONTHLY',
  operationNumber: '1234 5678 9012',
  paidAt: '2026-12-06T14:30:00.000Z',
  serviceInquiryId: PEDIDO_ID,
  subscriberAccountId: null,
  origen: '203.0.113.0/24',
};

test('el cuerpo que viaja al núcleo es exactamente el del contrato, sin campos de más', () => {
  assert.deepEqual(cuerpoDelReclamo(entradaBase), {
    orderCode: CODIGO_PEDIDO,
    planCode: 'profesional',
    billingPeriod: 'MONTHLY',
    operationNumber: '1234 5678 9012',
    paidAt: '2026-12-06T14:30:00.000Z',
    serviceInquiryId: PEDIDO_ID,
    origin: '203.0.113.0/24',
  });
  const permitidos = new Set(['orderCode', 'planCode', 'billingPeriod', 'operationNumber', 'paidAt', 'amountBob', 'subscriberAccountId', 'serviceInquiryId', 'origin']);
  for (const entrada of [
    entradaBase,
    { ...entradaBase, paidAt: null },
    { ...entradaBase, serviceInquiryId: null, subscriberAccountId: CUENTA_ID },
    { ...entradaBase, subscriberAccountId: CUENTA_ID },
  ]) {
    for (const campo of Object.keys(cuerpoDelReclamo(entrada))) assert.ok(permitidos.has(campo), `campo de más: ${campo}`);
  }
  assert.ok(!('amountBob' in cuerpoDelReclamo(entradaBase)), 'el precio es del núcleo, no del navegador');
});

test('con cuenta no viaja el origen; sin cuenta sí, y siempre hay ancla', () => {
  const conCuenta = cuerpoDelReclamo({ ...entradaBase, serviceInquiryId: null, subscriberAccountId: CUENTA_ID });
  assert.equal(conCuenta.subscriberAccountId, CUENTA_ID);
  assert.ok(!('origin' in conCuenta));
  assert.ok(!('paidAt' in cuerpoDelReclamo({ ...entradaBase, paidAt: null })));
  const sinCuenta = cuerpoDelReclamo(entradaBase);
  assert.equal(sinCuenta.origin, '203.0.113.0/24');
  assert.ok('serviceInquiryId' in sinCuenta || 'subscriberAccountId' in sinCuenta);
});

/* -------------------------------------- el servicio: validación, topes y ancla */

const sinLimite = () => ({ ok: true, retryAfter: 0 });
const respuestaOk = (claim) => ({ ok: true, body: { data: { claim }, meta: {} } });
const CAMPOS_PUBLICOS = [
  'billingPeriod', 'claimId', 'claimedAt', 'listPriceBob', 'operationNumberTail', 'orderCode',
  'paidAt', 'planCode', 'rejectionReason', 'resolvedAt', 'status',
];

const reclamoBase = {
  claimId: 'c0ffee00-1111-4222-8333-444455556666',
  orderCode: CODIGO_PEDIDO,
  status: 'OPEN',
  planCode: 'profesional',
  billingPeriod: 'MONTHLY',
  listPriceBob: 500,
  operationNumberTail: '9012',
  paidAt: null,
  claimedAt: '2026-12-06T15:00:00.000Z',
  resolvedAt: null,
  rejectionReason: null,
};

function dobles(sobrescribe = {}) {
  const llamadas = { radicar: [], consultar: [], admitir: [], buscarPedido: 0, cuentaDelPedido: 0 };
  const deps = {
    ahora: () => AHORA,
    admitir: (nombre, clave, maximo, ventana) => {
      llamadas.admitir.push({ nombre, clave, maximo, ventana });
      return sinLimite();
    },
    buscarPedido: async (codigo) => {
      llamadas.buscarPedido += 1;
      return { ok: true, valor: codigo === CODIGO_PEDIDO ? { serviceInquiryId: PEDIDO_ID, planCode: 'profesional' } : null };
    },
    cuentaDelPedido: async () => {
      llamadas.cuentaDelPedido += 1;
      return { ok: true, valor: null };
    },
    radicar: async (cuerpo) => {
      llamadas.radicar.push(cuerpo);
      return respuestaOk(reclamoBase);
    },
    consultar: async (codigo, ancla) => {
      llamadas.consultar.push({ codigo, ...ancla });
      return respuestaOk(reclamoBase);
    },
    ...sobrescribe,
  };
  return { deps, llamadas };
}

const cuerpoValido = { codigo: CODIGO_PEDIDO, billingPeriod: 'MONTHLY', operationNumber: '1234 5678 9012' };
const cliente = {
  accountId: CUENTA_ID,
  planCode: 'analista',
  billingPeriod: 'ANNUAL',
  email: 'ana@ejemplo.bo',
  fullName: 'Ana Lista',
  organization: null,
};

test('un aviso válido de un pedido sin cuenta llega al núcleo con el origen calculado en el servidor', async () => {
  const { deps, llamadas } = dobles();
  // Un cuerpo que intenta imponer su propio origin, plan y precio: nada de eso se obedece.
  const salida = await servicio.radicarReclamo(
    { cuerpo: { ...cuerpoValido, origin: '10.0.0.0/24', planCode: 'institucional', amountBob: 1, serviceInquiryId: 'x', subscriberAccountId: 'y' }, ip: '198.51.100.23', cliente: null },
    deps,
  );
  assert.equal(salida.status, 201);
  assert.equal(salida.body.claim.claimId, reclamoBase.claimId);
  assert.equal(llamadas.radicar.length, 1);
  assert.deepEqual(llamadas.radicar[0], {
    orderCode: CODIGO_PEDIDO,
    planCode: 'profesional',
    billingPeriod: 'MONTHLY',
    operationNumber: '1234 5678 9012',
    serviceInquiryId: PEDIDO_ID,
    origin: '198.51.100.0/24',
  });
  assert.equal(salida.nuevo.origen, '198.51.100.0/24');
  assert.equal(salida.nuevo.operacion, '1234 5678 9012');
  assert.equal(salida.nuevo.accountId, null);
});

test('un código sin pedido se rechaza SIN llamar al núcleo', async () => {
  const { deps, llamadas } = dobles();
  const salida = await servicio.radicarReclamo({ cuerpo: { ...cuerpoValido, codigo: 'DB-2222-2222' }, ip: '198.51.100.23', cliente: null }, deps);
  assert.equal(salida.status, 404);
  assert.equal(salida.body.error.code, 'ORDER_NOT_FOUND');
  assert.equal(llamadas.radicar.length, 0);
});

test('lo malformado se rechaza antes de gastar el tope ni leer la base', async () => {
  const { deps, llamadas } = dobles();
  const probar = (cuerpo) => servicio.radicarReclamo({ cuerpo, ip: '198.51.100.23', cliente: null }, deps);
  assert.equal((await probar(null)).status, 400);
  assert.equal((await probar({ ...cuerpoValido, codigo: 'hola' })).body.error.field, 'codigo');
  assert.equal((await probar({ ...cuerpoValido, operationNumber: '000000' })).body.error.field, 'operationNumber');
  assert.equal((await probar({ ...cuerpoValido, paidAt: 'mañana' })).body.error.field, 'paidAt');
  assert.equal((await probar({ ...cuerpoValido, paidAt: '2026-12-08T00:00:00Z' })).status, 400);
  assert.equal(llamadas.admitir.length, 0);
  assert.equal(llamadas.buscarPedido, 0);
  assert.equal(llamadas.radicar.length, 0);
});

test('los topes: por dirección, por cuenta y por pedido, 5 al día, antes de leer la base', async () => {
  const { deps, llamadas } = dobles();
  await servicio.radicarReclamo({ cuerpo: cuerpoValido, ip: '198.51.100.23', cliente: null }, deps);
  assert.deepEqual(
    llamadas.admitir.map((a) => [a.nombre, a.maximo, a.ventana]),
    [['reclamo-ip', 5, 86_400_000], ['reclamo-pedido', 5, 86_400_000]],
  );
  assert.equal(llamadas.admitir[0].clave, '198.51.100.23');
  assert.equal(llamadas.admitir[1].clave, CODIGO_PEDIDO);

  const con = dobles();
  await servicio.radicarReclamo({ cuerpo: { codigo: CODIGO_CUENTA, operationNumber: '1234 5678 9012' }, ip: '198.51.100.23', cliente }, con.deps);
  assert.deepEqual(con.llamadas.admitir.map((a) => a.nombre), ['reclamo-ip', 'reclamo-cuenta', 'reclamo-pedido']);
  assert.equal(con.llamadas.admitir[1].clave, CUENTA_ID);

  for (const [cual, sinLugar] of [['reclamo-ip', 'desde esta conexión'], ['reclamo-cuenta', 'desde esta cuenta'], ['reclamo-pedido', 'para este pedido']]) {
    const lleno = dobles({ admitir: (nombre) => (nombre === cual ? { ok: false, retryAfter: 7_200.4 } : sinLimite()) });
    const salida = await servicio.radicarReclamo({ cuerpo: { codigo: CODIGO_CUENTA, operationNumber: '1234 5678 9012' }, ip: '198.51.100.23', cliente }, lleno.deps);
    assert.equal(salida.status, 429, cual);
    assert.equal(salida.headers['Retry-After'], '7201');
    assert.match(salida.body.error.message, new RegExp(sinLugar, 'u'));
    assert.equal(lleno.llamadas.buscarPedido, 0);
    assert.equal(lleno.llamadas.radicar.length, 0);
  }
});

test('con la sesión de la titular y el código de su cuenta, el plan y el periodo son los de la cuenta', async () => {
  const { deps, llamadas } = dobles();
  const salida = await servicio.radicarReclamo(
    { cuerpo: { codigo: CODIGO_CUENTA, billingPeriod: 'MONTHLY', operationNumber: 'ABC-123456', planCode: 'institucional' }, ip: '198.51.100.23', cliente },
    deps,
  );
  assert.equal(salida.status, 201);
  assert.deepEqual(llamadas.radicar[0], {
    orderCode: CODIGO_CUENTA,
    planCode: 'analista',
    billingPeriod: 'ANNUAL',
    operationNumber: 'ABC-123456',
    subscriberAccountId: CUENTA_ID,
  });
  assert.ok(!('origin' in llamadas.radicar[0]));
  assert.equal(llamadas.buscarPedido, 0);
  assert.equal(salida.nuevo.cliente.email, 'ana@ejemplo.bo');
});

test('un pedido que ya tiene cuenta exige la sesión de esa cuenta', async () => {
  const conCuenta = (id) => dobles({ cuentaDelPedido: async () => ({ ok: true, valor: id }) });
  const anonimo = conCuenta(CUENTA_ID);
  const sinSesion = await servicio.radicarReclamo({ cuerpo: cuerpoValido, ip: '198.51.100.23', cliente: null }, anonimo.deps);
  assert.equal(sinSesion.status, 401);
  assert.equal(sinSesion.body.error.code, 'ACCOUNT_LOGIN_REQUIRED');
  assert.equal(anonimo.llamadas.radicar.length, 0);

  const otra = conCuenta('99999999-9999-4999-8999-999999999999');
  assert.equal((await servicio.radicarReclamo({ cuerpo: cuerpoValido, ip: '198.51.100.23', cliente }, otra.deps)).status, 401);

  const propia = conCuenta(CUENTA_ID);
  const bien = await servicio.radicarReclamo({ cuerpo: cuerpoValido, ip: '198.51.100.23', cliente }, propia.deps);
  assert.equal(bien.status, 201);
  assert.equal(propia.llamadas.radicar[0].subscriberAccountId, CUENTA_ID);
  assert.equal(propia.llamadas.radicar[0].serviceInquiryId, PEDIDO_ID);
  assert.ok(!('origin' in propia.llamadas.radicar[0]));
});

test('un pedido a medida no se reclama, y la base caída es un 503 y no un «no existe»', async () => {
  const medida = dobles({ buscarPedido: async () => ({ ok: true, valor: { serviceInquiryId: PEDIDO_ID, planCode: 'a-medida' } }) });
  assert.equal((await servicio.radicarReclamo({ cuerpo: cuerpoValido, ip: '198.51.100.23', cliente: null }, medida.deps)).body.error.code, 'PLAN_NOT_PRICED');
  const caida = dobles({ buscarPedido: async () => ({ ok: false }) });
  const salida = await servicio.radicarReclamo({ cuerpo: cuerpoValido, ip: '198.51.100.23', cliente: null }, caida.deps);
  assert.equal(salida.status, 503);
  assert.equal(salida.body.error.code, 'ORDER_LOOKUP_FAILED');
  assert.equal(caida.llamadas.radicar.length, 0);
  const sinPeriodo = dobles();
  const faltaPeriodo = await servicio.radicarReclamo({ cuerpo: { codigo: CODIGO_PEDIDO, operationNumber: '1234 5678 9012' }, ip: '198.51.100.23', cliente: null }, sinPeriodo.deps);
  assert.equal(faltaPeriodo.body.error.field, 'billingPeriod');
});

test('los rechazos del núcleo llegan al cliente con mensaje propio, el 409 con el aviso abierto', async () => {
  const rechaza = (status, code, details) => async () => ({ ok: false, status, code, message: 'texto en inglés del núcleo', details });
  const probar = (radicar) => servicio.radicarReclamo({ cuerpo: cuerpoValido, ip: '198.51.100.23', cliente: null }, dobles({ radicar }).deps);

  const abierto = await servicio.radicarReclamo(
    { cuerpo: cuerpoValido, ip: '198.51.100.23', cliente: null },
    dobles({ radicar: rechaza(409, 'CONFLICT', { reason: 'CLAIM_ALREADY_OPEN', claimId: 'x', sameOperationNumber: true }) }).deps,
  );
  assert.equal(abierto.status, 409);
  assert.equal(abierto.body.error.code, 'CLAIM_ALREADY_OPEN');
  assert.match(abierto.body.error.message, /ya tiene un aviso de pago en verificación/u);
  assert.equal(abierto.body.claim.status, 'OPEN');

  const limite = await probar(rechaza(429, 'RATE_LIMITED', { reason: 'CLAIM_LIMIT_REACHED', limit: 'ORIGIN_OPEN_LIMIT' }));
  assert.equal(limite.status, 429);
  assert.match(limite.body.error.message, /esta conexión/u);
  assert.ok(!/inglés/u.test(JSON.stringify(limite.body)), 'el texto del núcleo no se reenvía');

  assert.equal((await probar(rechaza(422, 'BUSINESS_RULE_VIOLATION', { reason: 'CLAIM_AMOUNT_MISMATCH' }))).body.error.code, 'CLAIM_AMOUNT_MISMATCH');
  assert.equal((await probar(rechaza(404, 'NOT_FOUND', {}))).status, 404);
  assert.equal((await probar(rechaza(503, 'CORE_UNAVAILABLE'))).status, 503);
});

test('el estado de un código sin pedido contesta igual que uno sin aviso, y sin sesión no se pregunta por una cuenta', async () => {
  const { deps, llamadas } = dobles();
  const sin = await servicio.estadoDelReclamo({ codigo: 'DB-2222-2222', ip: '198.51.100.23', cliente: null }, deps);
  assert.deepEqual(sin.body, { claim: null });
  assert.equal(llamadas.consultar.length, 0);
  const con = await servicio.estadoDelReclamo({ codigo: CODIGO_PEDIDO, ip: '198.51.100.23', cliente: null }, deps);
  assert.equal(con.body.claim.status, 'OPEN');
  assert.deepEqual(llamadas.consultar[0], { codigo: CODIGO_PEDIDO, accountId: null, serviceInquiryId: PEDIDO_ID });
  const propia = await servicio.estadoDelReclamo({ codigo: CODIGO_CUENTA, ip: '198.51.100.23', cliente }, deps);
  assert.equal(propia.status, 200);
  assert.deepEqual(llamadas.consultar[1], { codigo: CODIGO_CUENTA, accountId: CUENTA_ID, serviceInquiryId: null });
  assert.equal((await servicio.estadoDelReclamo({ codigo: 'x', ip: '1.1.1.1', cliente: null }, deps)).status, 400);
  const lleno = dobles({ admitir: () => ({ ok: false, retryAfter: 10 }) });
  assert.equal((await servicio.estadoDelReclamo({ codigo: CODIGO_PEDIDO, ip: '1.1.1.1', cliente: null }, lleno.deps)).status, 429);
});

test('la consulta al núcleo usa los nombres del contrato publicado y manda UNA sola prueba, la cuenta si la hay', async () => {
  const red = readFileSync(new URL('../../src/lib/cuenta/reclamo-red.ts', import.meta.url), 'utf8');
  assert.match(red, /orderCode: codigo/u);
  assert.match(red, /search\.set\('subscriberAccountId', ancla\.accountId\)/u);
  assert.match(red, /else if \(ancla\.serviceInquiryId\) search\.set\('serviceInquiryId', ancla\.serviceInquiryId\)/u);
});

test('el 409 se muestra con mensaje fijo, sin usar su cuerpo, y el estado se pide por GET con el pedido verificado', async () => {
  const d = dobles({
    radicar: async () => ({ ok: false, status: 409, code: 'CONFLICT', message: 'x', details: { reason: 'CLAIM_ALREADY_OPEN', claimId: 'ajeno-1', claimedAt: '2026-01-01T00:00:00Z', sameOperationNumber: true } }),
  });
  const salida = await servicio.radicarReclamo({ cuerpo: cuerpoValido, ip: '198.51.100.23', cliente: null }, d.deps);
  assert.equal(salida.status, 409);
  const texto = JSON.stringify(salida.body);
  for (const filtrado of ['ajeno-1', 'sameOperationNumber', '2026-01-01']) assert.ok(!texto.includes(filtrado), `no debe salir ${filtrado}`);
  assert.equal(d.llamadas.consultar.length, 1);
  assert.deepEqual(d.llamadas.consultar[0], { codigo: CODIGO_PEDIDO, accountId: null, serviceInquiryId: PEDIDO_ID });
});

test('el GET y el 409 pasan el reclamo por la misma lista blanca y borran el motivo del rechazo al anónimo', async () => {
  const rechazado = {
    ...reclamoBase, status: 'REJECTED', rejectionReason: 'No hay ese pago en la app', resolvedAt: '2026-12-06T16:00:00Z',
    duplicate: { isDuplicate: true }, operationKey: '123456789012', operatorNote: 'nota interna',
  };
  const conConsulta = (extra = {}) => dobles({
    consultar: async () => respuestaOk(rechazado),
    radicar: async () => ({ ok: false, status: 409, code: 'CONFLICT', message: 'x', details: { reason: 'CLAIM_ALREADY_OPEN' } }),
    ...extra,
  });
  // GET sin cuenta: lista blanca y sin motivo.
  const get = await servicio.estadoDelReclamo({ codigo: CODIGO_PEDIDO, ip: '198.51.100.23', cliente: null }, conConsulta().deps);
  assert.deepEqual(get.body.claim, { ...reclamoBase, status: 'REJECTED', rejectionReason: null, resolvedAt: '2026-12-06T16:00:00Z' });
  // 409 sin cuenta (el operador rechazó entre el 409 y la consulta): el mismo resultado, sin el motivo ni lo interno.
  const conflicto = await servicio.radicarReclamo({ cuerpo: cuerpoValido, ip: '198.51.100.23', cliente: null }, conConsulta().deps);
  assert.equal(conflicto.status, 409);
  assert.deepEqual(conflicto.body.claim, get.body.claim);
  const enBruto = JSON.stringify(conflicto.body);
  for (const filtrado of ['No hay ese pago en la app', 'duplicate', 'operationKey', 'nota interna']) assert.ok(!enBruto.includes(filtrado), filtrado);
  // El titular (con cuenta) ve el motivo, también en el 409, y tampoco ve lo interno.
  const deTitular = (extra = {}) => dobles({
    buscarPedido: async () => ({ ok: true, valor: { serviceInquiryId: PEDIDO_ID, planCode: 'profesional' } }),
    cuentaDelPedido: async () => ({ ok: true, valor: CUENTA_ID }),
    consultar: async () => respuestaOk(rechazado),
    radicar: async () => ({ ok: false, status: 409, code: 'CONFLICT', message: 'x', details: { reason: 'CLAIM_ALREADY_OPEN' } }),
    ...extra,
  });
  const titularGet = await servicio.estadoDelReclamo({ codigo: CODIGO_PEDIDO, ip: '198.51.100.23', cliente }, deTitular().deps);
  assert.equal(titularGet.body.claim.rejectionReason, 'No hay ese pago en la app');
  assert.deepEqual(Object.keys(titularGet.body.claim).sort(), CAMPOS_PUBLICOS);
  const titularConflicto = await servicio.radicarReclamo({ cuerpo: cuerpoValido, ip: '198.51.100.23', cliente }, deTitular().deps);
  assert.equal(titularConflicto.status, 409);
  assert.equal(titularConflicto.body.claim.rejectionReason, 'No hay ese pago en la app');
  assert.deepEqual(Object.keys(titularConflicto.body.claim).sort(), CAMPOS_PUBLICOS);
});

test('al cliente nunca se le dice si un número de operación ya lo usó otro', async () => {
  const conDuplicado = { ...reclamoBase, duplicate: { isDuplicate: true, ofPaymentId: 'p1' }, operationKey: '123456789012', resolvedBy: 'operador-7', subscriberAccountId: 'otra-cuenta' };
  const d = dobles({ radicar: async () => respuestaOk(conDuplicado) });
  // Aunque el núcleo mande de más, al navegador salen SOLO los once campos públicos.
  const salida = await servicio.radicarReclamo({ cuerpo: cuerpoValido, ip: '198.51.100.23', cliente: null }, d.deps);
  assert.equal(salida.status, 201);
  assert.deepEqual(salida.body, { claim: reclamoBase }, 'el cuerpo de salida es exactamente el reclamo público');
  assert.deepEqual(Object.keys(salida.body.claim).sort(), CAMPOS_PUBLICOS);
  const enBruto = JSON.stringify(salida.body);
  for (const filtrado of ['duplicate', 'isDuplicate', 'operationKey', '123456789012', 'resolvedBy', 'operador-7', 'subscriberAccountId', 'otra-cuenta']) {
    assert.ok(!enBruto.includes(filtrado), `no debe salir ${filtrado} al navegador`);
  }
  // Lo que se guarda para el correo del operador no se recorta (es del servidor, no del navegador).
  assert.equal(salida.nuevo.claim.operationKey, '123456789012');
  for (const fuente of ['reclamo-servicio.ts', 'reclamo-puro.ts']) {
    const codigo = readFileSync(new URL(`../../src/lib/cuenta/${fuente}`, import.meta.url), 'utf8');
    // `duplicate` solo se lee en la cola del operador (marcasDeReclamo), nunca en lo que va al cliente.
    if (fuente === 'reclamo-servicio.ts') assert.ok(!/duplicate/u.test(codigo));
  }
  const pantalla = readFileSync(new URL('../../src/components/ya-pague.tsx', import.meta.url), 'utf8');
  assert.ok(!/duplicate|ya (lo )?us[óo]|repetid/iu.test(pantalla));
});

/* ---------------------------------------------- mapeo de errores del núcleo */

const fallo = (status, code, details) => ({ status, code, message: 'texto del núcleo', details });

test('reclamoRefusal traduce por details.reason y por limit, nunca el texto del núcleo', () => {
  assert.equal(reclamoRefusal(fallo(409, 'CONFLICT', { reason: 'CLAIM_ALREADY_OPEN' })).code, 'CLAIM_ALREADY_OPEN');
  for (const limite of ['ORDER_DAILY_LIMIT', 'ACCOUNT_OPEN_LIMIT', 'INQUIRY_OPEN_LIMIT', 'ORIGIN_OPEN_LIMIT', 'NO_ACCOUNT_BUCKET_FULL']) {
    const rechazo = reclamoRefusal(fallo(429, 'RATE_LIMITED', { reason: 'CLAIM_LIMIT_REACHED', limit: limite }));
    assert.equal(rechazo.status, 429);
    assert.equal(rechazo.code, 'CLAIM_LIMIT_REACHED');
    assert.equal(rechazo.details.limit, limite);
    assert.ok(rechazo.message.length > 20 && !/texto del núcleo/u.test(rechazo.message));
  }
  assert.notEqual(
    reclamoRefusal(fallo(429, 'RATE_LIMITED', { limit: 'ORDER_DAILY_LIMIT' })).message,
    reclamoRefusal(fallo(429, 'RATE_LIMITED', { limit: 'ACCOUNT_OPEN_LIMIT' })).message,
  );
  assert.equal(reclamoRefusal(fallo(429, 'RATE_LIMITED', { limit: 'NUEVO' })).status, 429, 'un límite desconocido cae en el genérico');
  assert.equal(reclamoRefusal(fallo(422, 'BUSINESS_RULE_VIOLATION', { reason: 'CLAIM_AMOUNT_MISMATCH' })).code, 'CLAIM_AMOUNT_MISMATCH');
  assert.equal(reclamoRefusal(fallo(404, 'NOT_FOUND')).status, 404);
  assert.equal(reclamoRefusal(fallo(400, 'VALIDATION_ERROR')).status, 400);
  assert.equal(reclamoRefusal(fallo(403, 'FORBIDDEN')).status, 503, 'un 403 del núcleo es un problema nuestro, no del cliente');
  assert.equal(reclamoRefusal(fallo(503, 'CORE_UNAVAILABLE')).status, 503);
});

test('verificacionRefusal: mensaje propio para plan distinto, cuenta que falta, reclamo ya resuelto y los del pago', () => {
  const nombre = (codigo) => ({ analista: 'Analista', profesional: 'Profesional' })[codigo] ?? codigo;
  const plan = verificacionRefusal(
    fallo(409, 'CONFLICT', { reason: 'CLAIM_PLAN_MISMATCH', claimPlanCode: 'profesional', claimBillingPeriod: 'MONTHLY', accountPlanCode: 'analista', accountBillingPeriod: 'ANNUAL' }),
    { planName: nombre },
  );
  assert.equal(plan.code, 'CLAIM_PLAN_MISMATCH');
  assert.match(plan.message, /Profesional mensual/u);
  assert.match(plan.message, /Analista anual/u);
  assert.equal(verificacionRefusal(fallo(422, 'BUSINESS_RULE_VIOLATION', { reason: 'CLAIM_ACCOUNT_REQUIRED', orderCode: CODIGO_PEDIDO })).code, 'CLAIM_ACCOUNT_REQUIRED');
  assert.equal(verificacionRefusal(fallo(409, 'CONFLICT', { reason: 'CLAIM_NOT_OPEN', status: 'VERIFIED' })).code, 'CLAIM_NOT_OPEN');
  assert.equal(verificacionRefusal(fallo(409, 'CONFLICT', { reason: 'CLAIM_ACCOUNT_MISMATCH' })).code, 'CLAIM_ACCOUNT_MISMATCH');
  // Los del pago que el núcleo propaga los explica admin-puro, con los datos para actuar.
  const duplicado = verificacionRefusal(fallo(409, 'CONFLICT', { reason: 'PAYMENT_REFERENCE_DUPLICATE', existingPaymentId: 'p1', existingSubscriberAccountId: 'a1' }));
  assert.equal(duplicado.code, 'PAYMENT_REFERENCE_DUPLICATE');
  assert.equal(duplicado.details.existingSubscriberAccountId, 'a1');
  const monto = verificacionRefusal(fallo(422, 'BUSINESS_RULE_VIOLATION', { reason: 'PAYMENT_AMOUNT_MISMATCH', listPriceBob: 500, amountBob: 450, planCode: 'profesional', billingPeriod: 'MONTHLY' }), { planName: nombre });
  assert.equal(monto.code, 'PAYMENT_AMOUNT_MISMATCH');
  assert.equal(monto.details.listPriceBob, 500);
  assert.equal(verificacionRefusal(fallo(404, 'NOT_FOUND')).code, 'NOT_FOUND');
  assert.equal(verificacionRefusal(fallo(503, 'CORE_UNAVAILABLE')).status, 503);
  for (const rechazo of [plan, duplicado, monto]) assert.ok(!/texto del núcleo/u.test(rechazo.message));
});

/* ----------------------------------------------- transiciones del reclamo en la UI */

const libre = { tipo: 'libre' };

test('la pantalla «Ya pagué» recorre libre → formulario → enviando → pago en verificación', () => {
  let estado = siguienteEstado({ tipo: 'cargando' }, { tipo: 'consultado', reclamo: null });
  assert.deepEqual(estado, libre);
  estado = siguienteEstado(estado, { tipo: 'abrir' });
  assert.equal(estado.tipo, 'formulario');
  estado = siguienteEstado(estado, { tipo: 'enviar' });
  assert.equal(estado.tipo, 'enviando');
  estado = siguienteEstado(estado, { tipo: 'creado', reclamo: reclamoBase });
  assert.equal(estado.tipo, 'verificacion');
  assert.equal(etiquetaDelAviso(estado.reclamo.status), 'Pago en verificación');
  // Desde «en verificación» nada reabre el formulario: un solo aviso abierto por pedido.
  assert.equal(siguienteEstado(estado, { tipo: 'abrir' }).tipo, 'verificacion');
  assert.equal(siguienteEstado(estado, { tipo: 'enviar' }).tipo, 'verificacion');
});

test('un aviso que ya estaba abierto (409) lleva a «Pago en verificación»', () => {
  const enviando = { tipo: 'enviando' };
  assert.equal(siguienteEstado(enviando, { tipo: 'ya-abierto', reclamo: reclamoBase }).tipo, 'verificacion');
  const sinDatos = siguienteEstado(enviando, { tipo: 'ya-abierto', reclamo: null });
  assert.equal(sinDatos.tipo, 'error');
  assert.equal(sinDatos.codigo, 'CLAIM_ALREADY_OPEN');
  assert.match(sinDatos.mensaje, /ya tiene un aviso de pago en verificación/u);
});

test('un error permite corregir y reenviar; un rechazo y un pago verificado permiten avisar de nuevo', () => {
  const error = siguienteEstado({ tipo: 'enviando' }, { tipo: 'fallo', mensaje: 'x', campo: 'operationNumber', codigo: null });
  assert.equal(error.tipo, 'error');
  assert.equal(error.campo, 'operationNumber');
  assert.equal(siguienteEstado(error, { tipo: 'enviar' }).tipo, 'enviando');
  assert.equal(siguienteEstado(error, { tipo: 'cancelar' }).tipo, 'libre');

  const rechazado = estadoDelReclamo({ ...reclamoBase, status: 'REJECTED', rejectionReason: 'No encontramos ese pago' });
  assert.equal(rechazado.tipo, 'rechazado');
  assert.equal(siguienteEstado(rechazado, { tipo: 'abrir' }).tipo, 'formulario');

  assert.equal(etiquetaDelAviso('REJECTED'), 'Aviso de pago rechazado');
});

test('RENOVACIÓN: «Pago verificado» no es terminal; «Avisar otro pago» abre un formulario nuevo y cancelar vuelve a él', () => {
  const reclamo = { ...reclamoBase, status: 'VERIFIED', resolvedAt: '2026-12-06T16:00:00Z' };
  const verificado = estadoDelReclamo(reclamo);
  assert.equal(verificado.tipo, 'verificado');
  assert.equal(etiquetaDelAviso('VERIFIED'), 'Pago verificado');

  const formulario = siguienteEstado(verificado, { tipo: 'abrir' });
  assert.equal(formulario.tipo, 'formulario');
  assert.deepEqual(formulario.previo, reclamo, 'recuerda de cuál pago verificado partió');
  // Cancelar devuelve a «Pago verificado», no a un «Ya pagué» en blanco.
  assert.deepEqual(siguienteEstado(formulario, { tipo: 'cancelar' }), verificado);

  // Enviar, fallar, corregir y cancelar sigue llevando el mismo origen.
  const enviando = siguienteEstado(formulario, { tipo: 'enviar' });
  assert.equal(enviando.tipo, 'enviando');
  assert.deepEqual(enviando.previo, reclamo);
  const error = siguienteEstado(enviando, { tipo: 'fallo', mensaje: 'x', campo: 'operationNumber', codigo: null });
  assert.equal(error.tipo, 'error');
  assert.deepEqual(error.previo, reclamo);
  assert.deepEqual(siguienteEstado(error, { tipo: 'cancelar' }), verificado);
  const otraVez = siguienteEstado(error, { tipo: 'abrir' });
  assert.equal(otraVez.tipo, 'formulario');
  assert.deepEqual(otraVez.previo, reclamo);

  // El aviso nuevo, una vez creado, es el que cuenta: «en verificación» (solo un ABIERTO bloquea).
  const nuevo = { ...reclamoBase, claimId: 'c0ffee00-1111-4222-8333-444455556667', status: 'OPEN' };
  const creado = siguienteEstado(enviando, { tipo: 'creado', reclamo: nuevo });
  assert.equal(creado.tipo, 'verificacion');
  assert.equal('previo' in creado, false);
  assert.equal(siguienteEstado(creado, { tipo: 'abrir' }).tipo, 'verificacion', 'con uno ABIERTO no se abre otro formulario');

  // Un 409 (otro aviso ya abierto) lleva al abierto; sin él, un error que sigue permitiendo cancelar.
  assert.equal(siguienteEstado(enviando, { tipo: 'ya-abierto', reclamo: nuevo }).tipo, 'verificacion');
  const sinDatos = siguienteEstado(enviando, { tipo: 'ya-abierto', reclamo: null });
  assert.equal(sinDatos.codigo, 'CLAIM_ALREADY_OPEN');
  assert.deepEqual(sinDatos.previo, reclamo);

  // Sin pago verificado de origen no cambia nada de lo de antes.
  const libreAbierto = siguienteEstado(libre, { tipo: 'abrir' });
  assert.deepEqual(libreAbierto, { tipo: 'formulario' });
  assert.deepEqual(siguienteEstado(libreAbierto, { tipo: 'cancelar' }), libre);
});

test('el texto de «Pago verificado» no afirma que el plan quedó habilitado si la cuenta está suspendida o cancelada', () => {
  const reclamo = { resolvedAt: '2026-12-06T16:00:00Z' };
  assert.match(textoDePagoVerificado(reclamo, 'ACTIVE'), /El plan queda habilitado en Mi cuenta/u);
  assert.match(textoDePagoVerificado(reclamo, 'GRACE'), /El plan queda habilitado/u);
  for (const [estado, palabra] of [['SUSPENDED', 'suspendida'], ['CANCELLED', 'cancelada']]) {
    const texto = textoDePagoVerificado(reclamo, estado);
    assert.ok(texto.includes(palabra), texto);
    assert.match(texto, /NO está habilitado/u);
    assert.ok(!/queda habilitado/u.test(texto), texto);
  }
  // Sin conocer la cuenta (un pedido sin sesión, una cuenta vencida) tampoco se promete.
  for (const estado of [undefined, null, 'EXPIRED', 'PENDING']) {
    const texto = textoDePagoVerificado(reclamo, estado);
    assert.ok(!/queda habilitado/u.test(texto), texto);
    assert.match(texto, /El estado del plan se ve en Mi cuenta/u);
  }
  assert.match(textoDePagoVerificado({ resolvedAt: null }, 'ACTIVE'), /^El equipo verificó el pago\./u);
});

test('eventos fuera de lugar no mueven la pantalla; sin consulta se deja avisar', () => {
  assert.equal(siguienteEstado(libre, { tipo: 'creado', reclamo: reclamoBase }).tipo, 'libre');
  assert.equal(siguienteEstado(libre, { tipo: 'fallo', mensaje: 'x', campo: null, codigo: null }).tipo, 'libre');
  assert.equal(siguienteEstado({ tipo: 'cargando' }, { tipo: 'consulta-fallida' }).tipo, 'libre');
  assert.equal(siguienteEstado(libre, { tipo: 'consultado', reclamo: reclamoBase }).tipo, 'libre', 'una consulta tardía no pisa lo que el cliente ya hace');
});

test('ningún texto de la pantalla promete activación automática', () => {
  const fuente = readFileSync(new URL('../../src/components/ya-pague.tsx', import.meta.url), 'utf8');
  assert.match(fuente, /el equipo verifica el pago en su app Yape y activa el plan/iu);
  assert.match(fuente, /todavía no está activo/u);
  assert.match(fuente, /No se pide el comprobante en imagen/u);
  assert.ok(!/se activa (automáticamente|solo)|activación automática/iu.test(fuente));
});

/* ------------------------------------------------------- cola del operador */

const reclamoAdmin = (extra = {}) => ({
  ...reclamoBase,
  operationNumber: '1234 5678 9012',
  operationKey: '123456789012',
  resolvedBy: null,
  operatorNote: null,
  subscriberAccountId: CUENTA_ID,
  serviceInquiryId: null,
  subscriberPaymentId: null,
  duplicate: { isDuplicate: false, ofPaymentId: null, ofClaimId: null, heldByPaymentId: null, sameOperationClaims: 0 },
  account: { email: 'ana@ejemplo.bo', fullName: 'Ana Lista', planCode: 'profesional', billingPeriod: 'MONTHLY', status: 'ACTIVE', paidUntil: '2026-12-20', listPriceBob: 500, planMatchesClaim: true },
  ...extra,
});

test('la cola marca duplicado, plan distinto y sin cuenta, y no marca lo normal', () => {
  assert.deepEqual(marcasDeReclamo(reclamoAdmin()), []);
  const dup = marcasDeReclamo(reclamoAdmin({ duplicate: { isDuplicate: true, ofPaymentId: 'p1', ofClaimId: null, heldByPaymentId: null, sameOperationClaims: 0 } }));
  assert.deepEqual(dup.map((m) => m.clave), ['duplicado']);
  assert.equal(dup[0].tono, 'bad');
  assert.match(dup[0].detalle, /ya consta en un pago registrado/u);
  const otroReclamo = marcasDeReclamo(reclamoAdmin({ duplicate: { isDuplicate: true, ofPaymentId: null, ofClaimId: 'c1', heldByPaymentId: null, sameOperationClaims: 1 } }));
  assert.match(otroReclamo[0].detalle, /otro reclamo con el mismo número/u);
  const distinto = marcasDeReclamo(reclamoAdmin({ account: { ...reclamoAdmin().account, planCode: 'analista', planMatchesClaim: false } }));
  assert.deepEqual(distinto.map((m) => m.clave), ['plan-distinto']);
  assert.match(distinto[0].detalle, /analista mensual/u);
  const sinCuenta = marcasDeReclamo(reclamoAdmin({ account: null, subscriberAccountId: null, serviceInquiryId: PEDIDO_ID }));
  assert.deepEqual(sinCuenta.map((m) => m.clave), ['sin-cuenta']);
});

test('la cola va del aviso abierto más antiguo al más nuevo y lo resuelto al final', () => {
  const a = { claimId: 'a', status: 'OPEN', claimedAt: '2026-12-06T10:00:00Z' };
  const b = { claimId: 'b', status: 'OPEN', claimedAt: '2026-12-05T10:00:00Z' };
  const c = { claimId: 'c', status: 'VERIFIED', claimedAt: '2026-12-01T10:00:00Z' };
  const d = { claimId: 'd', status: 'OPEN', claimedAt: '2026-12-06T09:00:00Z' };
  assert.deepEqual(ordenarCola([a, c, d, b]).map((x) => x.claimId), ['b', 'd', 'a', 'c']);
  assert.deepEqual(ordenarCola([]), []);
});

test('el formulario de pago se abre precargado con el monto de lista y el número de operación', () => {
  const carga = precargaDePago(reclamoAdmin({ listPriceBob: '1500.00', operationNumber: 'AB-123456' }), cobro.formatAmount);
  assert.deepEqual(carga, { amount: '1.500,00', reference: 'AB-123456' });
  assert.deepEqual(precargaDePago(reclamoAdmin({ listPriceBob: null }), cobro.formatAmount).amount, '');
  // El monto precargado se lee de vuelta tal cual con el lector del operador.
  assert.deepEqual(cobro.parseAmount(carga.amount), { ok: true, value: 1500 });
});

test('cuerpoDeVerificacion arma el cuerpo del pago y solo manda lo que el operador escribió', () => {
  const minimo = cuerpoDeVerificacion({ amountBob: 500, reference: '1234 5678 9012', method: 'YAPE' }, AHORA);
  assert.deepEqual(minimo, { ok: true, cuerpo: { amountBob: 500, reference: '1234 5678 9012', method: 'YAPE' } });
  const completo = cuerpoDeVerificacion(
    { amountBob: 450, reference: 'AB-123456', coversUntil: '2027-01-15', reason: 'Se acordó la vigencia', confirmAmountMismatch: true, subscriberAccountId: CUENTA_ID, rareza: 'x' },
    AHORA,
  );
  assert.equal(completo.ok, true);
  assert.deepEqual(completo.cuerpo, {
    amountBob: 450,
    reference: 'AB-123456',
    method: 'YAPE',
    coversUntil: '2027-01-15',
    reason: 'Se acordó la vigencia',
    confirmAmountMismatch: true,
    subscriberAccountId: CUENTA_ID,
  });
  assert.equal(cuerpoDeVerificacion({ amountBob: 0, reference: '123456' }, AHORA).ok, false);
  assert.equal(cuerpoDeVerificacion({ amountBob: 500, reference: '123' }, AHORA).ok, false);
  assert.equal(cuerpoDeVerificacion({ amountBob: 500, reference: '123456789', coversUntil: '2027-01-15' }, AHORA).ok, false, 'corregir la vigencia exige motivo');
  assert.equal(cuerpoDeVerificacion({ amountBob: 500, reference: '123456789', coversUntil: '2020-01-01', reason: 'motivo largo' }, AHORA).ok, false);
  assert.equal(cuerpoDeVerificacion({ amountBob: 500, reference: '123456789', subscriberAccountId: 'no-uuid' }, AHORA).ok, false);
  assert.equal(cuerpoDeVerificacion(null, AHORA).ok, false);
});

test('rechazar exige un motivo de 5 a 300 caracteres', () => {
  assert.equal(motivoDeRechazo({ reason: 'no' }).ok, false);
  assert.equal(motivoDeRechazo({}).ok, false);
  assert.equal(motivoDeRechazo(null).ok, false);
  assert.deepEqual(motivoDeRechazo({ reason: '  No hay ese pago  en la app ' }), { ok: true, motivo: 'No hay ese pago en la app' });
  assert.equal(motivoDeRechazo({ reason: 'x'.repeat(400) }).motivo.length, 300);
});

/* ----------------------------------------------------------------- correos */

const XSS = '<img src=x onerror=alert(1)>"\'&';

test('el aviso al operador escapa todo texto del cliente en el HTML y no lo deja con saltos de línea', () => {
  const correo = avisoReclamoOperador({
    codigo: CODIGO_PEDIDO,
    planNombre: 'Profesional',
    periodo: 'MONTHLY',
    listaBob: 500,
    operacion: `1234${XSS}`,
    paidAt: '2026-12-06T14:30:00.000Z',
    claimedAt: '2026-12-06T15:00:00.000Z',
    cliente: { nombre: `Ana ${XSS}\nBcc: otro@malo.com`, correo: `ana@ejemplo.bo${XSS}`, organizacion: XSS },
    conCuenta: false,
    enlace: 'https://portal.ejemplo.bo/admin/clientes?reclamo=c0ffee00-1111-4222-8333-444455556666',
    abiertos: 3,
  });
  assert.ok(!correo.html.includes('<img'), 'el HTML no debe llevar la etiqueta del cliente');
  assert.ok(!correo.html.includes('onerror=alert(1)>'), 'sin la marca sin escapar');
  assert.ok(correo.html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(correo.html.includes('&quot;'));
  assert.ok(correo.html.includes('&amp;'));
  assert.ok(!/<(?!\/?p>|br>)/u.test(correo.html.replaceAll('&lt;', '')), 'solo <p> y <br> sin escapar');
  assert.ok(!/Bcc: otro@malo\.com/u.test(correo.text.split('\n').find((l) => l.startsWith('Bcc')) ?? ''), 'el salto de línea del nombre no abre una línea nueva');
  assert.ok(!correo.subject.includes('<') && !correo.subject.includes('\n'));
  // Lleva todo lo pedido: código, plan, periodo, monto de lista, operación, cliente y enlace directo.
  for (const dato of [CODIGO_PEDIDO, 'Profesional', 'mensual', 'Bs 500', '1234', 'ana@ejemplo.bo', 'admin/clientes?reclamo=c0ffee00', 'Todavía sin cuenta']) {
    assert.ok(correo.text.includes(dato), `falta ${dato}`);
  }
  assert.match(correo.text, /Nada se activa solo/u);
});

test('el aviso al operador sin origen seguro sale sin enlace pero con la ruta del portal', () => {
  const correo = avisoReclamoOperador({
    codigo: CODIGO_CUENTA,
    planNombre: 'Analista',
    periodo: 'ANNUAL',
    listaBob: 1500,
    operacion: 'AB-123456',
    paidAt: null,
    claimedAt: '2026-12-06T15:00:00.000Z',
    cliente: { nombre: 'Ana', correo: 'ana@ejemplo.bo', organizacion: null },
    conCuenta: true,
    enlace: null,
    abiertos: null,
  });
  assert.ok(!/https?:\/\//u.test(correo.text));
  assert.match(correo.text, /Clientes, «Pagos por verificar»/u);
  assert.match(correo.text, /Con cuenta/u);
});

test('el resumen agrupado dice cuántos llegaron y cuántos esperan, sin texto del cliente', () => {
  const resumen = resumenReclamosOperador({ nuevos: 7, abiertos: 12, enlace: 'https://portal.ejemplo.bo/admin/clientes' });
  assert.match(resumen.subject, /12/u);
  assert.match(resumen.text, /Llegaron 7 avisos de pago/u);
  assert.match(resumen.text, /12 por verificar en total/u);
  assert.match(resumen.text, /tope diario/u);
  assert.match(resumenReclamosOperador({ nuevos: 1, abiertos: null, enlace: null }).text, /Llegaron 1 aviso de pago desde el último aviso individual\./u);
});

test('«pago recibido» al cliente: plan y vigencia, texto fijo y sin datos que escribió el cliente', () => {
  const correo = pagoRecibidoCorreo({ codigo: CODIGO_PEDIDO, planNombre: 'Profesional', periodo: 'ANNUAL', vigenteHasta: '2027-12-06T04:00:00Z', enlaceCuenta: 'https://datosbolivia.com/cuenta' });
  assert.match(correo.subject, /pago recibido/u);
  for (const dato of [CODIGO_PEDIDO, 'Profesional', 'anual', '6 de diciembre de 2027', 'https://datosbolivia.com/cuenta']) {
    assert.ok(correo.text.includes(dato), `falta ${dato}`);
  }
  assert.ok(!/<(?!\/?p>|br>)/u.test(correo.html));
  assert.match(pagoRecibidoCorreo({ codigo: CODIGO_PEDIDO, planNombre: 'Analista', periodo: 'MONTHLY', vigenteHasta: null, enlaceCuenta: null }).text, /ya está vigente/u);
});

test('el correo de rechazo lleva el motivo del operador escapado y qué hacer', () => {
  const correo = pagoRechazadoCorreo({ codigo: CODIGO_PEDIDO, planNombre: 'Profesional', motivo: `No aparece el pago ${XSS}`, enlaceServicios: 'https://datosbolivia.com/servicios' });
  assert.ok(correo.text.includes('Motivo: No aparece el pago'));
  assert.ok(!correo.html.includes('<img'));
  assert.ok(correo.html.includes('&lt;img'));
  assert.match(correo.text, /todavía no está activo/u);
  assert.match(correo.text, /avisar de nuevo/u);
});

test('las fechas de los correos coinciden con las del resto del sitio', () => {
  for (const valor of ['2026-12-06', '2027-01-31T04:00:00Z', null, 'no es fecha']) {
    assert.equal(fechaLarga(valor), cuentaPuro.longDate(valor));
  }
  for (const valor of ['2026-12-06T15:00:00Z', '2026-01-01T02:30:00Z', null]) {
    assert.equal(fechaHoraLarga(valor), cuentaPuro.longDateTime(valor));
  }
});

/* ----------------------------------------------- enlaces y origen de correo */

test('el enlace al reclamo usa el resolvedor de origen: portal, luego sitio, y nada si falta el origen en pruebas', () => {
  const id = 'c0ffee00-1111-4222-8333-444455556666';
  assert.equal(
    enlaceDeReclamo({ NODE_ENV: 'production', ADMIN_PUBLIC_ORIGIN: 'https://portal.ejemplo.bo' }, id),
    `https://portal.ejemplo.bo/admin/clientes?reclamo=${id}`,
  );
  assert.equal(enlaceDeReclamo({ NODE_ENV: 'production', ADMIN_HOST: 'portal.ejemplo.bo' }, id), `https://portal.ejemplo.bo/admin/clientes?reclamo=${id}`);
  assert.equal(enlaceDeReclamo({ NODE_ENV: 'production', SITE_ORIGIN: 'https://test.datosbolivia.com' }, id), `https://test.datosbolivia.com/admin/clientes?reclamo=${id}`);
  assert.equal(enlaceDeReclamo({ NODE_ENV: 'production' }, id), null, 'producción sin SITE_ORIGIN: el origen falla cerrado (F3-27) y no se emite ningún enlace');
  // Un test (NODE_ENV=production pero con etiqueta) sin SITE_ORIGIN NO emite el enlace: apuntaría a producción.
  assert.equal(enlaceDeReclamo({ NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: 'test' }, id), null);
  assert.equal(enlaceDeReclamo({ NODE_ENV: 'development' }, id), null);
  assert.equal(enlaceAlSitio({ NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: 'test' }, '/cuenta'), null);
  assert.equal(enlaceAlSitio({ NODE_ENV: 'production', ADMIN_ENVIRONMENT_LABEL: 'test', SITE_ORIGIN: 'https://test.datosbolivia.com' }, '/cuenta'), 'https://test.datosbolivia.com/cuenta');
});

/* ------------------------------ paridad POST/GET: una sola compuerta de acceso */

test('POST y GET deciden igual el acceso: anónimo sobre un pedido con cuenta = código inexistente', async () => {
  const casos = [
    { nombre: 'pedido sin cuenta, anónimo', cuenta: null, cliente: null, permitido: true },
    { nombre: 'pedido con cuenta, anónimo', cuenta: CUENTA_ID, cliente: null, permitido: false },
    { nombre: 'pedido con cuenta, otra sesión', cuenta: CUENTA_ID, cliente: { ...cliente, accountId: '99999999-9999-4999-8999-999999999999' }, permitido: false },
    { nombre: 'pedido con cuenta, su sesión', cuenta: CUENTA_ID, cliente, permitido: true },
  ];
  for (const caso of casos) {
    const { deps } = dobles({ cuentaDelPedido: async () => ({ ok: true, valor: caso.cuenta }) });
    const acceso = await servicio.decidirAcceso(CODIGO_PEDIDO, caso.cliente, deps);
    assert.equal(acceso.permitido, caso.permitido, caso.nombre);
    const post = dobles({ cuentaDelPedido: async () => ({ ok: true, valor: caso.cuenta }) });
    const salidaPost = await servicio.radicarReclamo({ cuerpo: cuerpoValido, ip: '198.51.100.23', cliente: caso.cliente }, post.deps);
    assert.equal(salidaPost.status === 201, caso.permitido, `POST ${caso.nombre}`);
    const get = dobles({ cuentaDelPedido: async () => ({ ok: true, valor: caso.cuenta }) });
    const salidaGet = await servicio.estadoDelReclamo({ codigo: CODIGO_PEDIDO, ip: '198.51.100.23', cliente: caso.cliente }, get.deps);
    assert.equal(salidaGet.status, 200);
    assert.equal(get.llamadas.consultar.length === 1, caso.permitido, `GET ${caso.nombre} consulta al núcleo solo si hay acceso`);
    if (!caso.permitido) assert.deepEqual(salidaGet.body, { claim: null });
  }
  // Idéntico a un código que no existe.
  const nada = dobles();
  const inexistente = await servicio.estadoDelReclamo({ codigo: 'DB-2222-2222', ip: '198.51.100.23', cliente: null }, nada.deps);
  const ajeno = dobles({ cuentaDelPedido: async () => ({ ok: true, valor: CUENTA_ID }) });
  const noEsTuyo = await servicio.estadoDelReclamo({ codigo: CODIGO_PEDIDO, ip: '198.51.100.23', cliente: null }, ajeno.deps);
  assert.deepEqual(noEsTuyo, inexistente);
});

test('si la base no contesta, POST y GET fallan cerrado', async () => {
  for (const falla of [{ buscarPedido: async () => ({ ok: false }) }, { cuentaDelPedido: async () => ({ ok: false }) }]) {
    const post = dobles(falla);
    const salida = await servicio.radicarReclamo({ cuerpo: cuerpoValido, ip: '198.51.100.23', cliente: null }, post.deps);
    assert.equal(salida.status, 503);
    assert.equal(post.llamadas.radicar.length, 0);
    const get = dobles(falla);
    const estado = await servicio.estadoDelReclamo({ codigo: CODIGO_PEDIDO, ip: '198.51.100.23', cliente: null }, get.deps);
    assert.deepEqual(estado.body, { claim: null });
    assert.equal(get.llamadas.consultar.length, 0);
  }
});

test('el anónimo nunca recibe el motivo del rechazo; la titular de la cuenta sí', async () => {
  const rechazado = { ...reclamoBase, status: 'REJECTED', rejectionReason: 'No hay ese pago en la app', resolvedAt: '2026-12-06T16:00:00Z' };
  const { deps } = dobles({ consultar: async () => respuestaOk(rechazado) });
  const anonimo = await servicio.estadoDelReclamo({ codigo: CODIGO_PEDIDO, ip: '198.51.100.23', cliente: null }, deps);
  assert.equal(anonimo.body.claim.status, 'REJECTED');
  assert.equal(anonimo.body.claim.rejectionReason, null);
  assert.ok(!JSON.stringify(anonimo.body).includes('No hay ese pago'));
  const titular = await servicio.estadoDelReclamo({ codigo: CODIGO_CUENTA, ip: '198.51.100.23', cliente }, deps);
  assert.equal(titular.body.claim.rejectionReason, 'No hay ese pago en la app');
});

test('la consulta se limita por dirección y por código', async () => {
  const { deps, llamadas } = dobles();
  await servicio.estadoDelReclamo({ codigo: CODIGO_PEDIDO, ip: '198.51.100.23', cliente: null }, deps);
  assert.deepEqual(llamadas.admitir.map((a) => a.nombre), ['reclamo-consulta', 'reclamo-consulta-codigo']);
  const porCodigo = dobles({ admitir: (nombre) => (nombre === 'reclamo-consulta-codigo' ? { ok: false, retryAfter: 5 } : sinLimite()) });
  assert.equal((await servicio.estadoDelReclamo({ codigo: CODIGO_PEDIDO, ip: '1.1.1.1', cliente: null }, porCodigo.deps)).status, 429);
});

/* --------------------------------------------- tope de avisos y el avisador */

test('decidirAviso manda uno por reclamo hasta el tope por origen o en total, y luego pasa al resumen', () => {
  assert.equal(decidirAviso({ delOrigen: 0, totales: 0 }), 'individual');
  assert.equal(decidirAviso({ delOrigen: 2, totales: 5 }), 'individual');
  assert.equal(decidirAviso({ delOrigen: 3, totales: 5 }), 'resumen');
  assert.equal(decidirAviso({ delOrigen: 0, totales: 20 }), 'resumen');
  assert.equal(decidirAviso({ delOrigen: 1, totales: 1 }, { porOrigen: 1 }), 'resumen');
});

function avisador(extra = {}) {
  const enviados = [];
  const programados = [];
  let reloj = AHORA;
  const deps = {
    ahora: () => reloj,
    buzon: () => 'operador@ejemplo.bo',
    enviar: async (correo) => {
      enviados.push(correo);
      return { sent: true };
    },
    planNombre: (codigo) => (codigo === 'profesional' ? 'Profesional' : codigo),
    enlace: (id) => `https://portal.ejemplo.bo/admin/clientes?reclamo=${id}`,
    enlaceCola: () => 'https://portal.ejemplo.bo/admin/clientes',
    datosDelPedido: async () => ({ nombre: 'Pedro Pedido', correo: 'pedro@ejemplo.bo', organizacion: null }),
    programar: (accion, ms) => programados.push({ accion, ms }),
    ...extra,
  };
  return { instancia: aviso.crearAvisador(deps), enviados, programados, avanzar: (ms) => (reloj += ms) };
}

const nuevo = (origen = '203.0.113.0/24', extra = {}) => ({
  claim: reclamoBase,
  operacion: '1234 5678 9012',
  origen,
  accountId: null,
  serviceInquiryId: PEDIDO_ID,
  cliente: null,
  ...extra,
});

test('cada reclamo manda su aviso individual con los datos del pedido y el enlace directo', async () => {
  const { instancia, enviados } = avisador();
  assert.equal(await instancia.avisar(nuevo()), 'individual');
  assert.equal(enviados.length, 1);
  assert.equal(enviados[0].to, 'operador@ejemplo.bo');
  assert.ok(enviados[0].text.includes('Pedro Pedido'));
  assert.ok(enviados[0].text.includes(`admin/clientes?reclamo=${reclamoBase.claimId}`));
});

test('pasado el tope por origen salen UN resumen y no un correo por reclamo', async () => {
  const { instancia, enviados, programados } = avisador();
  for (let i = 0; i < 3; i += 1) assert.equal(await instancia.avisar(nuevo()), 'individual');
  for (let i = 0; i < 5; i += 1) assert.equal(await instancia.avisar(nuevo()), 'resumen-pendiente');
  assert.equal(enviados.length, 3, 'solo los tres individuales');
  assert.equal(programados.length, 1, 'un solo resumen programado');
  assert.equal(programados[0].ms, aviso.RESUMEN_DEMORA_MS);
  // Otro origen no se ve afectado por el tope del primero.
  assert.equal(await instancia.avisar(nuevo('198.51.100.0/24')), 'individual');
  // El resumen usa solo el conteo de este proceso: el sitio no firma el rol de operador.
  assert.equal(await instancia.enviarResumen(), true);
  assert.equal(enviados.length, 5);
  const resumen = enviados[4];
  assert.match(resumen.text, /Llegaron 5 avisos de pago/u);
  assert.ok(!/por verificar en total/u.test(resumen.text));
  assert.equal(instancia.estado().sinAvisar, 0);
  // Después del resumen, un nuevo exceso programa otro.
  assert.equal(await instancia.avisar(nuevo()), 'resumen-pendiente');
  assert.equal(programados.length, 2);
});

test('el avisador no ofrece un conteo del núcleo (el total de la cola se ve en el portal)', () => {
  // La identidad con que viaja el aviso (rol de sitio, ninguna ruta de operador) se prueba EJECUTANDO la ruta: reclamo-rutas.test.mjs.
  assert.ok(!('conteo' in aviso));
});

test('sin SERVICIOS_CORREO_OPERADOR no sale ningún correo y el reclamo no se pierde', async () => {
  const { instancia, enviados, programados } = avisador({ buzon: () => null });
  assert.equal(await instancia.avisar(nuevo()), 'sin-buzon');
  assert.equal(enviados.length, 0);
  assert.equal(programados.length, 0);
  assert.equal(await instancia.enviarResumen(), false);
});

test('un fallo de Resend se informa y no rompe; el tope diario vuelve a cero al día siguiente', async () => {
  const { instancia } = avisador({ enviar: async () => ({ sent: false }) });
  assert.equal(await instancia.avisar(nuevo()), 'fallo');
  const dos = avisador();
  for (let i = 0; i < 3; i += 1) await dos.instancia.avisar(nuevo());
  assert.equal(await dos.instancia.avisar(nuevo()), 'resumen-pendiente');
  dos.avanzar(26 * 3_600_000);
  assert.equal(await dos.instancia.avisar(nuevo()), 'individual');
});

/* ------------------------------------------- el índice código → pedido */

const filaIdx = (id, minuto) => ({ id, planCode: 'analista', creadoEn: new Date(Date.UTC(2026, 11, 6, 12, minuto)) });

/** Un índice con reloj y base falsos; cuenta las lecturas y guarda sus argumentos. */
function indiceDePrueba(filas, extra = {}) {
  const estado = { ahora: AHORA, filas: [...filas], lecturas: [], falla: false };
  const instancia = indice.crearIndiceDePedidos({
    ahora: () => estado.ahora,
    leer: async ({ desde, limite }) => {
      estado.lecturas.push({ desde, limite });
      if (estado.falla) throw new Error('base caída');
      if (desde === null) return [...estado.filas].sort((a, b) => b.creadoEn - a.creadoEn).slice(0, limite);
      return estado.filas.filter((fila) => fila.creadoEn >= desde).sort((a, b) => a.creadoEn - b.creadoEn).slice(0, limite);
    },
    ...extra,
  });
  return { estado, instancia };
}

test('ÍNDICE: mil códigos distintos cuestan UNA lectura de la tabla, no mil', async () => {
  const filas = Array.from({ length: 2_000 }, (_, i) => filaIdx(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, i % 59));
  const { estado, instancia } = indiceDePrueba(filas);
  for (let i = 0; i < 1_000; i += 1) {
    const buscado = await instancia.buscar(cobro.orderCode(`ffffffff-0000-4000-8000-${String(i).padStart(12, '0')}`));
    assert.deepEqual(buscado, { ok: true, valor: null });
  }
  assert.equal(estado.lecturas.length, 1);
  assert.equal(estado.lecturas[0].desde, null);
  assert.deepEqual(instancia.estado(), { pedidos: 2_000, lecturasCompletas: 1, lecturasIncrementales: 0 });
  // Los conocidos salen del índice, también con otra capitalización, sin leer más.
  const conocido = await instancia.buscar(cobro.orderCode(filas[1_234].id).toLowerCase());
  assert.deepEqual(conocido, { ok: true, valor: { serviceInquiryId: filas[1_234].id, planCode: 'analista' } });
  assert.equal(estado.lecturas.length, 1);
});

test('ÍNDICE: el código de cada fila se calcula UNA sola vez al agregarla (no dos)', async () => {
  // Un identificador que cuenta cuántas veces se lo recorre: orderCode lee `length` y `charCodeAt` de cada carácter.
  const lecturasDe = [];
  const idEspia = (n) => {
    const texto = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const cuenta = { charCodeAt: 0 };
    lecturasDe.push(cuenta);
    return { length: texto.length, charCodeAt: (i) => { cuenta.charCodeAt += 1; return texto.charCodeAt(i); }, texto };
  };
  const filas = Array.from({ length: 200 }, (_, i) => {
    const id = idEspia(i);
    return { id, planCode: 'analista', creadoEn: new Date(Date.UTC(2026, 11, 6, 12, i % 59)) };
  });
  const { instancia } = indiceDePrueba(filas);
  assert.equal((await instancia.buscar('DB-ZZZZ-ZZZZ')).ok, true);
  assert.equal(instancia.estado().pedidos, 200);
  for (const cuenta of lecturasDe) assert.equal(cuenta.charCodeAt, 36, 'cada identificador se recorre una sola vez');
});

test('ÍNDICE: un pedido nuevo aparece en segundos y solo se leen los pedidos nuevos (con solape), no la tabla', async () => {
  const viejo = filaIdx('00000000-0000-4000-8000-000000000001', 1);
  const { estado, instancia } = indiceDePrueba([viejo]);
  const nuevoId = '00000000-0000-4000-8000-0000000000aa';
  assert.equal((await instancia.buscar(cobro.orderCode(viejo.id))).ok, true);
  estado.filas.push(filaIdx(nuevoId, 30));
  // Antes del refresco mínimo el desconocido NO va a la base (podría ser un barrido de códigos).
  estado.ahora += 4_000;
  assert.deepEqual(await instancia.buscar(cobro.orderCode(nuevoId)), { ok: true, valor: null });
  assert.equal(estado.lecturas.length, 1);
  // Pasado el refresco mínimo, UNA lectura incremental lo encuentra.
  estado.ahora += 2_000;
  assert.deepEqual(await instancia.buscar(cobro.orderCode(nuevoId)), { ok: true, valor: { serviceInquiryId: nuevoId, planCode: 'analista' } });
  assert.equal(estado.lecturas.length, 2);
  assert.ok(estado.lecturas[1].desde instanceof Date, 'solo lo posterior a lo último leído');
  assert.equal(estado.lecturas[1].desde.getTime(), viejo.creadoEn.getTime() - 5_000, 'con un solape de 5 s por transacciones que confirman fuera de orden');
  assert.deepEqual(instancia.estado(), { pedidos: 2, lecturasCompletas: 1, lecturasIncrementales: 1 });
  // Un barrido de códigos inventados después: como mucho una lectura incremental cada 5 s.
  for (let i = 0; i < 200; i += 1) await instancia.buscar(cobro.orderCode(`eeeeeeee-0000-4000-8000-${String(i).padStart(12, '0')}`));
  assert.equal(estado.lecturas.length, 2);
  estado.ahora += 6_000;
  for (let i = 0; i < 200; i += 1) await instancia.buscar(cobro.orderCode(`eeeeeeee-0000-4000-8000-${String(i).padStart(12, '0')}`));
  assert.equal(estado.lecturas.length, 3, 'una por ventana de refresco, no una por código');
  assert.equal(estado.lecturas[2].limite < 50_000, true, 'la incremental tiene su propio tope, más chico que la carga completa');
});

test('ÍNDICE: lecturas simultáneas comparten UNA, y se vuelve a cargar todo pasado el tiempo de reconstrucción', async () => {
  const { estado, instancia } = indiceDePrueba([filaIdx('00000000-0000-4000-8000-000000000001', 1)]);
  const todas = await Promise.all(Array.from({ length: 25 }, (_, i) => instancia.buscar(cobro.orderCode(`dddddddd-0000-4000-8000-${String(i).padStart(12, '0')}`))));
  assert.ok(todas.every((r) => r.ok && r.valor === null));
  assert.equal(estado.lecturas.length, 1);
  estado.ahora += indice.RECONSTRUIR_MS + 1;
  await instancia.buscar(cobro.orderCode('00000000-0000-4000-8000-000000000001'));
  assert.equal(instancia.estado().lecturasCompletas, 2);
  assert.equal(estado.lecturas[1].desde, null);
});

test('ÍNDICE: el tope de tamaño suelta lo más viejo y un código repetido deja el más reciente', async () => {
  const filas = Array.from({ length: 10 }, (_, i) => filaIdx(`00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, i));
  const { instancia } = indiceDePrueba(filas, { tope: 4 });
  assert.equal((await instancia.buscar(cobro.orderCode(filas[9].id))).valor?.serviceInquiryId, filas[9].id);
  assert.equal(instancia.estado().pedidos, 4);
  // La carga completa trae los 4 más nuevos: el más viejo ya no está (y se lo trata como desconocido).
  assert.equal((await instancia.buscar(cobro.orderCode(filas[0].id))).valor, null);
});

test('ÍNDICE: falla cerrado: sin poder leer no se dice «no existe», y se reintenta después', async () => {
  const { estado, instancia } = indiceDePrueba([filaIdx('00000000-0000-4000-8000-000000000001', 1)]);
  estado.falla = true;
  assert.deepEqual(await instancia.buscar(cobro.orderCode('00000000-0000-4000-8000-000000000001')), { ok: false });
  assert.deepEqual(await instancia.buscar(cobro.orderCode('00000000-0000-4000-8000-000000000001')), { ok: false });
  assert.equal(estado.lecturas.length, 1, 'con la base caída no se lee otra vez antes de la espera mínima');
  estado.ahora += 6_000;
  assert.deepEqual(await instancia.buscar(cobro.orderCode('00000000-0000-4000-8000-000000000001')), { ok: false });
  assert.equal(estado.lecturas.length, 2, 'pasada la espera, vuelve a intentar: no se queda con el fallo');
  estado.falla = false;
  estado.ahora += 6_000;
  assert.equal((await instancia.buscar(cobro.orderCode('00000000-0000-4000-8000-000000000001'))).valor?.planCode, 'analista');
  // Ya cargado, una caída de la base no tumba lo que el índice conoce, pero un desconocido tampoco se declara inexistente.
  estado.falla = true;
  estado.ahora += 6_000;
  assert.equal((await instancia.buscar(cobro.orderCode('00000000-0000-4000-8000-000000000001'))).ok, true);
  assert.deepEqual(await instancia.buscar(cobro.orderCode('00000000-0000-4000-8000-0000000000ff')), { ok: false });
});

test('ÍNDICE: con la base caída, mil códigos desconocidos cuestan UNA lectura por ventana y nunca dicen «no existe»', async () => {
  const conocido = '00000000-0000-4000-8000-000000000001';
  const { estado, instancia } = indiceDePrueba([filaIdx(conocido, 1)]);
  assert.equal((await instancia.buscar(cobro.orderCode(conocido))).ok, true);
  assert.equal(estado.lecturas.length, 1);
  estado.falla = true;
  estado.ahora += 6_000;
  for (let i = 0; i < 1_000; i += 1) {
    const r = await instancia.buscar(cobro.orderCode(`cccccccc-0000-4000-8000-${String(i).padStart(12, '0')}`));
    assert.deepEqual(r, { ok: false }, 'sin poder leer, no se dice «no existe» (falla cerrado)');
  }
  assert.equal(estado.lecturas.length, 2, 'una sola lectura fallida; antes eran mil, una por código');
  // Lo que el índice ya conoce sigue saliendo sin leer.
  assert.equal((await instancia.buscar(cobro.orderCode(conocido))).ok, true);
  assert.equal(estado.lecturas.length, 2);
  // Pasada la espera, un nuevo intento; y con la base de vuelta, el desconocido sí se declara inexistente.
  estado.ahora += 6_000;
  await instancia.buscar(cobro.orderCode('cccccccc-0000-4000-8000-0000000000aa'));
  assert.equal(estado.lecturas.length, 3);
  estado.falla = false;
  estado.ahora += 6_000;
  assert.deepEqual(await instancia.buscar(cobro.orderCode('cccccccc-0000-4000-8000-0000000000bb')), { ok: true, valor: null });
  assert.equal(estado.lecturas.length, 4);
});

test('ÍNDICE: un código mal formado no cuesta ninguna lectura', async () => {
  const { estado, instancia } = indiceDePrueba([]);
  assert.deepEqual(await instancia.buscar('esto no es un código'), { ok: true, valor: null });
  assert.equal(estado.lecturas.length, 0);
});

/* ---------------------------------------- verificar: cuenta sin reactivar */

test('el aviso del núcleo ACCOUNT_NOT_REACTIVATED cambia lo que lee el operador y el correo del cliente', () => {
  assert.equal(cuentaSinReactivar({ code: 'ACCOUNT_NOT_REACTIVATED', status: 'SUSPENDED' }), true);
  for (const nada of [null, undefined, {}, { code: 'OTRA' }]) assert.equal(cuentaSinReactivar(nada), false);

  const activa = mensajeDeVerificacion({ codigo: CODIGO_PEDIDO, vigenteHastaTexto: '20 dic 2026', aviso: null, correo: 'enviado' });
  assert.match(activa, /^Pago verificado y plan activado/u);
  assert.ok(activa.includes('vigente hasta el 20 dic 2026'));

  const suspendida = mensajeDeVerificacion({ codigo: CODIGO_PEDIDO, vigenteHastaTexto: '20 dic 2026', aviso: { code: 'ACCOUNT_NOT_REACTIVATED', status: 'SUSPENDED' }, correo: 'no-salio' });
  assert.match(suspendida, /Pago verificado/u);
  assert.match(suspendida, /el plan NO se reactivó/u);
  assert.match(suspendida, /SUSPENDED/u);
  assert.ok(!/plan activado/u.test(suspendida), suspendida);
  assert.match(suspendida, /NO salió/u, 'sigue diciendo si el correo salió');

  const neutro = pagoRecibidoSinPlanCorreo({ codigo: CODIGO_PEDIDO, planNombre: 'Profesional' });
  assert.match(neutro.subject, /pago recibido/u);
  assert.ok(neutro.text.includes(CODIGO_PEDIDO) && neutro.text.includes('Profesional'));
  assert.ok(!/Ya puedes entrar|vigente/u.test(neutro.text), neutro.text);
  assert.match(neutro.text, /todavía no está activa/u);
});

/* ------------------------------------------- 400 del núcleo y planes sin precio */

test('campoDelRechazo400 traduce el campo del núcleo al del formulario y no inventa uno', () => {
  const con = (path) => ({ status: 400, code: 'VALIDATION_ERROR', details: { issues: [{ code: 'custom', path, message: 'x' }] } });
  assert.equal(campoDelRechazo400(con(['operationNumber'])), 'operationNumber');
  assert.equal(campoDelRechazo400(con(['paidAt'])), 'paidAt');
  assert.equal(campoDelRechazo400(con(['orderCode'])), 'codigo');
  assert.equal(campoDelRechazo400(con(['billingPeriod'])), 'billingPeriod');
  for (const raro of [con(['origin']), con(['planCode']), con(['constructor']), con([]), con([3]), { status: 400, code: 'X' }, { status: 400, code: 'X', details: { issues: 'no' } }, { status: 400, code: 'X', details: { issues: [null] } }]) {
    assert.equal(campoDelRechazo400(raro), null);
  }
});

test('planAdmiteAviso coincide con los planes que tienen precio de lista: a medida no lleva «Ya pagué»', async () => {
  for (const plan of ['analista', 'profesional', 'institucional']) assert.equal(planAdmiteAviso(plan), true);
  for (const plan of ['a-medida', 'gratis', '', 'otro']) assert.equal(planAdmiteAviso(plan), false);
  // Todo plan con monto exacto en la pantalla de pago admite aviso, y ninguno sin él: no se desfasan.
  const { PLANS } = await import('../../src/lib/plans.ts');
  const conLista = PLANS.filter((plan) => plan.code !== 'gratis');
  for (const codigo of [...PLANS.map((plan) => plan.code), 'a-medida']) {
    for (const periodo of ['MONTHLY', 'ANNUAL']) {
      const exacto = cobro.montoExacto(cobro.precioDeLista(conLista, codigo, periodo)) !== null;
      assert.equal(planAdmiteAviso(codigo), exacto, `${codigo} ${periodo}`);
    }
  }
});

/* ------------------------------------------- FX4: la regla del núcleo, también aquí */

// Casos de `payment-claim-rules.spec.ts` / `subscription-reference` del núcleo (feat/nucleo-contrato-cuentas 82cab59): lo que
// el núcleo acepta y rechaza. El cliente y el operador usan UNA función (`referenceCause`), así que las dos puertas coinciden.
const REFERENCIAS_RECHAZADAS = [
  ['ABCDEF', 'PAYMENT_REFERENCE_NO_DIGIT'],
  ['efectivo', 'PAYMENT_REFERENCE_NO_DIGIT'],
  ['000000', 'PAYMENT_REFERENCE_LOW_ENTROPY'],
  ['ababab', 'PAYMENT_REFERENCE_LOW_ENTROPY'],
  ['12345', 'PAYMENT_REFERENCE_TOO_SHORT'],
  ['1-2 3 4 5', 'PAYMENT_REFERENCE_TOO_SHORT'],
  ['AB12É456', 'REFERENCE_INVALID'],
  ['ab1234', 'ok'],
  ['а12345b', 'REFERENCE_INVALID'], // «а» cirílica
  ['123456\u0301', 'REFERENCE_INVALID'], // marca combinante
  ['12*3456', 'REFERENCE_INVALID'],
  ['12\t3456', 'REFERENCE_INVALID'],
];

test('FX4: «ABCDEF» (sin cifra) ya no pasa el cliente: dice por qué, no el genérico', () => {
  const leido = validarOperacion('ABCDEF');
  assert.equal(leido.ok, false);
  assert.match(leido.razon, /al menos una cifra/u);
  assert.doesNotMatch(leido.razon, /No se aceptaron/u);
});

test('FX4: el cliente y el operador aplican la MISMA regla estricta del núcleo, con un mensaje por causa', () => {
  for (const [texto, causa] of REFERENCIAS_RECHAZADAS) {
    assert.equal(adminPuro.referenceCause(texto), causa === 'ok' ? null : causa, `referenceCause(${JSON.stringify(texto)})`);
    // El operador y el cliente colapsan los espacios en blanco antes de mirar: un tabulador llega como espacio.
    if (texto.includes('\t')) continue;
    const operador = adminPuro.operationProblem(texto);
    assert.equal(operador === null, causa === 'ok', `operationProblem(${JSON.stringify(texto)})`);
    if (causa !== 'ok') assert.equal(operador, adminPuro.REFERENCE_CAUSE_MESSAGES[causa]);
  }
  // En el cliente, además de la regla del núcleo rige el texto propio del reclamo (empezar por letra o cifra, 64 caracteres).
  // El tabulador se excluye: el formulario colapsa los espacios en blanco y manda un espacio, que sí es un separador.
  for (const [texto, causa] of REFERENCIAS_RECHAZADAS.filter(([texto]) => !texto.includes('\t'))) {
    assert.equal(validarOperacion(texto).ok, causa === 'ok', `validarOperacion(${JSON.stringify(texto)})`);
  }
  // Una letra de otro alfabeto o con tilde pasa el texto del formulario (es una letra) pero el núcleo la rechaza: ahora también aquí.
  for (const texto of ['AB12É456', 'а12345b', 'Ñ1234567']) {
    const leido = validarOperacion(texto);
    assert.equal(leido.ok, false, texto);
    assert.match(leido.razon, /letras de la a a la z/u);
  }
  // Ancho completo (NFKC) y los separadores permitidos siguen pasando, como en el núcleo.
  assert.equal(validarOperacion('１２３４５６').ok, true);
  assert.equal(validarOperacion('A1-B2_C3 D4#E5/F6.G7').ok, true);
  assert.equal(adminPuro.operationProblem('ABC-123 456'), null);
  assert.equal(adminPuro.operationProblem('12\u200b34\u200c56'), null, 'los caracteres de ancho cero se ignoran como en el núcleo');
  // Los mensajes por causa son distintos entre sí y hablan en español.
  const mensajes = Object.values(adminPuro.REFERENCE_CAUSE_MESSAGES);
  assert.equal(new Set(mensajes).size, 4);
  for (const mensaje of mensajes) assert.match(mensaje, /operación/u);
});

test('FX4: un 400 del núcleo por el número de operación se traduce por causa (details.reason o texto de la incidencia), no al genérico', () => {
  const causas = ['REFERENCE_INVALID', 'PAYMENT_REFERENCE_TOO_SHORT', 'PAYMENT_REFERENCE_LOW_ENTROPY', 'PAYMENT_REFERENCE_NO_DIGIT'];
  for (const causa of causas) {
    const esperado = adminPuro.REFERENCE_CAUSE_MESSAGES[causa];
    // Registrar un pago: `RequestValidationError({ reference, reason: code })`.
    const pago = adminPuro.adminRefusal(fallo(400, 'VALIDATION_ERROR', { reason: causa, reference: 'The reference needs ...' }));
    assert.deepEqual([pago.status, pago.code, pago.message], [400, causa, esperado]);
    // Verificar un reclamo: la incidencia de `reference` lleva «CODIGO: frase».
    const verificar = verificacionRefusal(fallo(400, 'VALIDATION_ERROR', { issues: [{ code: 'custom', path: ['reference'], message: `${causa}: The reference ...` }] }));
    assert.deepEqual([verificar.status, verificar.code, verificar.message], [400, causa, esperado]);
  }
  // Avisar un pago (cliente): la incidencia de `operationNumber` trae solo la frase en inglés del núcleo.
  const frases = {
    REFERENCE_INVALID: 'The operation number may only hold the letters a-z, the digits 0-9 and the separators space - . / _ #: no accented, Cyrillic, symbol or control characters',
    PAYMENT_REFERENCE_TOO_SHORT: 'The operation number needs at least 6 letters or digits',
    PAYMENT_REFERENCE_LOW_ENTROPY: 'The operation number uses too few different characters: it is not a Yape operation number',
    PAYMENT_REFERENCE_NO_DIGIT: 'The operation number needs at least one digit: a Yape operation number is numeric',
  };
  for (const causa of causas) {
    const rechazo = reclamoRefusal(fallo(400, 'VALIDATION_ERROR', { issues: [{ code: 'custom', path: ['operationNumber'], message: frases[causa] }] }));
    assert.deepEqual([rechazo.status, rechazo.code, rechazo.message], [400, causa, adminPuro.REFERENCE_CAUSE_MESSAGES[causa]]);
    assert.doesNotMatch(rechazo.message, /No se aceptaron|El núcleo no aceptó/u);
  }
  // Un 400 que no es por la referencia sigue siendo el genérico.
  assert.equal(reclamoRefusal(fallo(400, 'VALIDATION_ERROR', { issues: [{ code: 'custom', path: ['paidAt'], message: 'The payment time is in the future' }] })).code, 'VALIDATION_ERROR');
  assert.equal(verificacionRefusal(fallo(400, 'VALIDATION_ERROR', { issues: [{ code: 'custom', path: ['amountBob'], message: 'x' }] })).code, 'VALIDATION_ERROR');
});

test('FX4: «Abrir la cuenta de este pedido» lleva el periodo del reclamo y el formulario lo toma por defecto', () => {
  const id = '11111111-2222-4333-8444-555555555555';
  assert.equal(puro.enlaceAbrirCuenta(id, 'ANNUAL'), `/admin/clientes?pedido=${id}&periodo=ANNUAL#nueva-cuenta`);
  assert.equal(puro.enlaceAbrirCuenta(id, 'MONTHLY'), `/admin/clientes?pedido=${id}&periodo=MONTHLY#nueva-cuenta`);
  assert.equal(puro.enlaceAbrirCuenta(id, 'raro'), `/admin/clientes?pedido=${id}#nueva-cuenta`, 'un periodo inválido no viaja');
  assert.equal(puro.periodoDelEnlace('ANNUAL'), 'ANNUAL');
  assert.equal(puro.periodoDelEnlace('MONTHLY'), 'MONTHLY');
  for (const raro of ['', undefined, 'annual', 'ANNUAL; DROP', 7]) assert.equal(puro.periodoDelEnlace(raro), 'MONTHLY');
  const base = '../../src/components/admin';
  const reclamos = readFileSync(new URL(`${base}/reclamos.tsx`, import.meta.url), 'utf8');
  const clientes = readFileSync(new URL(`${base}/clientes.tsx`, import.meta.url), 'utf8');
  const pagina = readFileSync(new URL('../../src/app/admin/(private)/clientes/page.tsx', import.meta.url), 'utf8');
  assert.match(reclamos, /enlaceAbrirCuenta\(reclamo\.serviceInquiryId, reclamo\.billingPeriod\)/u, 'el enlace del reclamo usa el periodo del reclamo');
  assert.match(clientes, /name="billingPeriod" defaultValue=\{prefill\?\.billingPeriod \?\? 'MONTHLY'\}/u, 'el formulario toma el periodo del enlace');
  assert.match(pagina, /billingPeriod: periodoDelEnlace\(pick\('periodo'\)\)/u, 'la página lee el periodo del enlace');
});

test('FX4: el correo «pago recibido» dice qué hacer si aún no se fijó la contraseña', () => {
  const con = pagoRecibidoCorreo({ codigo: CODIGO_PEDIDO, planNombre: 'Profesional', periodo: 'ANNUAL', vigenteHasta: null, enlaceCuenta: 'https://datosbolivia.com/cuenta', enlaceRecuperar: 'https://datosbolivia.com/cuenta/recuperar' });
  for (const texto of [con.text, con.html]) {
    assert.match(texto, /todavía no fijaste tu contraseña/u);
    assert.match(texto, /enlace de activación/u);
    assert.match(texto, /7 días/u);
    assert.ok(texto.includes('https://datosbolivia.com/cuenta/recuperar'));
  }
  const sin = pagoRecibidoCorreo({ codigo: CODIGO_PEDIDO, planNombre: 'Analista', periodo: 'MONTHLY', vigenteHasta: null, enlaceCuenta: null });
  assert.match(sin.text, /todavía no fijaste tu contraseña/u);
  assert.match(sin.text, /\/cuenta\/recuperar/u);
  // El correo neutro (cuenta sin reactivar) no promete entrar: no lleva esa indicación.
  assert.doesNotMatch(pagoRecibidoSinPlanCorreo({ codigo: CODIGO_PEDIDO, planNombre: 'Analista' }).text, /contraseña/u);
});

test('FX4: el POST del reclamo manda serviceInquiryId (lo único que permite al núcleo dar el detalle del 409 a un anónimo)', () => {
  const sinCuenta = cuerpoDelReclamo({ codigo: CODIGO_PEDIDO, planCode: 'profesional', billingPeriod: 'ANNUAL', operationNumber: 'AB12CD34', paidAt: null, serviceInquiryId: PEDIDO_ID, subscriberAccountId: null, origen: '203.0.113.0/24' });
  assert.equal(sinCuenta.serviceInquiryId, PEDIDO_ID);
  assert.equal(sinCuenta.origin, '203.0.113.0/24');
  assert.ok(!('subscriberAccountId' in sinCuenta));
});
