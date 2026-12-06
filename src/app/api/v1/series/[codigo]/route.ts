import { parseDateParam } from '@/lib/api-v1/contrato';
import { seriesObservations } from '@/lib/api-v1/series';
import { NotFound, OPTIONS, accept, serve } from '@/lib/api-v1/responder';

/**
 * Las observaciones de una serie del catálogo, de la más vieja a la más nueva,
 * entre `desde` y `hasta` (los dos inclusive).
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export { OPTIONS };

/** El código llega codificado si lleva «:» (las series diarias por lado). */
function decoded(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ codigo: string }> },
): Promise<Response> {
  const codigo = decoded((await params).codigo);
  // En el registro y en el nombre del CSV va el código recortado: viene de quien llama.
  return serve(
    request,
    // En el registro y en el nombre del CSV va el código recortado: viene de quien llama.
    `series/${codigo.slice(0, 120)}`,
    async ({ offset, pageSize, query }) => {
      const page = await seriesObservations(codigo, query, offset, pageSize);
      // Una serie que no existe es un 404, no un parámetro mal escrito.
      if (!page) {
        throw new NotFound(
          `No hay una serie «${codigo.slice(0, 120)}»; los códigos están en /api/v1/series.`,
        );
      }
      return page;
    },
    // Las fechas se validan antes de contar cupo: un error de escritura no gasta una consulta.
    (query) => ({
      desde: accept(parseDateParam('desde', query.get('desde'))),
      hasta: accept(parseDateParam('hasta', query.get('hasta'))),
    }),
  );
}
