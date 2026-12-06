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
 *   - 1 (por omisión): un solo proxy delante. Es el caso de Coolify (Traefik) y
 *     del Caddy de Contabo cuando atienden directo. Se toma la última entrada.
 *   - 2: un CDN y, detrás, el proxy de Coolify. Se toma la penúltima. Con el
 *     valor en 1 todos los visitantes compartirían la dirección del CDN y
 *     los topes por dirección serían globales.
 *
 * El valor por omisión es seguro en los dos sentidos de equivocarse. Si hay más
 * proxies de los declarados, los topes se vuelven más estrictos (varios
 * visitantes cuentan como uno). Si hay menos —la cadena es más corta que
 * `PROXY_SALTOS`—, no se confía en ninguna entrada: se cae a `X-Real-IP` y,
 * sin él, a `sin-ip`, que es una sola dirección compartida. Lo que nunca
 * ocurre es tomar una entrada que escribió quien pide.
 */

/** Cuántos proxies propios hay delante, de `PROXY_SALTOS` (entero ≥ 1; 1 si falta o no es un número). */
export function proxyHops(raw: string | undefined): number {
  return Math.max(1, Number.parseInt(raw ?? '1', 10) || 1);
}

export interface HeaderReader {
  get(name: string): string | null;
}

/** La dirección del lector: la que agregó el último proxy propio, o `sin-ip`. */
export function clientAddress(headers: HeaderReader, hops: number): string {
  const chain = (headers.get('x-forwarded-for') ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const forwarded = chain.length >= hops ? chain[chain.length - hops] : undefined;
  return forwarded || headers.get('x-real-ip')?.trim() || 'sin-ip';
}
