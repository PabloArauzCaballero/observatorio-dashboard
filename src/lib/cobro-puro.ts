/**
 * El cobro de los planes, sin red y sin navegador: el código de pedido, los
 * datos de pago que vienen de la configuración, el monto esperado de un pago,
 * la fecha que se sugiere al registrarlo y los correos de un pedido nuevo.
 *
 * Puro, para usarlo en el servidor, en el navegador y con `node --test`; por
 * eso los planes llegan como argumento y de `./plans` solo se importan tipos.
 *
 * Ningún dato de pago vive en el código: el QR, el beneficiario, el banco, el
 * WhatsApp y el correo de ventas salen de variables de entorno. Si falta una,
 * `pagoEstado` lo dice y la página escribe «Pago en configuración» en lugar de
 * inventar un dato.
 */

import type { Plan } from './plans';

export type Periodo = 'MONTHLY' | 'ANNUAL';

/* --------------------------------------------------------------- código */

/** Sin 0, 1, I, L, O ni U: un código que se lee en voz alta o se copia a mano no se confunde. */
const ALFABETO = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const BASE = BigInt(ALFABETO.length);
const LARGO = 8;

/**
 * El código corto que acompaña a un pedido (o a una cuenta): `DB-XXXX-XXXX`.
 *
 * Sale del identificador que ya guarda el núcleo, con una función fija, así que
 * el cliente, el operador en «Pedidos» y el operador al registrar el pago ven el
 * mismo código sin que nadie tenga que guardarlo ni sincronizarlo. Son ocho
 * símbolos de 31 posibles (casi 8,5 × 10¹¹): un choque entre dos pedidos es
 * tan improbable que, si ocurriera, el operador lo vería por el nombre.
 */
export function orderCode(id: string): string {
  // FNV-1a de 64 bits sobre el identificador completo.
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < id.length; i += 1) {
    hash ^= BigInt(id.charCodeAt(i));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  let resto = hash % BASE ** BigInt(LARGO);
  let letras = '';
  for (let i = 0; i < LARGO; i += 1) {
    letras = ALFABETO.charAt(Number(resto % BASE)) + letras;
    resto /= BASE;
  }
  return `DB-${letras.slice(0, 4)}-${letras.slice(4)}`;
}

const CODIGO = /^DB-[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/u;

/** Si un texto tiene la forma de un código de pedido. */
export function isOrderCode(texto: string): boolean {
  return CODIGO.test(texto.trim().toUpperCase());
}

/* ------------------------------------------------------ datos de pago */

/** Las variables de entorno con los datos de pago, en el orden en que se piden. */
export const PAGO_VARIABLES = [
  'SERVICIOS_QR_URL',
  'SERVICIOS_PAGO_BENEFICIARIO',
  'SERVICIOS_PAGO_BANCO',
  'SERVICIOS_WHATSAPP',
  'SERVICIOS_CORREO',
] as const;

export interface PagoDatos {
  /** Ruta pública (`/qr-cobro.png`) o https de la imagen del QR de cobro. */
  qrUrl: string;
  beneficiario: string;
  banco: string;
  /** Solo dígitos, con el prefijo del país: `59170000000`. */
  whatsapp: string;
  correo: string;
}

export type PagoEstado =
  | { configurado: true; datos: PagoDatos }
  | { configurado: false; faltan: readonly string[] };

type Entorno = Readonly<Record<string, string | undefined>>;

const sinControl = (valor: string): string =>
  valor.replace(/[\u0000-\u001f\u007f]/gu, ' ').replace(/\s+/gu, ' ').trim();

const CORREO = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u;

/** Una imagen propia del sitio (`/…`, sin `//`) o una https; nunca `javascript:` ni `data:`. */
export function qrUrlValida(valor: string): boolean {
  return /^\/(?!\/)[^\s"'<>\\]*$/u.test(valor) || /^https:\/\/[^\s"'<>\\]+$/u.test(valor);
}

/**
 * Los datos de pago que el despliegue tiene configurados. Con que falte o sea
 * inválida una de las cinco, el pago no se habilita: media configuración es
 * peor que ninguna, porque el cliente vería un QR sin beneficiario o un
 * beneficiario sin QR. `faltan` nombra las variables para el operador.
 */
export function pagoEstado(env: Entorno): PagoEstado {
  const qrUrl = (env['SERVICIOS_QR_URL'] ?? '').trim();
  const beneficiario = sinControl(env['SERVICIOS_PAGO_BENEFICIARIO'] ?? '').slice(0, 120);
  const banco = sinControl(env['SERVICIOS_PAGO_BANCO'] ?? '').slice(0, 120);
  const whatsapp = (env['SERVICIOS_WHATSAPP'] ?? '').replace(/\D/gu, '');
  const correo = (env['SERVICIOS_CORREO'] ?? '').trim();

  const faltan: string[] = [];
  if (!qrUrlValida(qrUrl)) faltan.push('SERVICIOS_QR_URL');
  if (beneficiario.length < 2) faltan.push('SERVICIOS_PAGO_BENEFICIARIO');
  if (banco.length < 2) faltan.push('SERVICIOS_PAGO_BANCO');
  if (whatsapp.length < 8) faltan.push('SERVICIOS_WHATSAPP');
  if (!CORREO.test(correo)) faltan.push('SERVICIOS_CORREO');
  if (faltan.length > 0) return { configurado: false, faltan };
  return { configurado: true, datos: { qrUrl, beneficiario, banco, whatsapp, correo } };
}

/* -------------------------------------------------------------- precios */

type PrecioPlan = Pick<Plan, 'code' | 'mensual' | 'anual' | 'desde'>;

export interface Precio {
  /** Bolivianos; `null` es «se cotiza». */
  monto: number | null;
  /** El monto es un piso («desde Bs 5.000»). */
  desde: boolean;
}

/** El precio de lista de un plan en un periodo; `null` si el plan no existe o no es de pago. */
export function precioDeLista(planes: readonly PrecioPlan[], codigo: string, periodo: Periodo): Precio | null {
  const plan = planes.find((p) => p.code === codigo);
  if (!plan || plan.code === 'gratis') return null;
  const monto = periodo === 'ANNUAL' ? plan.anual : plan.mensual;
  return { monto: monto === null || monto <= 0 ? null : monto, desde: plan.desde === true };
}

export const miles = (valor: number): string => String(Math.round(valor)).replace(/\B(?=(\d{3})+(?!\d))/gu, '.');

/** «Bs 1.400», como se escribe en Bolivianos. */
export const bs = (monto: number): string => `Bs ${miles(monto)}`;

/** «350,00» o «1.250,50»: el formato boliviano, con dos decimales. */
export function formatAmount(valor: number): string {
  const [entero = '0', decimales = '00'] = valor.toFixed(2).split('.');
  return `${miles(Number(entero))},${decimales}`;
}

/** El precio de lista como se lee en un texto: «Bs 350 por mes o Bs 3.500 por año». */
export function lineaDePrecio(planes: readonly PrecioPlan[], codigo: string): string | null {
  const mensual = precioDeLista(planes, codigo, 'MONTHLY');
  const anual = precioDeLista(planes, codigo, 'ANNUAL');
  if (!mensual || mensual.monto === null) return null;
  const partes = [`${mensual.desde ? 'desde ' : ''}${bs(mensual.monto)} por mes`];
  if (anual?.monto != null) partes.push(`${bs(anual.monto)} por año`);
  return partes.join(' o ');
}

/* ------------------------------------------------------ monto escrito */

export type MontoLeido = { ok: true; value: number } | { ok: false; reason: string };

/**
 * El monto que escribió el operador, en el formato boliviano: el punto separa
 * miles y la coma es el decimal («1.250,50»).
 *
 * Lo que puede leerse de dos maneras se rechaza en lugar de adivinarlo: «1,250»
 * son 1,25 bolivianos en Bolivia y 1.250 en el formato inglés, y un error ahí
 * mueve el cobro por mil. Se acepta «1.250» (miles, sin decimales), «350.5» y
 * «350.50» (un punto con uno o dos decimales no puede ser de miles) y «1.250,50».
 */
export function parseAmount(raw: string): MontoLeido {
  const texto = raw.replace(/\s/gu, '').replace(/^bs\.?/iu, '');
  if (texto === '') return { ok: false, reason: 'Falta el monto.' };
  if (!/^[0-9.,]+$/u.test(texto)) return { ok: false, reason: 'El monto lleva solo cifras, punto y coma.' };

  const ambiguo = (): MontoLeido => ({
    ok: false,
    reason: `«${texto}» puede leerse de dos maneras. Escribirlo como 1.250,00 (punto para los miles, coma para los decimales).`,
  });
  const formato = (): MontoLeido => ({
    ok: false,
    reason: 'No se entiende el monto. Escribirlo como 1.250,00 (punto para los miles, coma para los decimales).',
  });

  let numero: string;
  if (texto.includes(',')) {
    const partes = texto.split(',');
    if (partes.length !== 2) return formato();
    const [entero = '', decimales = ''] = partes;
    if (/^\d{3}$/u.test(decimales)) return ambiguo();
    if (!/^\d{1,2}$/u.test(decimales)) return formato();
    if (!/^(\d+|\d{1,3}(\.\d{3})+)$/u.test(entero)) return formato();
    numero = `${entero.replace(/\./gu, '')}.${decimales}`;
  } else if (/^\d{1,3}(\.\d{3})+$/u.test(texto)) {
    numero = texto.replace(/\./gu, '');
  } else if (/^\d+(\.\d{1,2})?$/u.test(texto)) {
    numero = texto;
  } else {
    return formato();
  }

  const value = Math.round(Number(numero) * 100) / 100;
  if (!Number.isFinite(value) || value <= 0) return { ok: false, reason: 'El monto debe ser mayor que cero.' };
  return { ok: true, value };
}

export type Cotejo = 'igual' | 'distinto' | 'sin-lista';

/**
 * El monto escrito frente al precio de lista. Con «desde» (el institucional) un
 * monto igual o mayor está bien: es un piso. Sin precio de lista no hay con qué
 * compararlo.
 */
export function cotejarMonto(monto: number, lista: Precio | null): Cotejo {
  if (!lista || lista.monto === null) return 'sin-lista';
  if (lista.desde) return monto + 0.005 >= lista.monto ? 'igual' : 'distinto';
  return Math.abs(monto - lista.monto) < 0.005 ? 'igual' : 'distinto';
}

/** Si la referencia ya está en un pago de la cuenta (sin importar mayúsculas ni espacios). */
export function referenciaRepetida(
  referencia: string,
  pagos: ReadonlyArray<{ reference: string | null }>,
): boolean {
  const clave = (valor: string): string => valor.replace(/\s+/gu, ' ').trim().toLowerCase();
  const buscada = clave(referencia);
  return buscada !== '' && pagos.some((pago) => clave(pago.reference ?? '') === buscada);
}

/* ---------------------------------------------------------------- fechas */

const HORA_MS = 3_600_000;
/** La Paz va seis horas atrás de Greenwich todo el año; no hay horario de verano. */
const LA_PAZ_MS = -4 * HORA_MS;

/** El día `AAAA-MM-DD` de La Paz en que cae un instante. */
export function diaDeLaPaz(ms: number): string {
  return new Date(ms + LA_PAZ_MS).toISOString().slice(0, 10);
}

/** Suma meses a un día `AAAA-MM-DD`; el 31 de enero más un mes es el 28 (o 29) de febrero. */
export function sumarMeses(dia: string, meses: number): string {
  const [a = 1970, m = 1, d = 1] = dia.split('-').map(Number);
  const total = m - 1 + meses;
  const anio = a + Math.floor(total / 12);
  const mes = ((total % 12) + 12) % 12;
  const ultimo = new Date(Date.UTC(anio, mes + 1, 0)).getUTCDate();
  return `${String(anio).padStart(4, '0')}-${String(mes + 1).padStart(2, '0')}-${String(Math.min(d, ultimo)).padStart(2, '0')}`;
}

/**
 * La fecha «Cubre hasta» que se sugiere: un mes (o doce) después del mayor entre
 * hoy y la vigencia actual. Pagar antes de tiempo suma al saldo que queda, no
 * lo pierde; pagar tarde cuenta desde hoy, no desde el vencimiento.
 */
export function coberturaSugerida(vigenteHasta: string | null, periodo: Periodo, ahoraMs: number): string {
  const hoy = diaDeLaPaz(ahoraMs);
  const vence = vigenteHasta ? Date.parse(vigenteHasta) : Number.NaN;
  const vencimiento = Number.isFinite(vence) ? diaDeLaPaz(vence) : hoy;
  return sumarMeses(vencimiento > hoy ? vencimiento : hoy, periodo === 'ANNUAL' ? 12 : 1);
}

/* --------------------------------------------------------------- correos */

export interface Correo {
  subject: string;
  text: string;
  html: string;
}

const escapar = (valor: string): string =>
  valor
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;');

const unaLinea = (valor: string, max: number): string => sinControl(valor).slice(0, max);

function armar(subject: string, parrafos: readonly string[]): Correo {
  return {
    subject,
    text: parrafos.join('\n\n'),
    html: parrafos.map((p) => `<p>${escapar(p).replace(/\n/gu, '<br>')}</p>`).join(''),
  };
}

export interface AcuseEntrada {
  nombre: string;
  codigo: string;
  planNombre: string;
  /** «Bs 350 por mes o Bs 3.500 por año», o `null` si el plan se cotiza. */
  precio: string | null;
  pago: PagoEstado;
}

/** El acuse que recibe quien hizo un pedido: el código, y cómo pagar si el sitio lo tiene configurado. */
export function acuseCorreo(entrada: AcuseEntrada): Correo {
  const nombre = unaLinea(entrada.nombre, 160);
  const parrafos: string[] = [
    `${nombre ? `${nombre}: ` : ''}recibimos el pedido de «${unaLinea(entrada.planNombre, 80)}».`,
    `Código de pedido: ${entrada.codigo}\nGuardarlo: es la referencia obligatoria del pago. Sin ese código en la glosa o el concepto no se puede saber a qué pedido corresponde.`,
  ];
  if (entrada.pago.configurado && entrada.precio) {
    const d = entrada.pago.datos;
    parrafos.push(
      `Precio de lista: ${entrada.precio}.\nBeneficiario: ${d.beneficiario}\nBanco: ${d.banco}\nEl código QR está en la sección «Cómo pagar» de Planes y servicios del sitio. Después de pagar, enviar el comprobante con el código a ${d.correo} o por WhatsApp al +${d.whatsapp}.`,
    );
  } else {
    parrafos.push('En un día hábil llega la propuesta con el monto y los datos de pago, que se pagan con ese mismo código.');
  }
  parrafos.push('La cuenta se activa el mismo día hábil en que se confirma el pago.', 'DatosBolivia.com');
  return armar(`DatosBolivia.com: pedido recibido (${entrada.codigo})`, parrafos);
}

export interface PedidoOperador {
  codigo: string;
  nombre: string;
  correo: string;
  organizacion: string | null;
  telefono: string | null;
  planNombre: string;
  mensaje: string;
}

/** El aviso al operador por un pedido nuevo. */
export function avisoOperadorCorreo(pedido: PedidoOperador): Correo {
  const lineas = [
    `Pedido nuevo ${pedido.codigo}: ${unaLinea(pedido.planNombre, 80)}`,
    `Quién: ${unaLinea(pedido.nombre, 160)} <${unaLinea(pedido.correo, 200)}>`,
    ...(pedido.organizacion ? [`Organización: ${unaLinea(pedido.organizacion, 160)}`] : []),
    ...(pedido.telefono ? [`Teléfono: ${unaLinea(pedido.telefono, 40)}`] : []),
  ].join('\n');
  const mensaje = pedido.mensaje.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, ' ').trim().slice(0, 600);
  return armar(`Pedido nuevo ${pedido.codigo}: ${unaLinea(pedido.planNombre, 60)}`, [
    lineas,
    `Mensaje:\n${mensaje}`,
    'Abrir el portal de operadores, sección Pedidos, para contestarlo y crear la cuenta.',
  ]);
}
