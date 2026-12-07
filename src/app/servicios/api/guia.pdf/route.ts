import { DESCARGAS } from '@/lib/api-v1/guia';
import { documentosDeLaGuia, encabezadosDeDescarga } from '@/lib/api-v1/guia-documentos';

/**
 * La guía de la API en PDF, con el membrete de DatosBolivia.com.
 *
 * Se compone en el servidor con `pdf-sheet.ts` y el papel de
 * `export/membrete.ts` (sin librería de PDF), del mismo modelo que el
 * Markdown. Pública, sin llave y fuera de `/api/v1`: no cuenta cupo.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  try {
    const { pdf } = await documentosDeLaGuia();
    const descarga = DESCARGAS.find((candidata) => candidata.id === 'pdf');
    if (!descarga) throw new Error('la lista de descargas no declara el PDF');
    return new Response(pdf, { headers: encabezadosDeDescarga(descarga, pdf.byteLength) });
  } catch (error) {
    console.error('[observatorio] guía de la API (PDF) fallida', error);
    return new Response('No fue posible generar la guía. Intentar de nuevo en unos minutos.\n', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}
