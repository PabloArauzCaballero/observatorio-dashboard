/**
 * La dirección de quien pide, detrás de los proxies propios.
 *
 * Puro —sin `server-only`— para probarlo con `node --test`. Lo usa
 * `ip-limit.ts` (el tope por dirección del mapa, el chat y la cuenta de llaves
 * rechazadas de `/api/v1`).
 *
 * `X-Forwarded-For` lo escribe cada proxy agregando AL FINAL la dirección de
 * quien le habló, así que la primera entrada la escribe quien pide y no vale
 * nada: bastaría cambiarla en cada pedido para saltarse todos los topes. La
 * confiable es la que agregó el proxy propio más cercano al tablero, contando
 * desde el final: `PROXY_SALTOS` dice cuántos proxies propios hay delante.
 *
 *   - 0: ninguno. Quien llega es quien pide y TODAS las cabeceras
 *     (`X-Forwarded-For`, `X-Real-IP`) las escribió él: no se lee ninguna y
 *     todos cuentan como `sin-ip`. Es seguro (no se puede falsificar) pero los
 *     topes por dirección pasan a ser un solo contador de todo el mundo. El
 *     servidor de Next no entrega la dirección del socket a un route handler,
 *     así que no hay otra dirección que usar.
 *   - 1 (por omisión): un solo proxy delante. Es el caso de Coolify (Traefik) y
 *     del Caddy de Contabo cuando atienden directo. Se toma la última entrada.
 *   - 2: un CDN y, detrás, el proxy de Coolify. Se toma la penúltima. Con el
 *     valor en 1 todos los visitantes compartirían la dirección del CDN y
 *     los topes por dirección serían globales.
 *
 * POR QUÉ EL VALOR POR OMISIÓN ES 1 Y NO 0. Todo despliegue documentado entra
 * por un proxy propio: pablo-h310 por Traefik de Coolify y el Funnel de
 * Tailscale, Contabo (test.datosbolivia.com) por Traefik de Coolify. Con 0 por
 * omisión, cada visitante de esos despliegues compartiría un solo cupo del
 * asistente, del mapa y de la cuenta de llaves rechazadas de `/api/v1`: un
 * usuario agotaría el de todos. Con 1 la dirección es la que escribió el proxy.
 * El riesgo que queda es un puerto del contenedor publicado SIN proxy (el
 * `3050:3000` de Contabo por IP cruda): por ahí llega cualquiera con la cadena
 * escrita a su gusto y la última entrada es suya. Quien publique un puerto así
 * debe poner `PROXY_SALTOS=0` o cerrar el puerto; ver `docker-compose.coolify.yml`.
 *
 * Lo que se acepta como dirección es solo una IP bien formada (`net.isIP`) de
 * a lo sumo 45 caracteres. Lo demás —texto libre, una cadena de kilobytes, una
 * IPv6 con zona— cae en `sin-ip`: las claves de los mapas de `ip-limit.ts` no
 * pueden crecer con lo que escriba quien pide. Con menos entradas que saltos
 * declarados tampoco se confía en nada: no hay vuelta a `X-Real-IP`, que
 * Traefik y Caddy dejan pasar tal como la escribió el cliente.
 */

import { isIP } from 'node:net';

/** Lo que se usa cuando no hay una dirección en la que confiar. */
export const NO_ADDRESS = 'sin-ip';

/** Los saltos por omisión: un proxy propio (Traefik de Coolify). */
export const DEFAULT_PROXY_HOPS = 1;

/** Una IPv6 completa mide a lo sumo 45 caracteres (con la forma IPv4 al final). */
const MAX_ADDRESS_LENGTH = 45;

/** Del encabezado solo se lee la cola: lo que agregaron los proxies propios va al final. */
const MAX_HEADER_TAIL = 2_048;

/** Cuántos proxies propios hay delante, de `PROXY_SALTOS` (entero de 0 a 8; 1 si falta o no es un número). */
export function proxyHops(raw: string | undefined): number {
  const text = raw?.trim();
  if (!text || !/^\d{1,2}$/u.test(text)) return DEFAULT_PROXY_HOPS;
  return Math.min(Number.parseInt(text, 10), 8);
}

export interface HeaderReader {
  get(name: string): string | null;
}

/** La entrada si es una IP bien formada y corta; `undefined` si no. */
function validAddress(candidate: string | undefined): string | undefined {
  if (!candidate || candidate.length > MAX_ADDRESS_LENGTH) return undefined;
  if (candidate.includes('%') || isIP(candidate) === 0) return undefined;
  return candidate.toLowerCase();
}

/**
 * La dirección del lector: la que agregó el último proxy propio, o `sin-ip`.
 *
 * Con `hops` en 0 no se lee ninguna cabecera.
 */
export function clientAddress(headers: HeaderReader, hops: number): string {
  if (hops < 1) return NO_ADDRESS;
  const raw = (headers.get('x-forwarded-for') ?? '').slice(-MAX_HEADER_TAIL);
  const chain = raw
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const entry = chain.length >= hops ? chain[chain.length - hops] : undefined;
  return validAddress(entry) ?? NO_ADDRESS;
}
