import { readBusinessDirectory } from '@/lib/business-directory';
import { jsonResponse } from '@/lib/respond';
import { puerta } from '@/lib/rodeo';
import { RODEO } from '@/lib/rodeo-constantes';
import { isUnaffordableRead } from '@/lib/series';

export const dynamic = 'force-dynamic';

function pageNumber(value: string | null): number {
  const parsed = Number.parseInt(value ?? '1', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const page = pageNumber(url.searchParams.get('pagina'));
  /*
   * Ojear el directorio es libre; recorrerlo página por página para llevárselo,
   * no. Con un plan vigente no hay tope.
   */
  const gate = await puerta(request, RODEO.directorio, { profunda: page > 1, filasEsperadas: 10 });
  if (!gate.ok) return gate.response;
  let served = 0;
  try {
    const result = await readBusinessDirectory({
      department: url.searchParams.get('departamento') ?? '',
      municipality: url.searchParams.get('municipio') ?? '',
      search: url.searchParams.get('buscar') ?? '',
      word: url.searchParams.get('palabra') ?? '',
      page,
      pageSize: 10,
    });
    served = result.rows.length;
    return jsonResponse(request, result, { headers: { 'Cache-Control': 'private, max-age=300' } });
  } catch (error) {
    console.error('[observatorio] directorio empresarial ilegible', error);
    return Response.json(
      { error: 'No se pudo leer el directorio empresarial' },
      { status: isUnaffordableRead(error) ? 503 : 500 },
    );
  } finally {
    gate.saldar(served);
  }
}
