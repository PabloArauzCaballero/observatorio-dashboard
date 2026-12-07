import { DESCARGAS } from '@/lib/api-v1/guia';
import { documentosDeLaGuia, encabezadosDeDescarga } from '@/lib/api-v1/guia-documentos';

/**
 * La guía de la API en Markdown, para descargar.
 *
 * Pública y sin llave: describir la API no es usarla. No está bajo `/api/v1`,
 * así que no pasa por `authorize`, no cuenta contra ningún cupo y el comodín
 * `[[...ruta]]` de la API no la captura. El contenido sale del mismo OpenAPI,
 * los mismos planes y los mismos ejemplos que la página `/servicios/api`
 * (`lib/api-v1/guia.ts`); la caché es corta para que un despliegue nuevo no
 * deje la guía vieja mucho tiempo.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  try {
    const { markdown } = await documentosDeLaGuia();
    const descarga = DESCARGAS.find((candidata) => candidata.id === 'markdown');
    if (!descarga) throw new Error('la lista de descargas no declara el Markdown');
    return new Response(markdown, {
      headers: encabezadosDeDescarga(descarga, Buffer.byteLength(markdown, 'utf8')),
    });
  } catch (error) {
    console.error('[observatorio] guía de la API (Markdown) fallida', error);
    return new Response('No fue posible generar la guía. Intentar de nuevo en unos minutos.\n', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}
