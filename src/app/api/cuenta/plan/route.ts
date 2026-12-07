import { descargaDelPedido } from '@/lib/descargas-plan-servidor';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * El plan vigente de quien mira el tablero, para que el menú «Descargar» diga
 * la verdad sobre cuántas filas se lleva.
 *
 * Liviano a propósito: sin cookie de `/cuenta` responde «gratis» sin tocar el
 * núcleo, y con ella el plan sale de la memoria de cinco segundos (`ACCOUNT_FRESH_MS`) de
 * `freshAccount`. Solo devuelve el código del plan: ni correo, ni cuenta, ni
 * vigencia. El navegador lo pide una vez por página (ver `descargas-plan-cliente`)
 * y nunca se guarda en una caché compartida, porque cambia con la cookie.
 */
export async function GET(request: Request): Promise<Response> {
  const { politica } = await descargaDelPedido(request);
  return Response.json(
    { plan: politica.plan },
    { headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } },
  );
}
