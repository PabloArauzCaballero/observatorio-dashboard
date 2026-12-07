import { CATALOG_NAMES, type CatalogName } from '@/lib/api-v1/catalogo';
import { readCatalog } from '@/lib/api-v1/catalogos';
import { apiError } from '@/lib/api-v1/auth';
import { paginate } from '@/lib/api-v1/contrato';
import { OPTIONS, serve } from '@/lib/api-v1/responder';

/**
 * Los valores que de verdad existen para cada filtro, para no adivinarlos:
 * `ciudades` y `familias` de `/api/v1/lugares`; `tonos`, `temas`, `regiones`,
 * `medios` y `terminos` de `/api/v1/prensa`; `departamentos` y `municipios` de
 * `/api/v1/empresas`. El índice de los nueve nombres está en `/api/v1/catalogos`.
 *
 * Con la misma llave y el mismo cupo que el resto de la API: cada consulta
 * cuenta una vez. Las listas se leen de la memoria del servidor (se rehacen
 * cada cinco minutos), no de la base en cada pedido. Van de la más a la menos
 * poblada, con el número de filas que tiene cada valor.
 *
 * Un nombre que no es de la lista es un 404 (el recurso no existe; no es un
 * parámetro mal escrito) y se contesta antes de autorizar: no cuenta. Si el
 * catálogo existe pero no se pudo leer, o salió vacío porque la lectura no
 * encontró nada, es el 503 de siempre (`serve`), no un 200 vacío cobrado.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export { OPTIONS };

function isCatalogName(name: string): name is CatalogName {
  return (CATALOG_NAMES as readonly string[]).includes(name);
}

/** El nombre llega codificado si el cliente lo codificó («ciudades%20» o «%63iudades»); lo ilegible se deja tal cual y es un 404. */
function decoded(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ nombre: string }> },
): Promise<Response> {
  const nombre = decoded((await params).nombre);
  // El 404 propio mientras `serve` no tenga `NotFound` (#25): sin cupo, con CORS y JSON.
  // Al rebasar sobre #25 puede quedar así (gratis) o lanzar `NotFound` dentro de `produce` (cobra).
  if (!isCatalogName(nombre)) {
    return apiError(
      404,
      `No existe el catálogo «${nombre.slice(0, 40)}»; los catálogos son: ${CATALOG_NAMES.join(', ')}. La lista está en /api/v1/catalogos.`,
      {},
      { parametro: 'nombre' },
    );
  }
  return serve(request, `catalogos/${nombre}`, async ({ offset, pageSize }) => {
    const catalog = await readCatalog(nombre);
    const { data, siguiente } = paginate(catalog.rows, offset, pageSize);
    return { data, siguiente, fuente: catalog.fuente, actualizado: null };
  });
}
