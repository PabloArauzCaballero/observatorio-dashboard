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
 * Cuántas direcciones recuerda cada contador, como máximo, y qué pasa al llegar.
 *
 * Sin tope, quien presenta una dirección distinta en cada pedido hace crecer la
 * memoria del proceso sin límite. Con tope, una dirección NUEVA que llega con el
 * mapa lleno se atiende así, en este orden y sin recorrer el mapa entero por
 * pedido:
 *   1. se barren las entradas vencidas (a lo más una vez por segundo por contador);
 *   2. si sigue lleno, se desaloja la entrada más antigua que NO esté en su
 *      límite (mira hasta `BUSQUEDA_DE_VICTIMA` del principio): una dirección
 *      con pocos pedidos que dejó de pedir se olvida; una que está en su límite
 *      (o por encima) NUNCA se desaloja, porque soltarla le regalaría el cupo a
 *      quien rota direcciones para borrar su propio contador;
 *   3. si no hay a quién desalojar (el mapa está lleno de direcciones en su
 *      límite) FALLA CERRADO: la dirección nueva comparte un único contador de
 *      desborde, con el mismo límite que cualquiera. Así, mientras dure un
 *      ataque con diez mil direcciones activas, los visitantes nuevos de ese
 *      contador comparten un cupo, en vez de que cada uno obtenga uno entero.
 *
 * El peor caso de memoria es `MAX_CLAVES_POR_CONTADOR` direcciones por contador,
 * cada una con a lo más tantos tiempos como su límite (un pedido rechazado no
 * anota nada); las claves de más de `MAX_LARGO_CLAVE` caracteres no son
 * direcciones y se recortan, así que ninguna clave pesa más que eso.
 */
export const MAX_CLAVES_POR_CONTADOR = 10_000;
export const MAX_LARGO_CLAVE = 64;
export const CLAVE_DE_DESBORDE = '~desborde';
const BUSQUEDA_DE_VICTIMA = 128;
const BARRIDO_MINIMO_MS = 1_000;

/** Cada cuánto se barren, fuera de la ruta de los pedidos, las direcciones vencidas. */
export const BARRIDO_MS = 5 * 60 * 1000;

/** La ventana y el máximo de cada contador, para que el barrido sepa qué está vencido o lleno. */
const ventanaDe = new Map<string, number>();
const maximoDe = new Map<string, number>();
const ultimoBarrido = new Map<string, number>();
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

type Estado = 'vencida' | 'bajo' | 'lleno';

/** La clave como se guarda: nunca más larga que `MAX_LARGO_CLAVE`. */
const acotada = (clave: string): string =>
  clave.length > MAX_LARGO_CLAVE ? clave.slice(0, MAX_LARGO_CLAVE) : clave;

/**
 * Con qué clave se anota `clave` en `cupo`: ella misma, o el contador de desborde
 * si el mapa está lleno y no hay a quién desalojar. Ver el comentario de arriba.
 */
function resolver<T>(
  cupo: Map<string, T>,
  id: string,
  clave: string,
  ahora: number,
  estadoDe: (valor: T) => Estado,
): string {
  if (clave === CLAVE_DE_DESBORDE || cupo.has(clave) || cupo.size < MAX_CLAVES_POR_CONTADOR) return clave;
  if (ahora - (ultimoBarrido.get(id) ?? 0) >= BARRIDO_MINIMO_MS) {
    ultimoBarrido.set(id, ahora);
    for (const [otra, valor] of cupo) if (estadoDe(valor) === 'vencida') cupo.delete(otra);
    if (cupo.size < MAX_CLAVES_POR_CONTADOR) return clave;
  }
  let vistas = 0;
  for (const [otra, valor] of cupo) {
    if (vistas++ >= BUSQUEDA_DE_VICTIMA) break;
    if (otra === CLAVE_DE_DESBORDE) continue;
    if (estadoDe(valor) !== 'lleno') {
      cupo.delete(otra);
      return clave;
    }
  }
  return CLAVE_DE_DESBORDE;
}

/** Deja `clave` como la más reciente de `cupo` (el `Map` conserva el orden de inserción). */
function colocar<T>(cupo: Map<string, T>, clave: string, valor: T): void {
  cupo.delete(clave);
  cupo.set(clave, valor);
}

/** Cuántos tiempos del principio de `tiempos` (ordenados) ya están fuera de la ventana. */
function vencidos(tiempos: readonly number[], ahora: number, ventanaMs: number): number {
  let i = 0;
  while (i < tiempos.length && ahora - (tiempos[i] as number) >= ventanaMs) i += 1;
  return i;
}

const estadoDePedidos =
  (ahora: number, ventanaMs: number, maximo: number) =>
  (tiempos: readonly number[]): Estado => {
    const caducados = vencidos(tiempos, ahora, ventanaMs);
    if (caducados === tiempos.length) return 'vencida';
    return tiempos.length - caducados >= maximo ? 'lleno' : 'bajo';
  };

const estadoDeGastos =
  (ahora: number, ventanaMs: number, maximo: number) =>
  (lista: ReadonlyArray<{ t: number; n: number }>): Estado => {
    let suma = 0;
    for (const gasto of lista) if (ahora - gasto.t < ventanaMs) suma += gasto.n;
    if (suma === 0 && lista.every((gasto) => ahora - gasto.t >= ventanaMs)) return 'vencida';
    return suma >= maximo ? 'lleno' : 'bajo';
  };

/**
 * Descarta de todos los contadores las direcciones sin actividad dentro de su
 * ventana. La llama un temporizador cada `BARRIDO_MS`; recorre los mapas, por
 * eso no va en la ruta de cada pedido. Devuelve cuántas claves quitó.
 */
export function limpiarVencidas(ahora: number = Date.now()): number {
  let quitadas = 0;
  for (const [nombre, cupo] of ventanas) {
    const ms = ventanaDe.get(nombre) ?? DAY_MS;
    const estado = estadoDePedidos(ahora, ms, Number.POSITIVE_INFINITY);
    for (const [clave, tiempos] of cupo) {
      if (estado(tiempos) === 'vencida') {
        cupo.delete(clave);
        quitadas += 1;
      }
    }
  }
  for (const [nombre, cupo] of gastos) {
    const ms = ventanaDe.get(nombre) ?? DAY_MS;
    const estado = estadoDeGastos(ahora, ms, Number.POSITIVE_INFINITY);
    for (const [clave, lista] of cupo) {
      if (estado(lista) === 'vencida') {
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
  maximoDe.set(nombre, maximo);
  let cupo = ventanas.get(nombre);
  if (!cupo) {
    cupo = new Map();
    ventanas.set(nombre, cupo);
  }
  const clave = resolver(cupo, `p:${nombre}`, acotada(ip), ahora, estadoDePedidos(ahora, ventanaMs, maximo));
  const previos = cupo.get(clave) ?? [];
  const caducados = vencidos(previos, ahora, ventanaMs);
  const recientes = caducados ? previos.slice(caducados) : previos;
  if (recientes.length >= maximo) {
    colocar(cupo, clave, recientes);
    return { ok: false, retryAfter: Math.max(1, Math.ceil((ventanaMs - (ahora - (recientes[0] ?? ahora))) / 1000)) };
  }
  recientes.push(ahora);
  colocar(cupo, clave, recientes);
  const mapa = cupo;
  return {
    ok: true,
    retryAfter: 0,
    deshacer: () => {
      const tiempos = mapa.get(clave);
      const donde = tiempos ? tiempos.lastIndexOf(ahora) : -1;
      if (tiempos && donde >= 0) tiempos.splice(donde, 1);
    },
  };
}

const gastos = new Map<string, Map<string, Array<{ t: number; n: number }>>>();

/**
 * Los gastos de `ip` que siguen dentro de la ventana, con la clave con que se
 * guardan, o `undefined` si no hay. No crea entradas: solo mira (y, con el mapa
 * lleno, puede desalojar una entrada inofensiva para dejar sitio; ver `resolver`).
 */
function gastosVigentes(nombre: string, ip: string, ventanaMs: number, ahora: number) {
  const cupo = gastos.get(nombre);
  if (!cupo) return undefined;
  const maximo = maximoDe.get(nombre) ?? Number.POSITIVE_INFINITY;
  const clave = resolver(cupo, `g:${nombre}`, acotada(ip), ahora, estadoDeGastos(ahora, ventanaMs, maximo));
  const lista = cupo.get(clave);
  if (!lista) return undefined;
  const vigentes = lista.filter((g) => ahora - g.t < ventanaMs);
  if (vigentes.length === lista.length) return lista;
  if (vigentes.length) cupo.set(clave, vigentes);
  else cupo.delete(clave);
  return vigentes;
}

/**
 * Lo que le queda a `ip` de un presupuesto de `maximo` unidades en `ventanaMs`.
 * Para los cupos que se miden en filas servidas y no en pedidos: cuántos
 * pedidos hace alguien importa menos que cuánto se lleva.
 */
export function remaining(nombre: string, ip: string, maximo: number, ventanaMs: number): number {
  maximoDe.set(nombre, maximo);
  ventanaDe.set(nombre, ventanaMs);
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
  const maximo = maximoDe.get(nombre) ?? Number.POSITIVE_INFINITY;
  const clave = resolver(cupo, `g:${nombre}`, acotada(ip), ahora, estadoDeGastos(ahora, ventanaMs, maximo));
  const gasto = { t: ahora, n: Math.max(0, cantidad) };
  const vigentes = (cupo.get(clave) ?? []).filter((g) => ahora - g.t < ventanaMs);
  vigentes.push(gasto);
  colocar(cupo, clave, vigentes);
  return {
    saldar: (usadas) => {
      gasto.n = Math.max(0, usadas);
    },
  };
}

export const HOUR_MS = 60 * 60 * 1000;
export const DAY_MS = 24 * HOUR_MS;
