import 'server-only';

/**
 * Cuántas veces puede pedir algo una misma dirección en una ventana de tiempo.
 *
 * Vive en la memoria del proceso, como el límite del asistente: cada servidor
 * corre un solo proceso, así que alcanza. Lo que no hace es sobrevivir a un
 * despliegue —el contador vuelve a cero— ni distinguir a dos personas detrás de
 * la misma dirección (una oficina, una universidad). Es un freno a la copia con
 * scripts, no una cuenta exacta; la cuenta exacta es la de los planes.
 */

const ventanas = new Map<string, Map<string, number[]>>();

/**
 * La dirección del lector detrás del proxy de Coolify.
 *
 * No la primera de `X-Forwarded-For`: esa la escribe quien pide, y bastaba
 * cambiarla en cada pedido para saltarse todos los topes. Cada proxy agrega la
 * dirección de quien le habló al final de la lista, así que la confiable es la
 * que agregó el último proxy propio. `PROXY_SALTOS` dice cuántos hay delante
 * del tablero (uno en Coolify).
 */
export function clientIp(request: Request): string {
  const saltos = Math.max(1, Number.parseInt(process.env.PROXY_SALTOS ?? '1', 10) || 1);
  const cadena = (request.headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((parte) => parte.trim())
    .filter(Boolean);
  const reenviada = cadena.length >= saltos ? cadena[cadena.length - saltos] : undefined;
  return reenviada || request.headers.get('x-real-ip')?.trim() || 'sin-ip';
}

export interface Admission {
  ok: boolean;
  /** Segundos hasta que se libere un lugar, cuando no hay. */
  retryAfter: number;
  /**
   * Quita el pedido que esta admisión anotó. Para quien admite un pedido y
   * después lo rechaza por otro motivo: un pedido rechazado no cuenta.
   */
  deshacer?: () => void;
}

/**
 * Cuántas direcciones recuerda cada contador, como máximo.
 *
 * Sin tope, quien presenta una dirección distinta en cada pedido hace crecer la
 * memoria del proceso sin límite. Con tope, al llegar la dirección número
 * `MAX_CLAVES_POR_CONTADOR + 1` se descarta la que hace más tiempo que no pide
 * (el `Map` conserva el orden de inserción, y cada uso vuelve a insertar la
 * clave al final): una operación O(1) por pedido, sin recorrer el mapa. Una
 * dirección que pide con regularidad se queda; solo se olvida la que dejó de
 * pedir antes que otras 10.000.
 */
export const MAX_CLAVES_POR_CONTADOR = 10_000;

/** Cada cuánto se barren, fuera de la ruta de los pedidos, las direcciones vencidas. */
export const BARRIDO_MS = 5 * 60 * 1000;

/** La ventana de cada contador, para que el barrido sepa qué está vencido. */
const ventanaDe = new Map<string, number>();
let barridoArmado = false;

function armarBarrido(): void {
  if (barridoArmado) return;
  barridoArmado = true;
  const temporizador = setInterval(() => limpiarVencidas(), BARRIDO_MS) as unknown as {
    unref?: () => void;
  };
  // Un temporizador que mantuviera vivo el proceso trabaría un cierre ordenado.
  temporizador.unref?.();
}

/**
 * Vuelve a poner `clave` como la más reciente de `cupo` y, si el mapa pasó el
 * tope, descarta las más antiguas. Costo constante por llamada.
 */
function guardar<T>(cupo: Map<string, T>, clave: string, valor: T): void {
  cupo.delete(clave);
  cupo.set(clave, valor);
  while (cupo.size > MAX_CLAVES_POR_CONTADOR) {
    const masAntigua = cupo.keys().next();
    if (masAntigua.done) break;
    cupo.delete(masAntigua.value);
  }
}

/** Cuántos tiempos del principio de `tiempos` (ordenados) ya están fuera de la ventana. */
function vencidos(tiempos: readonly number[], ahora: number, ventanaMs: number): number {
  let i = 0;
  while (i < tiempos.length && ahora - (tiempos[i] as number) >= ventanaMs) i += 1;
  return i;
}

/**
 * Descarta de todos los contadores las direcciones sin actividad dentro de su
 * ventana. La llama un temporizador cada `BARRIDO_MS`; recorre los mapas, por
 * eso no va en la ruta de cada pedido. Devuelve cuántas claves quitó.
 */
export function limpiarVencidas(ahora: number = Date.now()): number {
  let quitadas = 0;
  for (const [nombre, cupo] of ventanas) {
    const ms = ventanaDe.get(nombre) ?? DAY_MS;
    for (const [clave, tiempos] of cupo) {
      if (vencidos(tiempos, ahora, ms) === tiempos.length) {
        cupo.delete(clave);
        quitadas += 1;
      }
    }
  }
  for (const [nombre, cupo] of gastos) {
    const ms = ventanaDe.get(nombre) ?? DAY_MS;
    for (const [clave, lista] of cupo) {
      if (lista.every((g) => ahora - g.t >= ms)) {
        cupo.delete(clave);
        quitadas += 1;
      }
    }
  }
  return quitadas;
}

/** Cuántas direcciones recuerda cada contador ahora; para pruebas y diagnóstico. */
export function tamanosDeContadores(): Record<string, number> {
  const tamanos: Record<string, number> = {};
  for (const [nombre, cupo] of ventanas) tamanos[`pedidos:${nombre}`] = cupo.size;
  for (const [nombre, cupo] of gastos) tamanos[`filas:${nombre}`] = cupo.size;
  return tamanos;
}

/**
 * Admite un pedido de `ip` en el cupo `nombre` si en los últimos `ventanaMs`
 * hubo menos de `maximo`. Un pedido rechazado no cuenta: quien insiste no
 * alarga su propia espera.
 */
export function admit(nombre: string, ip: string, maximo: number, ventanaMs: number): Admission {
  const ahora = Date.now();
  armarBarrido();
  ventanaDe.set(nombre, ventanaMs);
  let cupo = ventanas.get(nombre);
  if (!cupo) {
    cupo = new Map();
    ventanas.set(nombre, cupo);
  }
  const previos = cupo.get(ip) ?? [];
  const caducados = vencidos(previos, ahora, ventanaMs);
  const recientes = caducados ? previos.slice(caducados) : previos;
  if (recientes.length >= maximo) {
    guardar(cupo, ip, recientes);
    return { ok: false, retryAfter: Math.max(1, Math.ceil((ventanaMs - (ahora - (recientes[0] ?? ahora))) / 1000)) };
  }
  recientes.push(ahora);
  guardar(cupo, ip, recientes);
  const mapa = cupo;
  return {
    ok: true,
    retryAfter: 0,
    deshacer: () => {
      const tiempos = mapa.get(ip);
      const donde = tiempos ? tiempos.lastIndexOf(ahora) : -1;
      if (tiempos && donde >= 0) tiempos.splice(donde, 1);
    },
  };
}

const gastos = new Map<string, Map<string, Array<{ t: number; n: number }>>>();

/** Los gastos de `ip` que siguen dentro de la ventana, o `undefined` si no hay. */
function gastosVigentes(nombre: string, ip: string, ventanaMs: number, ahora: number) {
  const cupo = gastos.get(nombre);
  const lista = cupo?.get(ip);
  if (!cupo || !lista) return undefined;
  const vigentes = lista.filter((g) => ahora - g.t < ventanaMs);
  if (vigentes.length === lista.length) return lista;
  if (vigentes.length) cupo.set(ip, vigentes);
  else cupo.delete(ip);
  return vigentes;
}

/**
 * Lo que le queda a `ip` de un presupuesto de `maximo` unidades en `ventanaMs`.
 * Para los cupos que se miden en filas servidas y no en pedidos: cuántos
 * pedidos hace alguien importa menos que cuánto se lleva.
 */
export function remaining(nombre: string, ip: string, maximo: number, ventanaMs: number): number {
  const vigentes = gastosVigentes(nombre, ip, ventanaMs, Date.now()) ?? [];
  return Math.max(0, maximo - vigentes.reduce((suma, g) => suma + g.n, 0));
}

/**
 * Cuántos segundos faltan para que a `ip` le queden `necesita` unidades de un
 * presupuesto de `maximo` en `ventanaMs`: lo que tarda en vencer lo bastante de
 * lo ya gastado, contado desde el primer gasto de la ventana y no una cifra fija.
 * Si ni vaciando la ventana alcanzaría (pide más que el presupuesto entero),
 * devuelve la espera hasta el último gasto. Siempre al menos un segundo.
 */
export function waitFor(
  nombre: string,
  ip: string,
  maximo: number,
  ventanaMs: number,
  necesita: number,
): number {
  const ahora = Date.now();
  const vigentes = gastosVigentes(nombre, ip, ventanaMs, ahora) ?? [];
  let libre = maximo - vigentes.reduce((suma, g) => suma + g.n, 0);
  let espera = 0;
  for (const gasto of vigentes) {
    if (libre >= Math.max(1, necesita)) break;
    if (gasto.n <= 0) continue;
    libre += gasto.n;
    espera = ventanaMs - (ahora - gasto.t);
  }
  return Math.max(1, Math.ceil(espera / 1000));
}

/**
 * Reserva `cantidad` unidades del presupuesto `nombre` para `ip` y devuelve
 * cómo saldarla. Se reserva antes de esperar la base, en el mismo paso que se
 * consulta el saldo, para que pedidos simultáneos no vean todos el presupuesto
 * entero; al terminar, `saldar(usadas)` deja anotado solo lo servido: menos que
 * lo reservado devuelve la diferencia, y más (una ruta que reservó cero y sirve
 * al final) lo anota completo.
 */
export function reserve(
  nombre: string,
  ip: string,
  cantidad: number,
  ventanaMs: number,
): { saldar: (usadas: number) => void } {
  const ahora = Date.now();
  armarBarrido();
  ventanaDe.set(nombre, ventanaMs);
  let cupo = gastos.get(nombre);
  if (!cupo) {
    cupo = new Map();
    gastos.set(nombre, cupo);
  }
  const gasto = { t: ahora, n: Math.max(0, cantidad) };
  const vigentes = gastosVigentes(nombre, ip, ventanaMs, ahora) ?? [];
  vigentes.push(gasto);
  guardar(cupo, ip, vigentes);
  return {
    saldar: (usadas) => {
      gasto.n = Math.max(0, usadas);
    },
  };
}

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
