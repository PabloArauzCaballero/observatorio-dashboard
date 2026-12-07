import { parseDateParam, parseSeriesCode } from '@/lib/api-v1/contrato';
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
  const shown = codigo.slice(0, 120);
  const unknown = () =>
    new NotFound(`No hay una serie «${shown}»; los códigos están en /api/v1/series.`);

  /*
   * Antes de autorizar, sin gastar cupo: un código sin la forma «fuente.clave»
   * (o de una fuente que no existe) es un 404 gratis, y las fechas mal escritas,
   * un 400 gratis. Un código con forma válida que no está en el catálogo solo
   * se sabe leyendo la base: ese 404 sale de `produce` y SÍ cuenta (el núcleo
   * suma al verificar la llave, antes de leer).
   */
  function validar(query: URLSearchParams) {
    if (!parseSeriesCode(codigo)) throw unknown();
    return {
      desde: accept(parseDateParam('desde', query.get('desde'))),
      hasta: accept(parseDateParam('hasta', query.get('hasta'))),
    };
  }

  return serve(
    request,
    `series/${shown}`,
    async ({ offset, pageSize, query }) => {
      const page = await seriesObservations(codigo, query, offset, pageSize);
      // Una serie con forma válida que no existe es un 404, no un parámetro mal escrito.
      if (!page) throw unknown();
      return page;
    },
    validar,
  );
}
