/**
 * El cobro de los planes, sin red y sin navegador: el código de pedido, los
 * datos de pago que vienen de la configuración, el monto esperado de un pago,
 * la fecha que se sugiere al registrarlo y los correos de un pedido nuevo.
 *
 * Puro, para usarlo en el servidor, en el navegador y con `node --test`; por
 * eso los planes llegan como argumento y de `./plans` solo se importan tipos.
 *
 * El único medio de pago es Yape. Quien paga necesita el QR, el beneficiario,
 * el medio, el monto y el código de pedido; WhatsApp y correo son opcionales.
 * Los tres datos obligatorios traen un valor por defecto en el código, que una
 * variable de entorno puede reemplazar. Si el QR es un archivo del sitio y no
 * está, `pagoEstado` lo dice y la página escribe «Pago en configuración» en
 * lugar de dibujar una imagen rota.
 */

import type { Plan } from './plans';

export type Periodo = 'MONTHLY' | 'ANNUAL';

/* --------------------------------------------------------------- código */

/**
 * Sin 0, 1, I, L ni O: un código que se lee en voz alta o se copia a mano no se confunde.
 * La U SÍ está (son 23 letras y 8 cifras: 31 símbolos); un comentario anterior
 * decía lo contrario y el núcleo, que valida la forma, usa este mismo alfabeto.
 */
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

/** Lo que el sitio muestra si el despliegue no pone otra cosa. */
export const PAGO_DEFAULTS = {
  qrUrl: '/cobro/yape-qr-tarjeta.png',
  beneficiario: 'Pablo Arauz Caballero',
  medio: 'Yape',
} as const;

/** Variables con valor por defecto: reemplazarlas es opcional, pero si se ponen deben ser válidas. */
export const PAGO_VARIABLES = ['SERVICIOS_QR_URL', 'SERVICIOS_PAGO_BENEFICIARIO', 'SERVICIOS_PAGO_MEDIO'] as const;

/** Variables que solo agregan una vía de contacto: sin ellas el bloque no las nombra. */
export const PAGO_VARIABLES_OPCIONALES = ['SERVICIOS_WHATSAPP', 'SERVICIOS_CORREO'] as const;

export interface PagoDatos {
  /** Ruta pública (`/cobro/yape-qr-tarjeta.png`) o https de la imagen del QR de cobro. */
  qrUrl: string;
  beneficiario: string;
  /** El medio que se nombra al cliente: «Yape». */
  medio: string;
  /** Solo dígitos, con el prefijo del país (`59170000000`), o `null` si no hay WhatsApp. */
  whatsapp: string | null;
  correo: string | null;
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
 * La ruta de un QR del sitio, relativa a `public/` (`cobro/yape-qr-tarjeta.png`),
 * o `null` si el QR es una dirección https o la ruta intenta salirse de `public/`.
 * Es lo que el servidor busca en disco; la búsqueda no vive aquí para que esta
 * función se pruebe sin tocar archivos.
 */
export function rutaPublicaDeQr(qrUrl: string): string | null {
  if (!qrUrl.startsWith('/') || qrUrl.startsWith('//')) return null;
  const sinConsulta = qrUrl.split(/[?#]/u)[0] ?? '';
  let ruta: string;
  try {
    ruta = decodeURIComponent(sinConsulta);
  } catch {
    return null;
  }
  if (ruta.includes('\\') || ruta.includes('\u0000')) return null;
  const partes = ruta.split('/').filter((parte) => parte !== '');
  if (partes.length === 0 || partes.some((parte) => parte === '.' || parte === '..')) return null;
  return partes.join('/');
}

/**
 * Los datos de pago que el despliegue tiene configurados.
 *
 * Una variable vacía o ausente toma el valor por defecto; una variable con un
 * valor inválido no se disimula con el defecto: el pago no se habilita y
 * `faltan` la nombra para el operador. `existeEnPublic` dice si un archivo
 * local del QR existe (el servidor lo comprueba en disco); sin esa función no
 * se comprueba, que es lo que conviene en el navegador. WhatsApp y correo son
 * opcionales: si faltan o son inválidos simplemente no se ofrecen.
 */
export function pagoEstado(env: Entorno, existeEnPublic?: (rutaRelativa: string) => boolean): PagoEstado {
  const qrUrl = (env['SERVICIOS_QR_URL'] ?? '').trim() || PAGO_DEFAULTS.qrUrl;
  const beneficiario = sinControl(env['SERVICIOS_PAGO_BENEFICIARIO'] ?? '').slice(0, 120) || PAGO_DEFAULTS.beneficiario;
  const medio = sinControl(env['SERVICIOS_PAGO_MEDIO'] ?? '').slice(0, 40) || PAGO_DEFAULTS.medio;
  const whatsapp = (env['SERVICIOS_WHATSAPP'] ?? '').replace(/\D/gu, '');
  const correo = (env['SERVICIOS_CORREO'] ?? '').trim();

  const faltan: string[] = [];
  if (!qrUrlValida(qrUrl)) {
    faltan.push('SERVICIOS_QR_URL');
  } else if (existeEnPublic && qrUrl.startsWith('/')) {
    const local = rutaPublicaDeQr(qrUrl);
    if (local === null || !existeEnPublic(local)) faltan.push('SERVICIOS_QR_URL');
  }
  if (beneficiario.length < 2) faltan.push('SERVICIOS_PAGO_BENEFICIARIO');
  if (medio.length < 2) faltan.push('SERVICIOS_PAGO_MEDIO');
  if (faltan.length > 0) return { configurado: false, faltan };
  return {
    configurado: true,
    datos: {
      qrUrl,
      beneficiario,
      medio,
      whatsapp: whatsapp.length >= 8 ? whatsapp : null,
      correo: CORREO.test(correo) ? correo : null,
    },
  };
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

/**
 * El monto exacto que se le pide pagar a alguien por QR, o `null` si el plan no
 * tiene precio fijo en ese periodo (se cotiza, o el monto es un piso «desde»).
 * Se decide por el precio recibido y no por el nombre del plan: un plan con
 * precio fijo muestra QR y monto; uno sin él, «a convenir».
 */
export function montoExacto(precio: Precio | null): number | null {
  if (!precio || precio.monto === null || precio.desde) return null;
  return precio.monto;
}

export const miles = (valor: number): string => String(Math.round(valor)).replace(/\B(?=(\d{3})+(?!\d))/gu, '.');

/** «Bs 1.400», como se escribe en Bolivianos. */
export const bs = (monto: number): string => `Bs ${miles(monto)}`;

/** «350,00» o «1.250,50»: el formato boliviano, con dos decimales. */
export function formatAmount(valor: number): string {
  const [entero = '0', decimales = '00'] = valor.toFixed(2).split('.');
  return `${miles(Number(entero))},${decimales}`;
}

/** El precio de lista como se lee en un texto: «Bs 150 por mes o Bs 1.500 por año». */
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

/** El mayor monto que se acepta escribir (Bs 10.000.000): arriba de eso es un error de tecleo, no un cobro. */
export const MONTO_MAXIMO = 10_000_000;

/**
 * El monto que escribió el operador, en el formato boliviano: el punto separa
 * miles y la coma es el decimal («1.250,50»).
 *
 * Lo que puede leerse de dos maneras se rechaza en lugar de adivinarlo: «1,250»
 * son 1,25 bolivianos en Bolivia y 1.250 en el formato inglés, y un error ahí
 * mueve el cobro por mil. Se acepta «1.250» (miles, sin decimales), «350.5» y
 * «350.50» (un punto con uno o dos decimales no puede ser de miles) y «1.250,50».
 * No se aceptan ceros a la izquierda («0.500», «01.250»: ¿quinientos, o medio
 * boliviano?), ni más de 20 caracteres, ni montos sobre `MONTO_MAXIMO`.
 */
export function parseAmount(raw: string): MontoLeido {
  const texto = raw.replace(/\s/gu, '').replace(/^bs\.?/iu, '');
  if (texto === '') return { ok: false, reason: 'Falta el monto.' };
  if (texto.length > 20) return { ok: false, reason: 'El monto es demasiado largo.' };
  if (!/^[0-9.,]+$/u.test(texto)) return { ok: false, reason: 'El monto lleva solo cifras, punto y coma.' };

  const ambiguo = (): MontoLeido => ({
    ok: false,
    reason: `«${texto}» puede leerse de dos maneras. Escribirlo como 1.250,00 (punto para los miles, coma para los decimales).`,
  });
  const formato = (): MontoLeido => ({
    ok: false,
    reason: 'No se entiende el monto. Escribirlo como 1.250,00 (punto para los miles, coma para los decimales), sin ceros a la izquierda.',
  });

  // Enteros sin ceros a la izquierda, con o sin puntos de miles.
  const entero = /^(0|[1-9]\d*|[1-9]\d{0,2}(\.\d{3})+)$/u;

  let numero: string;
  if (texto.includes(',')) {
    const partes = texto.split(',');
    if (partes.length !== 2) return formato();
    const [parteEntera = '', decimales = ''] = partes;
    if (/^\d{3}$/u.test(decimales)) return ambiguo();
    if (!/^\d{1,2}$/u.test(decimales)) return formato();
    if (!entero.test(parteEntera)) return formato();
    numero = `${parteEntera.replace(/\./gu, '')}.${decimales}`;
  } else if (/^[1-9]\d{0,2}(\.\d{3})+$/u.test(texto)) {
    numero = texto.replace(/\./gu, '');
  } else if (/^(0|[1-9]\d*)(\.\d{1,2})?$/u.test(texto)) {
    numero = texto;
  } else if (/^\d+\.\d{3}$/u.test(texto)) {
    return ambiguo();
  } else {
    return formato();
  }

  const value = Math.round(Number(numero) * 100) / 100;
  if (!Number.isFinite(value) || value <= 0) return { ok: false, reason: 'El monto debe ser mayor que cero.' };
  if (value > MONTO_MAXIMO) return { ok: false, reason: `El monto no puede pasar de Bs ${miles(MONTO_MAXIMO)}.` };
  return { ok: true, value };
}

export type Cotejo = 'igual' | 'distinto' | 'sin-lista';

/**
 * El monto escrito frente al precio de lista. Con «desde» (un plan cuyo precio es
 * un piso: ninguno de la tabla actual, pero el tipo lo admite) un monto igual o
 * mayor está bien. Sin precio de lista no hay con qué compararlo.
 */
export function cotejarMonto(monto: number, lista: Precio | null): Cotejo {
  if (!lista || lista.monto === null) return 'sin-lista';
  if (lista.desde) return monto + 0.005 >= lista.monto ? 'igual' : 'distinto';
  return Math.abs(monto - lista.monto) < 0.005 ? 'igual' : 'distinto';
}

/**
 * La referencia de un pago como el núcleo la compara (`referenceKey`): Unicode
 * NFKC, minúsculas y solo letras y dígitos ASCII. Espacios, guiones, caracteres
 * de ancho cero y cualquier otra puntuación no hacen distinta a una referencia.
 * Es la misma regla que usa la base para su índice único; si el núcleo la
 * cambia, esta función y su prueba deben cambiar con ella.
 *
 * La referencia obligatoria de un pago es el NÚMERO DE OPERACIÓN DE YAPE que
 * muestra el comprobante, no el código de pedido: el código identifica el
 * pedido y se repite en cada renovación, la operación es única por pago.
 */
export function claveReferencia(referencia: string): string {
  return referencia.normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/gu, '');
}

/**
 * Aviso, no decisión: si la referencia ya consta en un pago EN PIE del libro
 * que el tablero conoce. Quien decide si una referencia es única es el núcleo
 * (índice único global); el tablero solo avisa antes de enviar.
 *
 * Un pago anulado NO gasta su referencia: el núcleo la libera al anular
 * (`releaseReference`), de modo que el número de operación puede volver a
 * registrarse. Por eso no cuentan ni la fila del reverso (no es un pago sino la
 * anulación de uno), ni el pago que su propia fila da por anulado
 * (`reversedByPaymentId`), ni el que un reverso nombra (`reversesPaymentId`).
 */
export function referenciaRepetida(
  referencia: string,
  pagos: ReadonlyArray<{
    subscriberPaymentId?: string | null;
    reference: string | null;
    kind?: string | null;
    reversesPaymentId?: string | null;
    reversedByPaymentId?: string | null;
  }>,
): boolean {
  const buscada = claveReferencia(referencia);
  if (buscada === '') return false;
  const anulados = new Set<string>();
  for (const pago of pagos) {
    if (pago.kind === 'REVERSAL' && pago.reversesPaymentId) anulados.add(pago.reversesPaymentId);
  }
  return pagos.some((pago) => {
    if (pago.kind === 'REVERSAL' || pago.reversedByPaymentId) return false;
    if (pago.subscriberPaymentId && anulados.has(pago.subscriberPaymentId)) return false;
    return claveReferencia(pago.reference ?? '') === buscada;
  });
}

/* -------------------------------------------------------------- portapapeles */

export interface MediosDeCopia {
  /** `navigator.clipboard`; no existe en una página http (Contabo :3050) ni en navegadores viejos. */
  clipboard?: { writeText?: (texto: string) => Promise<void> } | null;
  /** Plan B: copiar con `document.execCommand('copy')` sobre un campo temporal. */
  execCommand?: ((texto: string) => boolean) | null;
}

/** Copia un texto con lo que el navegador ofrezca; `false` si nada lo logra, sin lanzar nunca. */
export async function copiarTexto(texto: string, medios: MediosDeCopia): Promise<boolean> {
  const portapapeles = medios.clipboard;
  if (portapapeles && typeof portapapeles.writeText === 'function') {
    try {
      await portapapeles.writeText(texto);
      return true;
    } catch {
      // Permiso denegado o contexto no seguro: se prueba el plan B.
    }
  }
  if (medios.execCommand) {
    try {
      return medios.execCommand(texto) === true;
    } catch {
      return false;
    }
  }
  return false;
}

/* ----------------------------------------------------------- límite del acuse */

/**
 * La clave con que se cuentan los acuses por correo: la misma persona escribe
 * `Ana.Perez+a@gmail.com` y `anaperez@googlemail.com` y es un solo buzón. NFKC,
 * minúsculas, sin caracteres de ancho cero, sin el sufijo `+etiqueta` y, en
 * Gmail, sin puntos; `googlemail.com` es `gmail.com`.
 */
export function claveCorreo(correo: string): string {
  const normal = correo
    .normalize('NFKC')
    .replace(/[​-‍⁠﻿]/gu, '')
    // NFKC lleva el punto de ancho completo a «.», pero no el punto ideográfico (U+3002): `gmail。com` es `gmail.com` al escribirlo.
    .replace(/\u3002/gu, '.')
    // Controles (un NUL o un salto al final de lo escrito): no son parte de ningún buzón.
    .replace(/\p{Cc}/gu, '')
    .trim()
    .toLowerCase();
  const arroba = normal.lastIndexOf('@');
  if (arroba <= 0) return normal;
  let local = normal.slice(0, arroba);
  let dominio = normal.slice(arroba + 1);
  const mas = local.indexOf('+');
  if (mas > 0) local = local.slice(0, mas);
  // `ana@gmail.com.` (punto final: la forma absoluta del dominio) es el mismo buzón que `ana@gmail.com`.
  dominio = dominio.replace(/\.+$/u, '');
  if (dominio === 'googlemail.com') dominio = 'gmail.com';
  if (dominio === 'gmail.com') local = local.replace(/\./gu, '');
  return `${local}@${dominio}`;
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

export const escapar = (valor: string): string =>
  valor
    .replace(/&/gu, '&amp;')
    .replace(/</gu, '&lt;')
    .replace(/>/gu, '&gt;')
    .replace(/"/gu, '&quot;')
    .replace(/'/gu, '&#39;');

export const unaLinea = (valor: string, max: number): string => sinControl(valor).slice(0, max);

export function armar(subject: string, parrafos: readonly string[]): Correo {
  return {
    subject,
    text: parrafos.join('\n\n'),
    html: parrafos.map((p) => `<p>${escapar(p).replace(/\n/gu, '<br>')}</p>`).join(''),
  };
}

export interface AcuseEntrada {
  codigo: string;
  /** El nombre del plan sale de la lista fija del sitio, nunca de lo que escribió quien hizo el pedido. */
  planNombre: string;
  /** «Bs 150 por mes o Bs 1.500 por año», o `null` si el plan no tiene precio de lista. */
  precio: string | null;
  pago: PagoEstado;
}

/**
 * El acuse que recibe quien hizo un pedido, a una dirección que nadie verificó.
 *
 * Texto fijo más el código de pedido: ningún dato que haya escrito quien llena
 * el formulario (ni su nombre) entra al cuerpo, porque ese cuerpo llega con la
 * firma del sitio a un buzón ajeno y serviría para suplantarlo. Los datos de
 * pago salen de la configuración, no del formulario.
 */
export function acuseCorreo(entrada: AcuseEntrada): Correo {
  const parrafos: string[] = [
    `Recibimos el pedido de «${unaLinea(entrada.planNombre, 80)}».`,
    `Código de pedido: ${entrada.codigo}\nGuardarlo: identifica el pedido. Al pagar, escribirlo en el mensaje del pago; el número de operación del comprobante se pide después para confirmarlo.`,
  ];
  if (entrada.pago.configurado && entrada.precio) {
    const d = entrada.pago.datos;
    const contacto: string[] = [];
    if (d.correo) contacto.push(`a ${d.correo}`);
    if (d.whatsapp) contacto.push(`por WhatsApp al +${d.whatsapp}`);
    parrafos.push(
      `Precio de lista: ${entrada.precio}.\nPago por ${d.medio} a nombre de ${d.beneficiario}. El código QR y el monto exacto están en la sección «Cómo pagar» de Planes y servicios del sitio.${contacto.length > 0 ? ` Después de pagar, enviar el comprobante con el código ${contacto.join(' o ')}.` : ''}`,
    );
  } else {
    parrafos.push('En un día hábil llega la propuesta con el monto, que se paga por Yape con ese mismo código.');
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

/**
 * El aviso único que recibe el operador cuando se pasa el tope de avisos por
 * hora: en vez de un correo por pedido (que una avalancha de pedidos falsos
 * convertiría en una inundación de su buzón), uno solo que dice que los pedidos
 * siguen guardándose y dónde verlos. Texto fijo: no lleva nada escrito por
 * quien llenó el formulario.
 */
export function resumenOperadorCorreo(tope: number): Correo {
  return armar('Pedidos nuevos: se pasó el tope de avisos por hora', [
    `Llegaron más de ${tope} pedidos en una hora. Los avisos por correo se detienen hasta la hora siguiente para no llenar este buzón.`,
    'Los pedidos no se pierden: siguen guardándose. Abrir el portal de operadores, sección Pedidos, para verlos todos.',
  ]);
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
