import 'server-only';
import { createHash } from 'node:crypto';
import { clientAddress, proxyHops } from './client-address';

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
 * La dirección del lector detrás del proxy de Coolify. La regla —y qué hacer
 * según cuántos proxies haya— está en `client-address.ts`.
 *
 * `PROXY_SALTOS` es cuántos proxies propios hay delante del tablero. Se declara
 * en `docker-compose.coolify.yml` (1 por omisión: un solo proxy; 0 si el puerto
 * se publica sin proxy: no se lee ninguna cabecera).
 */
export function clientIp(request: Request): string {
  return clientAddress(request.headers, proxyHops(process.env.PROXY_SALTOS));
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

/*
 * DISEÑO DE LOS CONTADORES ACOTADOS
 *
 * Problema. Cada contador (un nombre de cupo) recuerda las direcciones que
 * pidieron. Sin tope, quien presenta una dirección distinta en cada pedido hace
 * crecer la memoria del proceso sin límite; con un tope ingenuo (desalojar la
 * más antigua) el atacante borra su propio contador bloqueado. El diseño busca
 * que lo uno ni lo otro: memoria acotada Y que quien está bloqueado siga
 * bloqueado, sin dejar fuera a los clientes de otras redes.
 *
 * Regla 0 (identidad del cupo de RITMO en IPv6). Una dirección IPv6 no es una
 *   persona: quien controla un /64 (una conexión residencial recibe uno entero)
 *   dispone de 2^64 direcciones y podría pedir con cada una. Por eso, en TODO
 *   contador (pedidos y filas), la identidad de una dirección IPv6 es su /64: se
 *   anota UNA sola entrada por /64 (`a:b:c:d::`, ver `acotada`) y todas las
 *   direcciones de ese /64 comparten el mismo contador, con el límite de UNA
 *   dirección. Rotar direcciones dentro de un /64 no da cupo nuevo ni ocupa más
 *   memoria que una entrada (5.000 direcciones de un /64 con límite 10 admiten
 *   exactamente 10). Los demás /64 no se ven afectados. Costo declarado: una red
 *   legítima entera detrás de un /64 (una LAN con IPv6 propia, un campus) comparte
 *   un solo cupo. RESIDUAL ACEPTADO: la identidad es el /64, pero un hogar o una
 *   empresa recibe de su proveedor un /56 o un /48 (256 o 65.536 /64): quien rota
 *   los /64 de su /56 multiplica el cupo por 256 (con límite 10, 2.560 pedidos) y con
 *   un /48 por 65.536. No es una regresión (antes cada dirección contaba) y agrupar
 *   por /56 castigaría a las LAN legítimas de un mismo campus: queda como decisión
 *   del usuario si se quiere ese agrupamiento. Cada /64 sigue ocupando una sola
 *   entrada de memoria y el tope de claves por contador vale igual. (Lo mismo vale
 *   para `ledgerKey` de la API v1, `api-v1/contrato.ts`.) IPv4 sigue contando por dirección (una IPv4 de NAT ya comparte
 *   cupo entre quienes están detrás de ella) y IPv4 mapeada en IPv6 es IPv4.
 *
 * Reglas, en el orden en que se aplican a una dirección NUEVA (las ya conocidas
 * pasan directo, sin nada de esto):
 *   1. Cuota por prefijo de red. Las claves se agrupan por /24 (IPv4) o /64
 *      (IPv6) y cada prefijo puede tener a lo más `CUOTA_POR_PREFIJO` claves en
 *      el contador. Un prefijo que intenta llenar el mapa se queda sin cuota él
 *      solo: se liberan las vencidas de ese prefijo y, si sigue sin sitio, las
 *      claves nuevas de ese prefijo usan el contador del prefijo (`~p:<prefijo>`,
 *      con `ESCALA_PREFIJO` veces el límite de una dirección: 1). No se desaloja a
 *      nadie ni se toca otro prefijo: los clientes de otras redes entran con
 *      normalidad. Desde la regla 0 esta cuota ya no se activa con direcciones
 *      reales: un /64 aporta una sola clave y un /24 tiene a lo más 256
 *      direcciones; queda como cota de memoria por prefijo por si algún día una
 *      clave que no sea una dirección con forma de IPv4 la necesita.
 *   2. Tope global (`MAX_CLAVES_POR_CONTADOR`). Con el mapa lleno se barren las
 *      entradas vencidas (a lo más una vez por segundo por contador) y, si
 *      sigue lleno, se desaloja la más antigua que NO esté en su límite. La
 *      búsqueda salta a lo más `BUSQUEDA_DE_VICTIMA` entradas en su límite (o
 *      contadores de desborde) y las pasa al final del mapa: es un cursor
 *      rotativo, así que unas pocas claves llenas viejas no tapan a las miles
 *      desalojables que vienen detrás (una búsqueda cuesta siempre a lo más
 *      `BUSQUEDA_DE_VICTIMA` + 1 pasos). Las que están en su límite o por encima
 *      NUNCA se desalojan. Falla cerrado, para los clientes nuevos, de forma
 *      APROXIMADA: no «solo cuando no quedan desalojables». Con `k` llenas
 *      juntas al frente del mapa, cada búsqueda fallida salta
 *      `BUSQUEDA_DE_VICTIMA` y las pasa atrás, así que los primeros
 *      `ceil(k / BUSQUEDA_DE_VICTIMA)` clientes nuevos caen al desborde aunque
 *      haya miles desalojables detrás (la anchura de la búsqueda, no el recuento
 *      de desalojables, decide). Medido con reloj falso y límite 3: 5.000 llenas
 *      al frente y 5.000 bajo detrás, 400 clientes nuevos: 385 admitidos y 15
 *      rechazados; 9.000 llenas al frente y 1.000 bajo detrás: 354 admitidos y
 *      46 rechazados; 300 llenas al frente y 9.700 bajo detrás: los 400 entran
 *      (la vuelta es corta y el desborde cubre a los pocos que caen en él). Es el costo aceptado de
 *      acotar cada búsqueda (sin recorrer el mapa entero en cada pedido).
 *   3. Si no hay a quién desalojar, la clave va a uno de `CUBOS_DE_DESBORDE`
 *      contadores de desborde. Es el último recurso y falla CERRADO: en los
 *      contadores de PEDIDOS y en todo contador de filas que no esté en la lista
 *      siguiente (el ingreso, el contacto, la API, prensa, BCB, directorio…) el
 *      total de los cubos (`CUBOS_DE_DESBORDE` × `ESCALA_DESBORDE`) es como máximo
 *      8 veces el límite de UNA dirección. Solo los contadores de FILAS nombrados
 *      en `CONTADORES_CON_DESBORDE_AMPLIADO` —`lugares-filas` (mapa y descarga de
 *      lugares), `export:filas-h`/`-d` y `aduana:filas-h`/`-d`: lecturas públicas
 *      sin dato sensible donde se protege el volumen servido y no un acceso, y que
 *      un cliente legítimo en el desborde no debe quedarse sin ver nada— tienen
 *      `ESCALA_DESBORDE_FILAS` veces más por cubo: 32 veces el presupuesto de una
 *      dirección en total. Un contador nuevo NO entra en la lista por omisión.
 *      Quien rota claves para caer en el desborde sigue sin obtener un cupo
 *      apreciable: es un múltiplo pequeño y fijo del presupuesto de una dirección,
 *      sea cual sea cuántas claves presente. El cubo se elige con un
 *      hash salado con un secreto aleatorio por proceso (`SAL_DE_CUBOS`, que se
 *      genera al arrancar): quien presenta claves no puede elegir en qué cubo
 *      caer ni apilar a otro en el suyo. Las identidades que no son
 *      direcciones (correo, cuenta, hash de llave) caen en cubos propios (`~n:`)
 *      con el límite individual sin multiplicador: no se les amplía el
 *      presupuesto de un freno de acceso.
 *
 * Memoria. A lo más `MAX_CLAVES_POR_CONTADOR` claves por contador más los
 * contadores de prefijo y de desborde (<= 2 × 8 + MAX/CUOTA), cada una con a lo más
 * tantos tiempos como su límite (un pedido rechazado no anota nada). Las claves
 * se recortan a `MAX_LARGO_CLAVE` caracteres y las que empiezan por `~` se
 * reescriben, para que nadie escriba el nombre de un contador de desborde.
 *
 * Desviación consciente respecto de «desalojar llenas del prefijo que pasa su
 * cuota»: ninguna clave se desaloja por pasar la cuota de su prefijo, ni
 * siquiera las que están en su límite. Rotar direcciones dentro de un /64 le
 * regalaría el cupo que acaba de agotar; el contador del prefijo lo impide sin
 * tocar a nadie más. Costo: los clientes IPv6 de un mismo /64 comparten un solo
 * contador (regla 0), con el límite de una sola dirección.
 *
 * Límites conocidos. (0) `CUOTA_POR_PREFIJO` (256) iguala las direcciones de un /24
 * en IPv4: nunca se activa para IPv4 (el /24 queda acotado por sí mismo) ni para
 * IPv6 (la regla 0 deja una sola clave por /64). (a) Un atacante con muchos prefijos distintos puede llenar
 * el mapa de claves activas: los clientes nuevos entonces caen en los cubos de
 * desborde (cupo compartido, de a lo más 8 veces el individual, o 32 en los
 * contadores de la lista de la regla 3; NO «mucho mayor»: ver la regla 3) y los ya conocidos no se ven
 * afectados. Eso exige llenar el mapa con claves que además estén en su límite:
 * si solo están vivas, se desalojan. La mitigación real de eso es el proxy o el WAF, no este
 * archivo. (b) La memoria vive en el proceso: un despliegue la pone a cero.
 * (c) Con `X-Forwarded-For` falsificable (hasta que `clientIp` lo valide) el
 * atacante elige sus prefijos; este diseño acota el daño, no lo evita.
 */
export const MAX_CLAVES_POR_CONTADOR = 10_000;
export const MAX_LARGO_CLAVE = 64;
/** Igual a las direcciones de un /24; con la regla 0 (un /64 = una clave) nunca se activa con direcciones reales. */
export const CUOTA_POR_PREFIJO = 256;
export const CUBOS_DE_DESBORDE = 8;
export const ESCALA_DESBORDE = 1;
/** Escala del desborde en los contadores de FILAS (lecturas sin dato sensible): 4 × 8 cubos = 32 presupuestos. */
export const ESCALA_DESBORDE_FILAS = 4;
/**
 * Los únicos contadores de filas con desborde ampliado (ver la regla 3 del diseño).
 * Se nombran a propósito: el resto, aunque sea de filas, usa `ESCALA_DESBORDE`.
 */
export const CONTADORES_CON_DESBORDE_AMPLIADO: ReadonlySet<string> = new Set([
  'lugares-filas',
  'export:filas-h',
  'export:filas-d',
  'aduana:filas-h',
  'aduana:filas-d',
]);

/** La escala del desborde de un contador de filas: ampliada solo si está en la lista. */
function escalaDeDesbordeDe(nombre: string): number {
  return CONTADORES_CON_DESBORDE_AMPLIADO.has(nombre) ? ESCALA_DESBORDE_FILAS : ESCALA_DESBORDE;
}
export const ESCALA_PREFIJO = 1;

/** Secreto aleatorio de este proceso para elegir cubo de desborde; no sobrevive a un reinicio. */
const SAL_DE_CUBOS = globalThis.crypto.getRandomValues(new Uint32Array(1))[0] as number;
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

/**
 * El prefijo de red de una clave que es una dirección: /24 en IPv4, /64 en IPv6
 * (también la IPv4 mapeada). `null` para lo que no es una dirección y para los
 * contadores de desborde, que no cuentan para ninguna cuota.
 */
export function prefijoDe(clave: string): string | null {
  if (clave.charCodeAt(0) === 126) return null;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.\d{1,3}$/u.exec(clave);
  if (v4) return `4:${v4[1]}.${v4[2]}.${v4[3]}`;
  if (!clave.includes(':')) return null;
  let texto = clave.toLowerCase();
  /*
   * Una cola IPv4 punteada (`::ffff:1.2.3.4`, `2001:db8:1:2::1.2.3.4`) son los
   * dos últimos grupos de 16 bits: se convierte antes de calcular nada, para que
   * ni la forma punteada ni la hexadecimal escapen a la regla del /64.
   */
  const cola = /^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(texto);
  if (cola) {
    const octetos = [cola[2], cola[3], cola[4], cola[5]].map(Number);
    if (octetos.some((octeto) => octeto > 255)) return null;
    const [a = 0, b = 0, c = 0, d = 0] = octetos;
    texto = `${cola[1]}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const mitades = texto.split('::');
  if (mitades.length > 2) return null;
  const grupos = (parte: string | undefined): string[] => (parte ? parte.split(':') : []);
  const izquierda = grupos(mitades[0]);
  const derecha = grupos(mitades[1]);
  const total = izquierda.length + derecha.length;
  if (mitades.length === 1 ? total !== 8 : total > 7) return null;
  const completa = [...izquierda, ...Array<string>(8 - total).fill('0'), ...derecha];
  if (!completa.every((grupo) => /^[0-9a-f]{1,4}$/u.test(grupo))) return null;
  const valores = completa.map((grupo) => Number.parseInt(grupo, 16));
  // IPv4 mapeada (`::ffff:a.b.c.d`, escrita punteada o en hexadecimal: `::ffff:6401:1`): es la IPv4.
  if (valores.slice(0, 5).every((valor) => valor === 0) && valores[5] === 0xffff) {
    const alto = valores[6] ?? 0;
    const bajo = valores[7] ?? 0;
    return `4:${alto >> 8}.${alto & 255}.${bajo >> 8}`;
  }
  return `6:${valores
    .slice(0, 4)
    .map((valor) => valor.toString(16))
    .join(':')}`;
}

/**
 * Un contador: el `Map` de claves más un índice de qué claves tiene cada prefijo
 * de red, para poder acotar a un prefijo sin recorrer el mapa. Todo `set` y
 * `delete` pasa por aquí, así que el índice no se desfasa.
 */
class Cupo<T> extends Map<string, T> {
  private readonly porPrefijo = new Map<string, Set<string>>();

  override set(clave: string, valor: T): this {
    const prefijo = prefijoDe(clave);
    if (prefijo) {
      let claves = this.porPrefijo.get(prefijo);
      if (!claves) {
        claves = new Set();
        this.porPrefijo.set(prefijo, claves);
      }
      claves.delete(clave);
      claves.add(clave);
    }
    return super.set(clave, valor);
  }

  override delete(clave: string): boolean {
    const prefijo = prefijoDe(clave);
    if (prefijo) {
      const claves = this.porPrefijo.get(prefijo);
      if (claves) {
        claves.delete(clave);
        if (claves.size === 0) this.porPrefijo.delete(prefijo);
      }
    }
    return super.delete(clave);
  }

  clavesDe(prefijo: string): ReadonlySet<string> | undefined {
    return this.porPrefijo.get(prefijo);
  }
}

/**
 * La clave como se guarda: nunca más larga que `MAX_LARGO_CLAVE` ni con la forma de
 * un contador interno, y una dirección IPv6 reducida a su /64 (`a:b:c:d::`): la
 * identidad del cupo de ritmo en IPv6 es el prefijo, no la dirección (regla 0 del
 * diseño). IPv4, IPv4 mapeada y lo que no es una dirección no cambian.
 */
function acotada(clave: string): string {
  const corta = clave.length > MAX_LARGO_CLAVE ? clave.slice(0, MAX_LARGO_CLAVE) : clave;
  if (corta.charCodeAt(0) === 126) return `_${corta.slice(1)}`;
  const prefijo = prefijoDe(corta);
  return prefijo?.startsWith('6:') ? `${prefijo.slice(2)}::` : corta;
}

/**
 * La clave de un contador atado a VARIAS partes (el ingreso: correo y dirección).
 * Una clave compuesta con el texto a la vista se recortaría a `MAX_LARGO_CLAVE`:
 * con un correo de 60 caracteres dos direcciones compartirían contador y con uno
 * de 64 o más desaparecería la dirección. Se resume en un SHA-256 (64 caracteres
 * hexadecimales, que caben exactos): distinto para cada combinación, sin el correo
 * en claro en la memoria y sin recorte. No es una dirección, así que en un mapa
 * lleno cae en los cubos `~n:` con el límite individual.
 */
export function claveCompuesta(...partes: readonly string[]): string {
  return createHash('sha256').update(partes.join('\u0000'), 'utf8').digest('hex');
}

/** Un hash pequeño y estable (FNV-1a) para repartir las claves entre los cubos de desborde. */
function hashDe(texto: string): number {
  let h = (0x811c9dc5 ^ SAL_DE_CUBOS) >>> 0;
  for (let i = 0; i < texto.length; i += 1) {
    h ^= texto.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * Con qué clave se anota `clave` en `cupo` y con qué escala de su límite: ella
 * misma (escala 1), o un contador de prefijo o de desborde (escala mayor). Ver
 * el comentario de diseño de arriba.
 */
function resolver<T>(
  cupo: Cupo<T>,
  id: string,
  clave: string,
  ahora: number,
  estadoDe: (valor: T) => Estado,
  escalaDeDesborde: number = ESCALA_DESBORDE,
): { clave: string; escala: number } {
  if (cupo.has(clave)) return { clave, escala: 1 };
  const prefijo = prefijoDe(clave);
  if (prefijo) {
    const delPrefijo = cupo.clavesDe(prefijo);
    if (delPrefijo && delPrefijo.size >= CUOTA_POR_PREFIJO) {
      // Primero se liberan las vencidas de este prefijo (a lo más `CUOTA_POR_PREFIJO` pasos).
      for (const otra of [...delPrefijo]) {
        if (estadoDe(cupo.get(otra) as T) === 'vencida') cupo.delete(otra);
      }
      // Sin cupo de claves, no se desaloja a nadie (ni siquiera a las inofensivas: quien
      // rota direcciones dentro de su /64 se quedaría con un cupo nuevo en cada pedido):
      // las claves nuevas de ESTE prefijo comparten el contador del prefijo.
      if ((cupo.clavesDe(prefijo)?.size ?? 0) >= CUOTA_POR_PREFIJO) {
        return { clave: `~p:${prefijo}`, escala: ESCALA_PREFIJO };
      }
    }
  }
  if (cupo.size < MAX_CLAVES_POR_CONTADOR) return { clave, escala: 1 };
  if (ahora - (ultimoBarrido.get(id) ?? 0) >= BARRIDO_MINIMO_MS) {
    ultimoBarrido.set(id, ahora);
    for (const [otra, valor] of cupo) if (estadoDe(valor) === 'vencida') cupo.delete(otra);
    if (cupo.size < MAX_CLAVES_POR_CONTADOR) return { clave, escala: 1 };
  }
  // Cursor rotativo: las entradas en su límite (y los contadores de desborde) que se
  // saltan van al final del mapa, para que la próxima búsqueda empiece detrás de ellas.
  const saltadas: Array<[string, T]> = [];
  let victima: string | undefined;
  for (const [otra, valor] of cupo) {
    if (otra.charCodeAt(0) === 126 || estadoDe(valor) === 'lleno') {
      if (saltadas.length >= BUSQUEDA_DE_VICTIMA) break;
      saltadas.push([otra, valor]);
      continue;
    }
    victima = otra;
    break;
  }
  for (const [otra, valor] of saltadas) colocar(cupo, otra, valor);
  if (victima !== undefined) {
    cupo.delete(victima);
    return { clave, escala: 1 };
  }
  const cubo = hashDe(clave) % CUBOS_DE_DESBORDE;
  // Una identidad que no es una dirección no recibe presupuesto ampliado en el desborde.
  return prefijo
    ? { clave: `~d:${cubo}`, escala: escalaDeDesborde }
    : { clave: `~n:${cubo}`, escala: 1 };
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

/** El `Cupo` de un contador de pedidos, creándolo si no existe. */
function cupoDePedidos(nombre: string): Cupo<number[]> {
  let cupo = ventanas.get(nombre) as Cupo<number[]> | undefined;
  if (!cupo) {
    cupo = new Cupo();
    ventanas.set(nombre, cupo);
  }
  return cupo;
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
  const cupo = cupoDePedidos(nombre);
  const { clave, escala } = resolver(
    cupo,
    `p:${nombre}`,
    acotada(ip),
    ahora,
    estadoDePedidos(ahora, ventanaMs, maximo),
  );
  const tope = maximo * escala;
  const previos = cupo.get(clave) ?? [];
  const caducados = vencidos(previos, ahora, ventanaMs);
  const recientes = caducados ? previos.slice(caducados) : previos;
  if (recientes.length >= tope) {
    colocar(cupo, clave, recientes);
    return { ok: false, retryAfter: Math.max(1, Math.ceil((ventanaMs - (ahora - (recientes[0] ?? ahora))) / 1000)) };
  }
  recientes.push(ahora);
  colocar(cupo, clave, recientes);
  return {
    ok: true,
    retryAfter: 0,
    deshacer: () => {
      const tiempos = cupo.get(clave);
      const donde = tiempos ? tiempos.lastIndexOf(ahora) : -1;
      if (tiempos && donde >= 0) tiempos.splice(donde, 1);
    },
  };
}

const gastos = new Map<string, Cupo<Array<{ t: number; n: number }>>>();

/**
 * Los gastos de `ip` que siguen dentro de la ventana y la escala de su límite
 * (1 salvo en un contador de prefijo o de desborde), o `undefined` si no hay.
 * No crea entradas: solo mira (y, con un tope lleno, puede desalojar una entrada
 * inofensiva para dejar sitio; ver `resolver`).
 */
function gastosVigentes(nombre: string, ip: string, ventanaMs: number, ahora: number) {
  const cupo = gastos.get(nombre);
  if (!cupo) return undefined;
  const maximo = maximoDe.get(nombre) ?? Number.POSITIVE_INFINITY;
  const { clave, escala } = resolver(
    cupo,
    `g:${nombre}`,
    acotada(ip),
    ahora,
    estadoDeGastos(ahora, ventanaMs, maximo),
    escalaDeDesbordeDe(nombre),
  );
  const lista = cupo.get(clave);
  if (!lista) return { vigentes: undefined, escala };
  const vigentes = lista.filter((g) => ahora - g.t < ventanaMs);
  if (vigentes.length === lista.length) return { vigentes: lista, escala };
  if (vigentes.length) cupo.set(clave, vigentes);
  else cupo.delete(clave);
  return { vigentes, escala };
}

/**
 * Lo que le queda a `ip` de un presupuesto de `maximo` unidades en `ventanaMs`.
 * Para los cupos que se miden en filas servidas y no en pedidos: cuántos
 * pedidos hace alguien importa menos que cuánto se lleva.
 */
export function remaining(nombre: string, ip: string, maximo: number, ventanaMs: number): number {
  maximoDe.set(nombre, maximo);
  ventanaDe.set(nombre, ventanaMs);
  const visto = gastosVigentes(nombre, ip, ventanaMs, Date.now());
  const gastado = (visto?.vigentes ?? []).reduce((suma, g) => suma + g.n, 0);
  return Math.max(0, maximo * (visto?.escala ?? 1) - gastado);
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
  const visto = gastosVigentes(nombre, ip, ventanaMs, ahora);
  const vigentes = visto?.vigentes ?? [];
  let libre = maximo * (visto?.escala ?? 1) - vigentes.reduce((suma, g) => suma + g.n, 0);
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
    cupo = new Cupo();
    gastos.set(nombre, cupo);
  }
  const maximo = maximoDe.get(nombre) ?? Number.POSITIVE_INFINITY;
  const { clave } = resolver(
    cupo,
    `g:${nombre}`,
    acotada(ip),
    ahora,
    estadoDeGastos(ahora, ventanaMs, maximo),
    escalaDeDesbordeDe(nombre),
  );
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
