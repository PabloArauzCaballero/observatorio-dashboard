import { CATALOG_NAMES, type CatalogName } from '@/lib/api-v1/catalogo';
import { readCatalog } from '@/lib/api-v1/catalogos';
import { paginate } from '@/lib/api-v1/contrato';
import { BadParam, OPTIONS, serve } from '@/lib/api-v1/responder';

/**
 * Los valores que de verdad existen para cada filtro, para no adivinarlos:
 * `ciudades` y `familias` de `/api/v1/lugares`; `tonos`, `temas`, `regiones`,
 * `medios` y `terminos` de `/api/v1/prensa`; `departamentos` y `municipios` de
 * `/api/v1/empresas`.
 *
 * Con la misma llave y el mismo cupo que el resto de la API: cada consulta
 * cuenta una vez. Las listas se leen de la memoria del servidor (se rehacen
 * cada cinco minutos), no de la base en cada pedido. Van de la más a la menos
 * poblada, con el número de filas que tiene cada valor.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export { OPTIONS };

export async function GET(
  request: Request,
  { params }: { params: Promise<{ nombre: string }> },
): Promise<Response> {
  const nombre = (await params).nombre;
  return serve(request, `catalogos/${nombre.slice(0, 40)}`, async ({ offset, pageSize }) => {
    if (!(CATALOG_NAMES as readonly string[]).includes(nombre)) {
      throw BadParam.invalid('nombre', `es uno de: ${CATALOG_NAMES.join(', ')}`);
    }
    const catalog = await readCatalog(nombre as CatalogName);
    const { data, siguiente } = paginate(catalog.rows, offset, pageSize);
    return { data, siguiente, fuente: catalog.fuente, actualizado: null };
  });
}
