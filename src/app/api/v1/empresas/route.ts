import { resolveOne, type CatalogName } from '@/lib/api-v1/catalogo';
import { catalogIndex } from '@/lib/api-v1/catalogos';
import { paginate, parseTextParam, toIsoInstant } from '@/lib/api-v1/contrato';
import { BadParam, OPTIONS, accept, serve } from '@/lib/api-v1/responder';
import { readBusinessDirectoryForExport } from '@/lib/business-directory';

/**
 * El directorio de empresas (subconjunto público del SEPREC), con los mismos
 * filtros que la tabla de Empresas y su descarga: departamento, municipio y
 * texto en el nombre. Ordenado por departamento, municipio, nombre y registro.
 *
 * `departamento` y `municipio` se validan contra el catálogo
 * (`/api/v1/catalogos/departamentos` y `…/municipios`): un valor que no existe
 * es un 400 con los más cercanos, no un 200 vacío. No importan mayúsculas ni
 * tildes; la lectura usa la grafía del dato.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export { OPTIONS };

/** El largo que la tabla de Empresas admite en cada filtro. */
const MAX_FILTER_LENGTH = 100;

export function GET(request: Request): Promise<Response> {
  return serve(request, 'empresas', async ({ params, offset, pageSize }) => {
    const text = (name: string) =>
      accept(parseTextParam(name, params.get(name), MAX_FILTER_LENGTH));
    const known = async (name: string, catalog: CatalogName, what: string): Promise<string> => {
      const resolved = resolveOne(
        await catalogIndex(catalog),
        text(name),
        what,
        `/api/v1/catalogos/${catalog}`,
      );
      if (!resolved.ok) throw BadParam.invalid(name, resolved.rule);
      return resolved.value;
    };
    const { rows, meta } = await readBusinessDirectoryForExport({
      department: await known('departamento', 'departamentos', 'un departamento conocido'),
      municipality: await known('municipio', 'municipios', 'un municipio conocido'),
      search: text('buscar'),
    });
    const all = rows.map((row) => ({
      registro: row.registrationId,
      nombre: row.name,
      departamento: row.department,
      municipio: row.municipality,
      direccion: row.address,
      actividad: row.activity,
      licencia: row.licence,
      fecha_de_corte: toIsoInstant(row.cutDate),
    }));
    const { data, siguiente } = paginate(all, offset, pageSize);
    return {
      data,
      siguiente,
      fuente: `${meta.publisher} (${meta.sourceUrl}). ${meta.note}`,
      actualizado: toIsoInstant(meta.cutDate),
    };
  });
}
