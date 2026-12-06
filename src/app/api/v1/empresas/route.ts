import { resolveOneFilter } from '@/lib/api-v1/catalogo';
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
 * es un 400 con los más cercanos, no un 200 vacío. La base compara por igualdad,
 * así que las grafías del dato NO se funden («Potosi» y «POTOSI» son dos
 * valores): lo escrito sin la grafía exacta llega a la del dato por mayúsculas
 * y tildes solo si esa coincidencia es única; si son varias, el 400 pide la
 * grafía exacta del catálogo.
 *
 * Los dos pasos de la validación van separados a propósito. `parseQuery` es la
 * SINTAXIS (largo, forma): síncrona y sin base, es lo que `serve` de #25 corre
 * antes de `authorize` (un 400 de sintaxis no cuenta). La resolución contra el
 * catálogo es asíncrona y va dentro de `produce`, ya autorizada: ese 400 SÍ
 * cuenta una consulta mientras `verify` del núcleo sume antes de leer (ver
 * `docs` de la API), y `validate` no puede volverse asíncrono sin reescribir
 * `serve`. Al rebasar sobre #25: `serve(request, 'empresas', produce, parseQuery)`.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export { OPTIONS };

/** El largo que la tabla de Empresas admite en cada filtro. */
const MAX_FILTER_LENGTH = 100;

interface EmpresasQuery {
  department: string;
  municipality: string;
  search: string;
}

/** La sintaxis de la consulta: síncrona, sin catálogo, sin base. */
const parseQuery = (params: URLSearchParams): EmpresasQuery => {
  const text = (name: string) =>
    accept(parseTextParam(name, params.get(name), MAX_FILTER_LENGTH));
  return { department: text('departamento'), municipality: text('municipio'), search: text('buscar') };
};

export function GET(request: Request): Promise<Response> {
  return serve(request, 'empresas', async ({ params, offset, pageSize }) => {
    const query = parseQuery(params);
    // Sin filtro no se lee el catálogo (`resolveOneFilter` sale antes).
    const known = async (
      name: string,
      value: string,
      catalog: 'departamentos' | 'municipios',
      what: string,
    ): Promise<string> => {
      const resolved = await resolveOneFilter(
        () => catalogIndex(catalog),
        value,
        what,
        `/api/v1/catalogos/${catalog}`,
      );
      if (!resolved.ok) throw BadParam.invalid(name, resolved.rule);
      return resolved.value;
    };
    const { rows, meta } = await readBusinessDirectoryForExport({
      department: await known('departamento', query.department, 'departamentos', 'un departamento conocido'),
      municipality: await known('municipio', query.municipality, 'municipios', 'un municipio conocido'),
      search: query.search,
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
