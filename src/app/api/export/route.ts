import { randomUUID } from 'node:crypto';
import { reportExport } from '@/lib/admin/telemetry';
import { entitledPlan } from '@/lib/cuenta/servidor';
import { conTopeDePuerta, cortarPorPlan } from '@/lib/descargas-plan';
import { descargaDeAbono } from '@/lib/descargas-plan-servidor';
import { EXPORT_PLACE_LIMIT, readPlacesForExportChecked } from '@/lib/places';
import { FREE_ROW_CAP, SERVICES_PATH, miles } from '@/lib/plans';
import { puertaDeExport } from '@/lib/rodeo';
import { notaRecorteAbierto } from '@/lib/rodeo-politicas';
import {
  readBoliviaPanel,
  readCompanyFilings,
  readMacroAnnual,
  readObservatory,
  readPressPage,
  readTermMonths,
  readWorldBoard,
} from '@/lib/series';
import {
  BOLIVIA,
  PLACE_LABEL,
  THEME_LABEL,
  WORLD,
  WORLD_INDICATORS,
  WORLD_PLACES,
  WORLD_PLACE_CODES,
} from '@/lib/world-board';
import { readRoadTransport } from '@/lib/transport';

/**
 * Every dataset the report draws, in either format.
 *
 * One route rather than six: an analyst who wants the macro series in JSON
 * should not have to learn a different address from the one that gave them the
 * exchange rates in CSV. Every row states how it was measured, so a file cannot
 * be read as one homogeneous series when it is not.
 */

export const dynamic = 'force-dynamic';

/**
 * The ceiling each dataset is read under, and therefore the row count at which
 * the file has to declare itself incomplete.
 *
 * A truncated file that does not say so is worse than no file: an analyst who
 * counts five thousand filings and concludes there are five thousand has been
 * misled by a limit nobody told them about. Datasets with no ceiling are absent
 * from this table and are never reported as truncated.
 */
const ROW_CEILING: Partial<Record<Dataset, number>> = {
  filings: 5_000,
  prensa: 60_000,
};

type Row = Record<string, string | number | boolean | null>;

const DATASETS = [
  'series',
  'macro',
  'panel',
  'filings',
  'prensa',
  'temas',
  'lugares',
  'mundo',
  'transporte-terrestre',
] as const;
type Dataset = (typeof DATASETS)[number];

const UNITS: Record<string, string> = {
  FX_OFFICIAL_USD_BOB: 'BOB/USD',
  FX_PARALLEL_USD_BOB: 'BOB/USD',
  UFV_BOB: 'BOB/UFV',
};

/**
 * The filters a reader had applied when they asked for the file.
 *
 * Offering a filtered view and then a file of everything is the quickest way to
 * make a reader distrust both, so the export takes the same selection the panel
 * was showing.
 */
interface Selection {
  sector?: readonly string[] | undefined;
  topic?: readonly string[] | undefined;
  outlet?: readonly string[] | undefined;
  tone?: readonly string[] | undefined;
  region?: readonly string[] | undefined;
  /** Filings only: the issuer and the kind of filing the panel was slicing by. */
  filer?: readonly string[] | undefined;
  category?: readonly string[] | undefined;
  /**
   * The calendar year the panel was slicing by, on press and on subjects.
   *
   * A single year is the filter a reader reaches for — "what was said in 2024" —
   * and a «desde» alone cannot express it: that gives everything from 2024
   * onwards. It stays its own field so the file and the panel agree exactly.
   */
  year?: readonly string[] | undefined;
  term?: readonly string[] | undefined;
  /** Subjects only: the families of watched terms the panel was slicing by. */
  family?: readonly string[] | undefined;
  /** Places only: the cities the map was showing. The family is `family` above. */
  city?: readonly string[] | undefined;
  /** A year on the macro panel, a calendar date on the exchange-rate one. */
  from?: string | undefined;
  /** The far end of the same range, inclusive, where the panel offers one. */
  until?: string | undefined;
  search?: string | undefined;
}

/**
 * Si un valor sobrevive al recorte de una dimension.
 *
 * Cada dimension llega como lista porque el tablero deja sumar categorias con
 * Ctrl+clic; una lista vacia o ausente no recorta, que es lo que antes decia
 * el valor sin poner.
 */
const inAny = (chosen: readonly string[] | undefined, value: string): boolean =>
  !chosen || chosen.length === 0 || chosen.includes(value);

/**
 * Las dos lecturas anuales tienen la misma forma y la misma descarga.
 *
 * `macro` son las series que el observatorio mide para Bolivia; `panel` es el
 * catálogo del Banco Mundial recortado a Bolivia. Un `MacroPoint` describe a
 * las dos —indicador, año, valor, unidad, de dónde sale—, así que el recorte y
 * las columnas del archivo se escriben una vez. Lo único que cambia es de qué
 * lectura salen las filas.
 */
async function annualRows(
  read: () => Promise<Awaited<ReturnType<typeof readMacroAnnual>>>,
  selection: Selection,
): Promise<Row[]> {
  const term = selection.search?.trim().toLocaleLowerCase('es');
  return (await read())
    .filter(
      (point) =>
        inAny(selection.sector, point.sector) &&
        (selection.from === undefined || Number(point.period) >= Number(selection.from)) &&
        (!term ||
          (point.name ?? '').toLocaleLowerCase('es').includes(term) ||
          point.indicatorCode.toLocaleLowerCase('es').includes(term)),
    )
    .map((point) => ({
      rubro: point.sector,
      indicador: point.indicatorCode,
      nombre: point.name,
      periodo: point.period,
      valor: point.value,
      unidad: point.unit,
      valor_anterior: point.previousValue,
      variacion_pct: point.changePercent,
      editor: point.publisher,
      fuente: point.sourceUrl,
    }));
}

/**
 * `readCap`, cuando viene, es cuántas filas se leen de las dos lecturas grandes
 * de la base (prensa y lugares): quien no tiene un plan se lleva quinientas y no
 * hay por qué leer sesenta mil para recortarlas después. Las demás lecturas
 * salen de memoria o son pequeñas, y su recorte posterior da el total exacto.
 */
async function collect(dataset: Dataset, selection: Selection, readCap?: number): Promise<Row[]> {
  if (dataset === 'macro') return annualRows(readMacroAnnual, selection);
  if (dataset === 'panel') return annualRows(readBoliviaPanel, selection);

  if (dataset === 'transporte-terrestre') {
    const data = await readRoadTransport();
    const blank = {
      dimension: null,
      departamento: null,
      servicio: null,
      clase_vehiculo: null,
      capacidad: null,
      periodo: null,
      valor: null,
      preliminar: null,
      metrica: null,
      regulacion: null,
      publicado: null,
      vigencia_desde: null,
      vigencia_hasta: null,
      origen: null,
      destino: null,
      via: null,
      moneda: null,
      normal_min: null,
      normal_max: null,
      semicama_min: null,
      semicama_max: null,
      cama_min: null,
      cama_max: null,
    };
    return [
      ...data.fleet.map((point) => ({
        ...blank,
        tipo_registro: 'PARQUE_AUTOMOTOR',
        dimension: point.dimension,
        departamento: point.department,
        servicio: point.service,
        clase_vehiculo: point.vehicleClass,
        capacidad: point.capacityBand,
        periodo: point.period,
        valor: point.value,
        preliminar: point.preliminary,
        editor: point.publisher,
        fuente: point.sourceUrl,
        evidencia_sha256: point.evidenceSha256,
      })),
      ...data.gnv.map((point) => ({
        ...blank,
        tipo_registro: 'ACTIVIDAD_GNV',
        dimension: point.dimension,
        departamento: point.department,
        clase_vehiculo: point.vehicleClass,
        periodo: point.period,
        valor: point.value,
        preliminar: point.preliminary,
        metrica: point.metric,
        editor: point.publisher,
        fuente: point.sourceUrl,
        evidencia_sha256: point.evidenceSha256,
      })),
      ...data.fares.map((point) => ({
        ...blank,
        tipo_registro: 'TARIFA_INTERDEPARTAMENTAL',
        regulacion: point.regulation,
        publicado: point.publishedOn,
        vigencia_desde: point.effectiveFrom,
        vigencia_hasta: point.effectiveUntil,
        origen: point.origin,
        destino: point.destination,
        via: point.road,
        moneda: point.currency,
        normal_min: point.normalMin,
        normal_max: point.normalMax,
        semicama_min: point.semicamaMin,
        semicama_max: point.semicamaMax,
        cama_min: point.camaMin,
        cama_max: point.camaMax,
        editor: point.publisher,
        fuente: point.sourceUrl,
        evidencia_sha256: point.evidenceSha256,
      })),
    ];
  }

  if (dataset === 'lugares') {
    // The map draws at most four thousand premises because past that a drawing
    // is a blot; the file has no such reason to stop, so it carries the whole
    // selection. The panel says which of the two the reader is looking at.
    if (!selection.city || selection.city.length === 0) return [];
    const read = await readPlacesForExportChecked(
      selection.city,
      selection.family ?? [],
      readCap ?? EXPORT_PLACE_LIMIT,
    );
    return read.places.map((place) => ({
      ciudad: place.city,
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
      id_de_lugar: place.placeId,
    }));
  }

  if (dataset === 'mundo') {
    // The world board's figures, carrying the selection the board was showing:
    // its theme, the region it was comparing against, the first year it drew
    // and the search. A region outside the board's own list is ignored rather
    // than passed to the database, and the file then carries every region.
    const term = selection.search?.trim().toLocaleLowerCase('es');
    const wanted = WORLD_INDICATORS.filter(
      (indicator) =>
        inAny(selection.topic, indicator.theme) &&
        (!term ||
          indicator.label.toLocaleLowerCase('es').includes(term) ||
          indicator.code.toLocaleLowerCase('es').includes(term)),
    );
    const byCode = new Map(wanted.map((indicator) => [indicator.code, indicator]));
    const regions = WORLD_PLACES.filter(
      (place) => selection.region?.includes(place.code) ?? false,
    ).map((place) => place.code);
    const places = regions.length ? [...new Set([WORLD, ...regions, BOLIVIA])] : WORLD_PLACE_CODES;
    const since = selection.from === undefined ? undefined : Number(selection.from.slice(0, 4));
    if (byCode.size === 0) return [];
    return (await readWorldBoard([...byCode.keys()], places)).flatMap((point) => {
      const indicator = byCode.get(point.indicatorCode);
      if (!indicator || (since !== undefined && point.year < since)) return [];
      return [
        {
          indicador: indicator.code,
          nombre: indicator.label,
          tema: THEME_LABEL[indicator.theme],
          unidad: indicator.unit,
          lugar: point.place,
          nombre_del_lugar: PLACE_LABEL[point.place] ?? point.place,
          anio: point.year,
          valor: point.value,
          fuente: 'Banco Mundial, World Development Indicators',
        },
      ];
    });
  }

  if (dataset === 'temas') {
    // The dated table the subjects panel draws every one of its charts from:
    // one row per watched subject per month, with the tone counts that make up
    // the adverse share. Taking the same selection the panel was showing means
    // the file and the chart above it cannot disagree.
    const search = selection.search?.trim().toLocaleLowerCase('es');
    // A year is a legal «desde» here and a month is what the rows are dated by.
    const since = selection.from?.slice(0, 7);
    // «hasta» includes the month it names, so a bare year has to be widened to
    // its December: «hasta=2024» means all of 2024, and '2024-07' <= '2024' is
    // false.
    const until =
      selection.until === undefined
        ? undefined
        : selection.until.length === 4
          ? `${selection.until}-12`
          : selection.until.slice(0, 7);
    return (await readTermMonths())
      .filter(
        (row) =>
          inAny(selection.family, row.family) &&
          inAny(selection.term, row.term) &&
          inAny(selection.year, row.month.slice(0, 4)) &&
          (since === undefined || row.month >= since) &&
          (until === undefined || row.month <= until) &&
          (!search ||
            row.label.toLocaleLowerCase('es').includes(search) ||
            row.term.toLocaleLowerCase('es').includes(search)),
      )
      .map((row) => ({
        tema: row.term,
        nombre: row.label,
        familia: row.family,
        mes: row.month,
        menciones: row.mentions,
        medios: row.outlets,
        alarma: row.alarma,
        deterioro: row.deterioro,
        conflicto: row.conflicto,
        incertidumbre: row.incertidumbre,
        mejora: row.mejora,
        medida: row.medida,
        sin_marca: row.neutro,
        cobertura_adversa_pct: row.adverseShare,
      }));
  }

  if (dataset === 'prensa') {
    // The same predicate the panel counts with, run in the database. Filtering a
    // cached corpus here instead would let the file and the figure on screen
    // disagree, which is the one thing a download must never do.
    const { articles } = await readPressPage(
      {
        year: selection.year,
        tone: selection.tone,
        topic: selection.topic,
        region: selection.region,
        outlet: selection.outlet,
        term: selection.term,
        search: selection.search?.trim(),
      },
      readCap ?? 60_000,
    );
    return articles
      .filter((article) => selection.from === undefined || article.eventDate >= selection.from)
      .map((article) => ({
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
      }));
  }

  if (dataset === 'filings') {
    const term = selection.search?.trim().toLocaleLowerCase('es');
    return (await readCompanyFilings(5_000))
      .filter(
        (filing) =>
          inAny(selection.sector, filing.sector) &&
          inAny(selection.category, filing.category) &&
          inAny(selection.filer, filing.filer) &&
          (selection.from === undefined || filing.eventDate >= selection.from) &&
          (!term ||
            filing.subject.toLocaleLowerCase('es').includes(term) ||
            filing.filer.toLocaleLowerCase('es').includes(term)),
      )
      .map((filing) => ({
        fecha: filing.eventDate,
        sello: filing.statedInstant,
        rubro: filing.sector,
        tipo_de_hecho: filing.category,
        codigo_emisor: filing.filerCode,
        emisor: filing.filer,
        asunto: filing.subject,
        fecha_verificada_por_ficha: filing.instantStatedInDocument,
        fuente: filing.sourceUrl,
        evidencia_sha256: filing.evidenceSha256,
      }));
  }

  const observatory = await readObservatory();
  const rows: Row[] = [];
  for (const [key, points] of observatory.series) {
    const [indicator = key, side = ''] = key.split(':');
    for (const point of points) {
      if (selection.from !== undefined && point.date < selection.from) continue;
      rows.push({
        fecha: point.date,
        indicador: indicator,
        lado: side,
        agregacion: point.aggregation,
        valor: point.value,
        unidad: UNITS[indicator] ?? '',
        dispersion: point.spread,
        plazas: point.venues,
        variacion_pct: point.changePercent,
      });
    }
  }
  return rows.sort((left, right) => String(left['fecha']).localeCompare(String(right['fecha'])));
}

/**
 * Las categorias de una dimension, tal como vienen en la direccion.
 *
 * Separadas por coma porque el tablero deja sumar varias con Ctrl+clic. Los
 * centinelas de las direcciones viejas -TODOS, TODAS- siguen queriendo decir
 * "sin recorte", de modo que un enlace guardado hace un ano sigue bajando el
 * mismo archivo.
 */
function manyOf(raw: string | null): string[] | undefined {
  if (!raw) return undefined;
  const values = raw
    .split(',')
    .map((one) => one.trim().slice(0, 120))
    .filter((one) => one.length > 0 && one !== 'TODOS' && one !== 'TODAS');
  return values.length ? values.slice(0, 200) : undefined;
}

/** Quotes a field only when it needs it, so the file stays readable. */
function csvField(value: Row[string]): string {
  if (value === null || value === undefined) return '';
  const text = String(value);
  return /[",\n]/u.test(text) ? `"${text.replace(/"/gu, '""')}"` : text;
}

function toCsv(rows: Row[]): string {
  const first = rows[0];
  if (!first) return '';
  const headers = Object.keys(first);
  const lines = [headers.join(',')];
  for (const row of rows)
    lines.push(headers.map((header) => csvField(row[header] ?? null)).join(','));
  return `${lines.join('\n')}\n`;
}

/**
 * The filters that travelled with the request, without the free-text search.
 *
 * The register records what the file was sliced by so an operator can reproduce
 * it. `buscar` is deliberately excluded: it is a reader typing, and a reader's
 * words do not belong in an operational register.
 */
function recordedFilters(parameters: URLSearchParams): Record<string, string> {
  const recorded: Record<string, string> = {};
  for (const name of [
    'sector',
    'tema',
    'medio',
    'tono',
    'region',
    'emisor',
    'categoria',
    'anio',
    'termino',
    'familia',
    'ciudad',
    'desde',
    'hasta',
  ]) {
    const value = parameters.get(name);
    if (value) recorded[name] = value.slice(0, 120);
  }
  return recorded;
}

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const dataset = (url.searchParams.get('dataset') ?? 'series') as Dataset;
  const format = url.searchParams.get('format') === 'json' ? 'json' : 'csv';
  /*
   * One identifier for both stages of this export.
   *
   * It travels back on the response header, so a reader who reports that their
   * file was empty hands over the exact identifier of the request that produced
   * it, and the register can be asked what happened instead of guessed at.
   */
  const requestId = randomUUID();
  const filters = recordedFilters(url.searchParams);
  const startedAt = Date.now();

  if (!DATASETS.includes(dataset)) {
    return new Response(`Conjunto desconocido. Disponibles: ${DATASETS.join(', ')}.\n`, {
      status: 400,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Export-Request': requestId },
    });
  }

  /*
   * Primero la puerta, antes de leer nada.
   *
   * Sin ella, cada pedido le costaba al servidor la lectura completa (hasta
   * 60.000 filas) y recién después se recortaba a 500; y como el tope es por
   * archivo y no por visitante, un script lo partía con filtros sin freno. Con un
   * plan vigente no hay tope (`rodeo-constantes.ts` dice por qué valen lo que
   * valen). Un 429 no deja rastro en el registro de exportaciones: no hubo
   * archivo que registrar.
   */
  const subscriber = await entitledPlan(request);
  /*
   * Quien no tiene plan reserva ANTES de leer una cota de filas para cualquier
   * conjunto (500, o lo que le quede del presupuesto de la hora si es menos) y
   * el archivo no puede pasar de ella; al terminar se anota lo servido, nunca
   * más que lo reservado. Ningún conjunto reserva cero. Con el presupuesto corto
   * el archivo sale más chico y lo dice; solo sin nada que servir hay 429. Para
   * los lugares, además, se descuenta del presupuesto del mapa (`rodeo.ts`).
   */
  const gate = await puertaDeExport(request, subscriber, dataset);
  if (!gate.ok) return gate.response;
  const freeCap = gate.tope ?? FREE_ROW_CAP;
  let served = 0;

  /*
   * Sent before the work starts, and kept alive until it lands.
   *
   * The call begins here rather than after the file is built, so an export that
   * hangs is visible as a request with no generation instead of as nothing at
   * all. It is handed to `after` rather than left floating because a promise
   * nobody holds is not guaranteed to finish: the request scope ends when the
   * reader has their bytes, and a report still in flight at that moment is
   * dropped. A register that loses stages under load is worse than no register,
   * because the gaps read as exports nobody ever asked for.
   */
  await reportExport({ requestId, datasetCode: dataset, format, status: 'REQUESTED', filters });

  try {
    // A month is a legal end of a range: the subjects panel is dated by month,
    // and refusing «2024-07» would silently widen the file to the whole year.
    const dated = /^\d{4}(-\d{2}(-\d{2})?)?$/u;
    const from = url.searchParams.get('desde')?.trim();
    const until = url.searchParams.get('hasta')?.trim();
    const many = (name: string): string[] | undefined => manyOf(url.searchParams.get(name));
    // Sin plan solo se leen el tope y una fila más de lo grande: la de más dice si hay recorte.
    const readCap =
      !subscriber && (dataset === 'prensa' || dataset === 'lugares') ? freeCap + 1 : undefined;
    const everything = await collect(
      dataset,
      {
        sector: many('sector'),
        topic: many('tema'),
        outlet: many('medio'),
        tone: many('tono'),
        region: many('region'),
        filer: many('emisor'),
        category: many('categoria'),
        year: many('anio'),
        term: many('termino'),
        family: many('familia'),
        city: many('ciudad'),
        from: from && dated.test(from) ? from : undefined,
        until: until && dated.test(until) ? until : undefined,
        search: url.searchParams.get('buscar') ?? undefined,
      },
      readCap,
    );
    /*
     * El tope lo pone la política de descargas (`descargas-plan.ts`), la misma
     * de todas las rutas de archivo: sin plan, quinientas filas; con uno, lo que
     * ese plan declare (el mapa de lugares de Analista tiene su propio tope por
     * descarga; Profesional e Institucional se lo llevan completo). El recorte
     * lo dice el archivo mismo —una columna `aviso` en el CSV, `plan_gratuito`
     * en el JSON—, no solo el encabezado: quien lo abre después no lo ve.
     */
    const descarga = descargaDeAbono(subscriber);
    // Quien no tiene plan se lleva lo que le dejó la puerta (quinientas o lo que quede de su hora);
    // con un plan manda `plans.ts`, por la política de descargas.
    const politica = conTopeDePuerta(descarga.politica, gate.tope);
    const cut = cortarPorPlan(everything, politica, {
      tipo: dataset === 'lugares' ? 'lugares' : 'filas',
    });
    const tope = cut.tope;
    /*
     * Con la lectura cortada en el tope no se sabe cuántas filas tiene la
     * selección: la nota lo dice así y no inventa un total.
     */
    const openTotal = readCap !== undefined && everything.length >= readCap;
    const reduced = !subscriber && gate.reducido;
    const baseNote = cut.recortado
      ? openTotal
        ? notaRecorteAbierto(miles(tope), SERVICES_PATH)
        : cut.nota
      : null;
    // El archivo salió más chico que el tope normal porque a esta dirección le queda poco de su hora.
    const note =
      baseNote && reduced
        ? `${baseNote} El tope de este archivo es menor de lo habitual porque esta dirección ya descargó mucho en la última hora.`
        : baseNote;
    const rows = note ? cut.filas.map((row) => ({ ...row, aviso: note })) : cut.filas;
    const ceiling = ROW_CEILING[dataset];
    const atCeiling = ceiling !== undefined && everything.length >= ceiling;
    const truncated = cut.recortado || atCeiling;
    served = rows.length;
    const body =
      format === 'json'
        ? `${JSON.stringify(
            {
              dataset,
              generado: new Date().toISOString(),
              filas: rows.length,
              // Stated in the file itself and not only in the register: whoever
              // opens it later may never see the register.
              truncado: truncated,
              ...(atCeiling ? { techo: ceiling } : {}),
              /*
               * Con el nombre de siempre, `plan_gratuito`, aunque el recorte lo pueda
               * traer un plan con tope propio (el mapa de Analista): quien ya lee esta
               * clave no se rompe, y `plan` dice qué plan aplicó el corte. El nombre
               * se conserva por compatibilidad, no porque el recorte sea solo del gratis.
               */
              ...(note
                ? {
                    plan_gratuito: {
                      tope,
                      plan: descarga.politica.plan,
                      filas_en_la_seleccion: openTotal ? null : cut.total,
                      aviso: note,
                    },
                  }
                : {}),
              datos: cut.filas,
            },
            null,
            2,
          )}\n`
        : toCsv(rows);
    // El uso se anota con el archivo ya construido: un fallo al armarlo no le cuenta una descarga a la cuenta.
    descarga.anotar(dataset === 'lugares' ? 'MAP' : 'DOWNLOAD');

    /*
     * Generated, which is not the same as delivered.
     *
     * What this records is that the server built the file and how big it was.
     * Nothing in this deployment observes the last byte reaching the reader, so
     * no status here claims that it did.
     */
    await reportExport({
      requestId,
      datasetCode: dataset,
      format,
      status: 'GENERATED',
      filters,
      rowCount: rows.length,
      byteCount: Buffer.byteLength(body, 'utf8'),
      durationMs: Date.now() - startedAt,
      truncated,
    });

    return new Response(body, {
      headers: {
        'Content-Type':
          format === 'json' ? 'application/json; charset=utf-8' : 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="datosbolivia-${dataset}${note ? `-primeras-${tope}` : ''}.${format}"`,
        'Cache-Control': 'no-store',
        'X-Export-Request': requestId,
        'X-Export-Rows': String(rows.length),
        'X-Export-Truncated': truncated ? 'true' : 'false',
        ...(openTotal ? {} : { 'X-Export-Total': String(cut.total) }),
        ...(note ? { 'X-Plan-Limit': String(tope) } : {}),
        ...(note && reduced ? { 'X-Export-Budget-Reduced': 'true' } : {}),
      },
    });
  } catch (error) {
    // The detail belongs in the log: a connection message can carry the host.
    console.error('[observatorio] exportación fallida', error);
    await reportExport({
      requestId,
      datasetCode: dataset,
      format,
      status: 'FAILED',
      filters,
      durationMs: Date.now() - startedAt,
      errorCode: 'READ_FAILED',
    });
    return new Response('No fue posible leer los datos.\n', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'X-Export-Request': requestId },
    });
  } finally {
    // Lo reservado antes de leer se salda con lo que de verdad se sirvió.
    gate.saldar(served);
  }
}
