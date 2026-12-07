import { PassThrough, Readable } from 'node:stream';
import { readBusinessDirectoryForExport } from '@/lib/business-directory';
import { writeBusinessDirectoryWorkbook } from '@/lib/business-directory-workbook';
import { conTopeDePuerta, cortarPorPlan } from '@/lib/descargas-plan';
import { descargaDeAbono } from '@/lib/descargas-plan-servidor';
import { puertaDeDescarga } from '@/lib/rodeo';
import { RODEO } from '@/lib/rodeo-constantes';
import { isUnaffordableRead } from '@/lib/series';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  // Primero la puerta, antes de leer el directorio: sin plan, un tope por dirección (`rodeo-constantes.ts`).
  const gate = await puertaDeDescarga(request, RODEO.tejidoExcel);
  if (!gate.ok) return gate.response;
  let served = 0;
  try {
    const { rows, meta } = await readBusinessDirectoryForExport({
      department: url.searchParams.get('departamento') ?? '',
      municipality: url.searchParams.get('municipio') ?? '',
      search: url.searchParams.get('buscar') ?? '',
      word: url.searchParams.get('palabra') ?? '',
    });
    if (rows.length === 0) return Response.json({ error: 'La selección no contiene empresas' }, { status: 404 });
    if (!meta.redistributable) {
      return Response.json({ error: 'La fuente no autoriza esta descarga' }, { status: 403 });
    }

    // El tope es el del plan vigente (sin plan, quinientas empresas); la hoja de notas dice de cuántas.
    const descarga = descargaDeAbono(gate.suscriptor);
    const cut = cortarPorPlan(rows, conTopeDePuerta(descarga.politica, gate.tope), { orden: 'cabeza' });
    const note = cut.nota;
    served = cut.filas.length;
    descarga.anotar();
    const stream = new PassThrough();
    void writeBusinessDirectoryWorkbook(stream, cut.filas, note ? { ...meta, note: `${note} ${meta.note}` } : meta).catch(
      (error: unknown) => stream.destroy(error as Error),
    );
    const date = new Date().toISOString().slice(0, 10);
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      headers: {
        'Cache-Control': 'private, no-store',
        'Content-Disposition': `attachment; filename="tejido-empresarial-${date}${note ? `-primeras-${cut.tope}` : ''}.xlsx"`,
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      },
    });
  } catch (error) {
    console.error('[observatorio] no se pudo construir el Excel empresarial', error);
    return Response.json(
      { error: 'No se pudo construir el Excel empresarial' },
      { status: isUnaffordableRead(error) ? 503 : 500 },
    );
  } finally {
    // Lo reservado antes de leer se salda con lo que de verdad se sirvió (nada si falló).
    gate.saldar(served);
  }
}
