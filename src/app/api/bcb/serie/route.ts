import { readBcbSeries } from '@/lib/bcb';
import { puerta } from '@/lib/rodeo';
import { RODEO } from '@/lib/rodeo-constantes';
import { isUnaffordableRead } from '@/lib/series';
import { jsonResponse } from '@/lib/respond';

/**
 * Los puntos de las series elegidas (hasta ocho), con de dónde salió cada una.
 *
 * `codigos` va separado por comas. Solo estas series se desempaquetan: abrir un
 * gráfico no toca las otras doce mil.
 */

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  const codes = (new URL(request.url).searchParams.get('codigos') ?? '')
    .split(',')
    .map((code) => code.trim())
    .filter((code) => /^BCB_[A-Z0-9_]{1,115}$/u.test(code));
  /*
   * Aquí está el dato: los puntos de hasta ocho series por pedido. Se cuentan las
   * series que se piden, no los pedidos: abrir un gráfico pide pocas; vaciar las
   * doce mil del catálogo, no. Con un plan vigente no hay tope.
   */
  const asked = Math.min(8, new Set(codes).size);
  const gate = await puerta(request, RODEO.bcbSerie, { filasEsperadas: asked });
  if (!gate.ok) return gate.response;
  let served = 0;
  try {
    const series = await readBcbSeries(codes);
    served = series.length;
    return jsonResponse(
      request,
      { series },
      { headers: { 'Cache-Control': 'private, max-age=600' } },
    );
  } catch (error) {
    console.error('[observatorio] serie del BCB ilegible', error);
    return Response.json(
      { error: 'No se pudo leer la serie' },
      { status: isUnaffordableRead(error) ? 503 : 500 },
    );
  } finally {
    gate.saldar(served);
  }
}
