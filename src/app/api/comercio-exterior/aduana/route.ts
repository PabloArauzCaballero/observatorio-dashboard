import { jsonResponse } from '@/lib/respond';
import { puerta } from '@/lib/rodeo';
import { RODEO } from '@/lib/rodeo-constantes';
import { isUnaffordableRead } from '@/lib/series';
import { readTradeViews } from '@/lib/trade-records';
import type { ViewSpec } from '@/lib/trade-records';
import { DIMENSIONS, parseQuery } from '@/lib/trade-records-query';
import type { Dimension } from '@/lib/trade-records-query';

/**
 * La base aduanera del INE, vista por vista, para «Detalle aduanero».
 *
 * `?flow=X&from=2015&to=2025&country=245&views=serie:year,productos:chapter`
 * devuelve una suma por vista. Cada vista se cuenta con todos los filtros
 * menos el suyo (ver `trade-records.ts`), y una combinación que la base no
 * publica —importaciones por país y departamento a la vez— vuelve con el
 * motivo en `unavailable`, no vacía.
 */

export const dynamic = 'force-dynamic';

const MAX_VIEWS = 6;
/** Todos los países caben: el mapa los pide de una vez, y no hay más de ~260 códigos. */
const MAX_ROWS = 300;

function viewsOf(raw: string | null): ViewSpec[] {
  const specs: ViewSpec[] = [];
  for (const part of (raw ?? '').split(',')) {
    const [name = '', by = '', limit = ''] = part.split(':');
    if (!/^[a-z]{1,16}$/u.test(name) || !DIMENSIONS.includes(by as Dimension)) continue;
    const top = Number(limit);
    specs.push({
      name,
      by: by as Dimension,
      limit: Number.isInteger(top) && top > 0 && top <= MAX_ROWS ? top : 25,
    });
  }
  return specs.slice(0, MAX_VIEWS);
}

export async function GET(request: Request): Promise<Response> {
  const params = new URL(request.url).searchParams;
  const query = parseQuery(params);
  const specs = viewsOf(params.get('views'));
  if (!specs.length) return Response.json({ error: 'Falta views' }, { status: 400 });
  /*
   * Explorar es libre: cada cambio de filtro lanza varios pedidos. Se frena el
   * ritmo de quien llama sin parar y el volumen que se lleva: se reservan las
   * filas que podrían servirse (la suma de lo que pide cada vista) y al terminar
   * se salda lo servido (`rodeo-constantes.ts` calibra las cifras sobre lo que
   * carga el panel). Con un plan vigente no hay tope, y con llave está
   * `/api/v1/aduana`.
   */
  const gate = await puerta(request, RODEO.aduana, {
    filasEsperadas: specs.reduce((suma, spec) => suma + spec.limit, 0),
  });
  if (!gate.ok) return gate.response;
  let served = 0;
  try {
    const views = await readTradeViews(query, specs);
    served = Object.values(views).reduce((suma, view) => suma + view.items.length, 0);
    return jsonResponse(
      request,
      { query, views },
      { headers: { 'Cache-Control': 'private, max-age=600' } },
    );
  } catch (error) {
    // El mensaje puede llevar el servidor, el usuario y el puerto.
    console.error('[observatorio] base aduanera ilegible', error);
    return Response.json(
      { error: 'No se pudo leer la base aduanera' },
      { status: isUnaffordableRead(error) ? 503 : 500 },
    );
  } finally {
    // Lo reservado antes de leer se salda con lo que de verdad se sirvió.
    gate.saldar(served);
  }
}
