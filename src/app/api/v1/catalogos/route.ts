import { CATALOG_NAMES, CATALOG_ROWS } from '@/lib/api-v1/catalogo';
import { paginate } from '@/lib/api-v1/contrato';
import { OPTIONS, serve } from '@/lib/api-v1/responder';

/**
 * El índice de los catálogos: los nueve nombres que acepta
 * `/api/v1/catalogos/{nombre}`, qué filtro de qué ruta valida cada uno y qué
 * columnas trae. Es una lista fija (no lee la base) con la misma llave y el
 * mismo cupo que el resto: cada consulta cuenta una vez.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export { OPTIONS };

export function GET(request: Request): Promise<Response> {
  return serve(request, 'catalogos', async ({ offset, pageSize }) => {
    const rows = CATALOG_NAMES.map((name) => ({ nombre: name, ...CATALOG_ROWS[name] }));
    const { data, siguiente } = paginate(rows, offset, pageSize);
    return {
      data,
      siguiente,
      fuente: 'DatosBolivia.com: los catálogos de valores de /api/v1',
      actualizado: null,
    };
  });
}
