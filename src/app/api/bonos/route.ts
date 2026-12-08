import { readBbvYields } from '@/lib/bbv-yields-reader';
import { isUnaffordableRead } from '@/lib/series';
import { jsonResponse } from '@/lib/respond';

/**
 * Las tasas de rendimiento de la bolsa, pedidas al abrir su página.
 *
 * Son unas sesenta filas por rueda: viajan todas y los filtros se resuelven en el
 * navegador, así que cambiar de moneda o de emisor no vuelve a leer la base.
 */

export const dynamic = 'force-dynamic';

export async function GET(request: Request): Promise<Response> {
  try {
    return jsonResponse(
      request,
      { yields: await readBbvYields() },
      { headers: { 'Cache-Control': 'private, max-age=600' } },
    );
  } catch (error) {
    // El mensaje puede llevar el servidor, el usuario y el puerto.
    console.error('[observatorio] tasas de la bolsa ilegibles', error);
    return Response.json(
      { error: 'No se pudieron leer las tasas de la bolsa' },
      { status: isUnaffordableRead(error) ? 503 : 500 },
    );
  }
}
