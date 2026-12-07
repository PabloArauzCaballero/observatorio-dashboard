/**
 * Los cuatro archivos de la guía, ya compuestos y medidos.
 *
 * Lee el OpenAPI de su ruta (`/api/v1/openapi.json`), que es la fuente de las
 * rutas y los parámetros, y de él arma el Markdown, el PDF y la colección de
 * Postman. Se componen una vez por proceso: el contenido solo cambia con un
 * despliegue, y componer el PDF no se repite por cada descarga.
 */
import { GET as leerContrato } from '@/app/api/v1/openapi.json/route';
import {
  DESCARGAS,
  construirGuia,
  etiquetaDeVersion,
  guiaMarkdown,
  tamanoLegible,
  type DescargaDeLaGuia,
  type Guia,
  type OaDocument,
} from '@/lib/api-v1/guia';
import { guiaPdf } from '@/lib/api-v1/guia-pdf';
import { coleccionPostman } from '@/lib/api-v1/guia-postman';

export interface DocumentosDeLaGuia {
  openapi: OaDocument;
  /** El OpenAPI tal como lo sirve su ruta, para medirlo. */
  openapiBytes: number;
  guia: Guia;
  markdown: string;
  pdf: Uint8Array<ArrayBuffer>;
  postman: string;
}

let memoria: Promise<DocumentosDeLaGuia> | null = null;

async function componer(): Promise<DocumentosDeLaGuia> {
  const respuesta = leerContrato();
  const texto = await respuesta.text();
  const openapi = JSON.parse(texto) as OaDocument;
  const guia = construirGuia(openapi);
  return {
    openapi,
    openapiBytes: Buffer.byteLength(texto, 'utf8'),
    guia,
    markdown: guiaMarkdown(guia),
    pdf: guiaPdf(guia),
    postman: `${JSON.stringify(coleccionPostman(openapi), null, 2)}\n`,
  };
}

/** Los documentos de la guía; si componerlos falla, el siguiente pedido lo intenta de nuevo. */
export function documentosDeLaGuia(): Promise<DocumentosDeLaGuia> {
  memoria ??= componer().catch((error: unknown) => {
    memoria = null;
    throw error;
  });
  return memoria;
}

export interface DescargaMedida extends DescargaDeLaGuia {
  bytes: number;
  tamano: string;
}

/** Las cuatro descargas con su tamaño en bytes y en palabras. */
export function medirDescargas(documentos: DocumentosDeLaGuia): DescargaMedida[] {
  const bytes: Record<DescargaDeLaGuia['id'], number> = {
    pdf: documentos.pdf.byteLength,
    markdown: Buffer.byteLength(documentos.markdown, 'utf8'),
    openapi: documentos.openapiBytes,
    postman: Buffer.byteLength(documentos.postman, 'utf8'),
  };
  return DESCARGAS.map((descarga) => ({
    ...descarga,
    bytes: bytes[descarga.id],
    tamano: tamanoLegible(bytes[descarga.id]),
  }));
}

/** Los encabezados comunes de un archivo de la guía: público, de caché corta, UTF-8 y sin adivinar el tipo. */
export function encabezadosDeDescarga(descarga: DescargaDeLaGuia, bytes: number): Record<string, string> {
  return {
    'Content-Type': descarga.contentType,
    'Content-Disposition': `attachment; filename="${descarga.archivo}"`,
    'Content-Length': String(bytes),
    'Cache-Control': 'public, max-age=300, s-maxage=300',
    'X-Content-Type-Options': 'nosniff',
  };
}

export interface DescargasDeLaPagina {
  /** «Versión 1.0.0», con la compilación si el despliegue la declara. */
  version: string | null;
  descargas: Array<DescargaDeLaGuia & { tamano: string | null }>;
}

/**
 * Lo que muestra el bloque «Descargar la guía» de `/servicios/api`. Si componer
 * los documentos fallara, los enlaces salen igual, sin tamaño: la página no
 * debe caerse por una guía.
 */
export async function descargasDeLaPagina(): Promise<DescargasDeLaPagina> {
  try {
    const documentos = await documentosDeLaGuia();
    return {
      version: etiquetaDeVersion(documentos.guia.version, process.env.SOURCE_COMMIT),
      descargas: medirDescargas(documentos),
    };
  } catch (error) {
    console.error('[observatorio] guía de la API: no se pudo medir', error);
    return { version: null, descargas: DESCARGAS.map((descarga) => ({ ...descarga, tamano: null })) };
  }
}
