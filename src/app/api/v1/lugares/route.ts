import { largerSpellingNotice, resolveFilter, resolveValues } from '@/lib/api-v1/catalogo';
import { catalogIndex } from '@/lib/api-v1/catalogos';
import { breakTies, paginate, parseListParam } from '@/lib/api-v1/contrato';
import { BadParam, OPTIONS, accept, serve } from '@/lib/api-v1/responder';
import { EXPORT_PLACE_LIMIT, readPlacesForExportChecked } from '@/lib/places';

/**
 * Los lugares de una o varias ciudades, con la misma lectura que la descarga
 * del mapa. Se pagina por cursor, en el orden ciudad, familia y nombre.
 *
 * El plan fija cuántos lugares da una misma consulta, también recorrida por
 * cursor (`lugaresPorDescarga`: 5.000 en Analista, sin tope en Profesional e
 * Institucional). La página que llega al tope trae `siguiente` en `null`, y
 * toda página de una consulta recortada lleva `X-Tope-Lugares` con el tope,
 * para que quien llama sepa que hay más lugares de los que su plan entrega.
 *
 * `ciudad` y `familia` se validan contra el catálogo (`/api/v1/catalogos/…`):
 * un valor que no existe es un 400 con las grafías más cercanas, no un 200
 * vacío. No importan mayúsculas ni tildes, y las grafías que el dato trae para
 * una misma ciudad («Municipio Santa Cruz de la Sierra», «Santa Cruz de La
 * Sierra»…) se resuelven a la canónica: se leen todas, ningún lugar sale dos
 * veces y la columna `ciudad` siempre trae la canónica. («Santa Cruz» a secas
 * NO se funde con la ciudad: la equivalencia está APAGADA hasta medirla; ver
 * `MERGE_SANTA_CRUZ_DEPARTMENT`. Para que ese 200 de 27 filas no parezca la ciudad
 * entera, la respuesta lleva `X-Aviso-Ciudad` cuando una ciudad pedida es el
 * comienzo del nombre de otra grafía mucho mayor; ver `largerSpellingNotice`.)
 *
 * Los dos pasos de la validación van separados a propósito. `parseQuery` es la
 * SINTAXIS (ciudad obligatoria, listas, largos): síncrona y sin base, es lo que
 * `serve` de #25 corre antes de `authorize` (un 400 de sintaxis no cuenta). La
 * resolución contra el catálogo es asíncrona y va dentro de `produce`, ya
 * autorizada: ese 400 SÍ cuenta una consulta mientras `verify` del núcleo sume
 * antes de leer, y `validate` no puede volverse asíncrono sin reescribir
 * `serve`. `parseQuery` se pasa como `validate` de `serve`: `serve(request, 'lugares', produce, parseQuery)`.
 *
 * La lectura misma tiene un techo (`EXPORT_PLACE_LIMIT`, sesenta mil lugares).
 * Si una consulta lo pasa y el plan no la recortó antes, toda página lleva
 * `X-Lectura-Truncada` con ese techo: un plan sin tope no puede recibir una
 * respuesta incompleta que parezca entera. Se arregla pidiendo menos ciudades
 * o familias por consulta.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export { OPTIONS };

const MAX_CITIES = 12;
const MAX_FAMILIES = 60;

interface LugaresQuery {
  cities: string[];
  families: string[];
}

/** La sintaxis de la consulta: síncrona, sin catálogo, sin base. */
const parseQuery = (params: URLSearchParams): LugaresQuery => {
  const cities = accept(
    parseListParam('ciudad', params.get('ciudad'), { limit: MAX_CITIES, maxLength: 60 }),
  );
  if (cities.length === 0) {
    throw BadParam.missing('ciudad', 'una o varias ciudades separadas por coma, p. ej. «La Paz,El Alto»');
  }
  const families = accept(
    parseListParam('familia', params.get('familia'), { limit: MAX_FAMILIES, maxLength: 60 }),
  );
  return { cities, families };
};

export function GET(request: Request): Promise<Response> {
  return serve(request, 'lugares', async ({ caller, offset, pageSize, query }) => {
    // La ciudad es obligatoria, así que su catálogo siempre se lee (también da la grafía canónica
    // de cada fila); el de familias solo si se pidió alguna.
    const cityIndex = await catalogIndex('ciudades');
    const askedCities = resolveValues(
      cityIndex,
      query.cities,
      'una ciudad conocida',
      '/api/v1/catalogos/ciudades',
    );
    if (!askedCities.ok) throw BadParam.invalid('ciudad', askedCities.rule);
    const askedFamilies = await resolveFilter(
      () => catalogIndex('familias'),
      query.families,
      'una familia de lugares conocida',
      '/api/v1/catalogos/familias',
    );
    if (!askedFamilies.ok) throw BadParam.invalid('familia', askedFamilies.rule);
    // La base ordena por ciudad, familia y nombre, que pueden repetirse; el
    // identificador desempata para que el cursor no repita ni salte lugares.
    const cityNotice = largerSpellingNotice(cityIndex, query.cities);
    const read = await readPlacesForExportChecked(askedCities.variants, askedFamilies.variants);
    const places = breakTies(
      read.places,
      (left, right) =>
        left.city === right.city && left.entityFamily === right.entityFamily && left.name === right.name,
      (place) => place.placeId,
    );
    const cap = caller.plan.lugaresPorDescarga;
    const { data, siguiente, capped } = paginate(places, offset, pageSize, cap);
    return {
      data: data.map((place) => ({
        id: place.placeId,
        ciudad: cityIndex.canonicalOf.get(place.city) ?? place.city,
        nombre: place.name,
        grupo: place.entityGroup,
        familia: place.entityFamily,
        barrio: place.zone,
        direccion: place.address,
        marca: place.brand,
        latitud: place.latitude,
        longitud: place.longitude,
        actividad_regulada: place.isRegulated,
        registro_que_lo_confirmaria: place.officialValidationSource,
        confianza: place.confidence,
        grado_de_calidad: place.qualityGrade,
        metodo_de_ubicacion: place.positionMethod,
      })),
      siguiente,
      fuente: 'DatosBolivia.com: catálogo de lugares (la confianza y el método van en cada fila)',
      // El catálogo de lugares no registra cuándo se cargó cada lugar.
      actualizado: null,
      headers: {
        ...(cityNotice ? { 'X-Aviso-Ciudad': cityNotice } : {}),
        ...(capped && cap !== null ? { 'X-Tope-Lugares': String(cap) } : {}),
        // El tope del plan, cuando corta, ya explica que faltan lugares.
        ...(read.truncated && !capped ? { 'X-Lectura-Truncada': String(EXPORT_PLACE_LIMIT) } : {}),
      },
    };
  }, parseQuery);
}
