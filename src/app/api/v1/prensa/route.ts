import { resolveFilter } from '@/lib/api-v1/catalogo';
import { catalogIndex } from '@/lib/api-v1/catalogos';
import { encodeCursor, parseListParam, parseTextParam } from '@/lib/api-v1/contrato';
import { BadParam, OPTIONS, accept, serve } from '@/lib/api-v1/responder';
import { readPressPage } from '@/lib/series';

/**
 * Las notas de prensa del archivo, con el mismo predicado que cuenta el panel
 * de Prensa y arma su descarga: la página se elige en la base, por año, tono,
 * tema, región, medio y término, y llega de la más nueva a la más vieja.
 *
 * Tono, tema, región, medio y término se validan contra el catálogo
 * (`/api/v1/catalogos/…`): un valor que no existe es un 400 con los más
 * cercanos, no un 200 vacío. No importan mayúsculas ni tildes, y se lee TODA
 * grafía del dato que coincide (`= ANY(variantes)`), no solo la canónica.
 *
 * Los dos pasos de la validación van separados a propósito. `parseQuery` es la
 * SINTAXIS (años de cuatro cifras, largo de las listas): síncrona y sin base, es
 * lo que `serve` de #25 corre antes de `authorize` (un 400 de sintaxis no
 * cuenta). La resolución contra el catálogo es asíncrona y va dentro de
 * `produce`, ya autorizada: ese 400 SÍ cuenta una consulta mientras `verify` del
 * núcleo sume antes de leer, y `validate` no puede volverse asíncrono sin
 * reescribir `serve`. `parseQuery` se pasa como `validate` de `serve`: `serve(request, 'prensa', produce, parseQuery)`.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export { OPTIONS };

/** Valores por filtro: los mismos cincuenta que admite la descarga del panel. */
const MAX_VALUES = 50;

/** La nota más reciente del archivo entero: la frescura de la fuente, no de la página. */
async function newestInArchive(): Promise<string | null> {
  // Es la primera página sin filtro, la misma de la portada: la sostiene `readPressPage`.
  const { articles } = await readPressPage({}, 1, 0);
  const newest = articles[0];
  return newest ? (newest.publishedAt ?? newest.eventDate) : null;
}

interface PrensaQuery {
  years: string[];
  tone: string[];
  topic: string[];
  region: string[];
  outlet: string[];
  term: string[];
  search: string;
}

/** La sintaxis de la consulta: síncrona, sin catálogo, sin base. */
const parseQuery = (params: URLSearchParams): PrensaQuery => {
  const many = (name: string, pattern?: RegExp, what?: string): string[] =>
    accept(
      parseListParam(name, params.get(name), {
        limit: MAX_VALUES,
        ...(pattern ? { pattern } : {}),
        ...(what ? { what } : {}),
      }),
    );
  return {
    years: many('anio', /^\d{4}$/u, 'un año de cuatro cifras'),
    tone: many('tono'),
    topic: many('tema'),
    region: many('region'),
    outlet: many('medio'),
    term: many('termino'),
    search: accept(parseTextParam('buscar', params.get('buscar'))),
  };
};

export function GET(request: Request): Promise<Response> {
  return serve(request, 'prensa', async ({ offset, pageSize, query: asked }) => {
    /** Cada filtro contra su catálogo, y solo si se pidió (sin filtro no se lee el catálogo). */
    const known = async (
      name: string,
      values: string[],
      catalog: 'tonos' | 'temas' | 'regiones' | 'medios' | 'terminos',
      what: string,
    ): Promise<string[] | undefined> => {
      const resolved = await resolveFilter(
        () => catalogIndex(catalog),
        values,
        what,
        `/api/v1/catalogos/${catalog}`,
      );
      if (!resolved.ok) throw BadParam.invalid(name, resolved.rule);
      return resolved.variants.length ? resolved.variants : undefined;
    };
    const filters = {
      year: asked.years.length ? asked.years : undefined,
      tone: await known('tono', asked.tone, 'tonos', 'un tono conocido'),
      topic: await known('tema', asked.topic, 'temas', 'un tema conocido'),
      region: await known('region', asked.region, 'regiones', 'una región conocida'),
      outlet: await known('medio', asked.outlet, 'medios', 'un medio conocido'),
      term: await known('termino', asked.term, 'terminos', 'un término vigilado conocido'),
      search: asked.search || undefined,
    };
    const [{ articles }, actualizado] = await Promise.all([
      readPressPage(filters, pageSize, offset),
      newestInArchive(),
    ]);
    // La lectura no cuenta el total (contarlo cuesta segundos en la vista):
    // una página llena es señal de que puede haber otra; la que sigue vacía
    // llega con «siguiente» en null.
    return {
      data: articles.map((article) => ({
        fecha: article.eventDate,
        medio: article.outlet,
        seccion: article.section,
        tema: article.topic,
        tono: article.tone,
        region: article.region,
        titular: article.headline,
        entradilla: article.summary,
        enlace: article.url,
        obtencion: article.retrievalMethod,
        evidencia_sha256: article.evidenceSha256,
      })),
      siguiente: articles.length === pageSize ? encodeCursor({ o: offset + articles.length }) : null,
      fuente: 'DatosBolivia.com: archivo de prensa (el enlace a la nota va en cada fila)',
      actualizado,
    };
  }, parseQuery);
}
