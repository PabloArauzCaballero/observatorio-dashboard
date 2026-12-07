import { DESCARGAS } from '@/lib/api-v1/guia';
import { documentosDeLaGuia, encabezadosDeDescarga } from '@/lib/api-v1/guia-documentos';

/**
 * La colección de Postman (v2.1) de la API, generada del OpenAPI.
 *
 * Una petición por ruta, `{{base_url}}` y `{{llave}}` como variables y
 * `Authorization: Bearer` heredado de la colección. No lleva ninguna llave.
 * Pública y fuera de `/api/v1`: no pasa por `authorize` ni cuenta cupo.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(): Promise<Response> {
  try {
    const { postman } = await documentosDeLaGuia();
    const descarga = DESCARGAS.find((candidata) => candidata.id === 'postman');
    if (!descarga) throw new Error('la lista de descargas no declara la colección');
    return new Response(postman, {
      headers: encabezadosDeDescarga(descarga, Buffer.byteLength(postman, 'utf8')),
    });
  } catch (error) {
    console.error('[observatorio] colección de Postman fallida', error);
    return new Response('No fue posible generar la colección. Intentar de nuevo en unos minutos.\n', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }
}
