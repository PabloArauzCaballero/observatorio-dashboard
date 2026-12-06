import 'server-only';
import { pool } from '@/lib/db';
import { held } from '@/lib/hold';
import { readPlaceFamilies } from '@/lib/places';
import { readPressCube } from '@/lib/series';
import {
  buildCatalogIndex,
  cityKey,
  plainKey,
  type CatalogEntry,
  type CatalogIndex,
  type CatalogName,
} from './catalogo';
import type { ApiRow } from './responder';

/**
 * Los catálogos de valores de `/api/v1`, leídos de los mismos modelos que el
 * tablero y sostenidos en memoria (`held`: cinco minutos, y lo vencido se sirve
 * mientras se rehace por detrás).
 *
 * Validar un filtro contra el catálogo NO agrega una consulta pesada por
 * petición: cada catálogo es una lectura por proceso cada cinco minutos, y las
 * peticiones comparten la promesa. Tres de las lecturas ya existían y las
 * sostiene el tablero (`readPlaceFamilies`, `readPressCube`); la cuarta, la de
 * las empresas, es un solo `GROUP BY` sobre el directorio.
 *
 * Quien valida usa `lenient`: si el catálogo no se pudo leer, el filtro pasa tal
 * cual, como antes —un 400 por no poder leer una lista sería peor que el 200
 * vacío—. Quien publica el catálogo (`GET /api/v1/catalogos/…`) lo lee estricto,
 * y un fallo es el 503 de siempre.
 */

export interface CatalogBundle {
  index: CatalogIndex;
  rows: ApiRow[];
  fuente: string;
}

/** Un índice sin valores: no rechaza nada (ver `resolveValues`). */
const EMPTY_INDEX = buildCatalogIndex([]);

/** Ordena filas por peso descendente y valor ascendente: estable entre páginas. */
function byWeight<T extends { valor: string }>(rows: T[], weight: (row: T) => number): T[] {
  return rows.sort(
    (left, right) =>
      weight(right) - weight(left) ||
      (left.valor < right.valor ? -1 : left.valor > right.valor ? 1 : 0),
  );
}

/* ------------------------------------------------------------------ lugares */

interface PlaceCatalogs {
  ciudades: CatalogBundle;
  familias: CatalogBundle;
}

async function buildPlaceCatalogs(): Promise<PlaceCatalogs> {
  const families = await readPlaceFamilies();
  const cityWeights = new Map<string, number>();
  const familyStats = new Map<string, { places: number; group: string; cities: Set<string> }>();
  for (const row of families) {
    cityWeights.set(row.city, (cityWeights.get(row.city) ?? 0) + row.places);
    const stat = familyStats.get(row.entityFamily) ?? {
      places: 0,
      group: row.entityGroup,
      cities: new Set<string>(),
    };
    stat.places += row.places;
    stat.cities.add(row.city);
    familyStats.set(row.entityFamily, stat);
  }
  const cityEntries: CatalogEntry[] = [...cityWeights].map(([value, weight]) => ({
    value,
    weight,
  }));
  const familyEntries: CatalogEntry[] = [...familyStats].map(([value, stat]) => ({
    value,
    weight: stat.places,
  }));
  const cityIndex = buildCatalogIndex(cityEntries, cityKey);
  const familyIndex = buildCatalogIndex(familyEntries, plainKey);
  const fuente = 'DatosBolivia.com: catálogo de lugares (los valores que acepta /api/v1/lugares)';
  return {
    ciudades: {
      index: cityIndex,
      fuente,
      rows: byWeight(
        [...cityIndex.groups.values()].map((group) => ({
          valor: group.canonical,
          lugares: group.weight,
          variantes: group.variants.slice(1).join(' | '),
        })),
        (row) => row.lugares,
      ),
    },
    familias: {
      index: familyIndex,
      fuente,
      rows: byWeight(
        [...familyIndex.groups.values()].map((group) => {
          const stat = familyStats.get(group.canonical);
          return {
            valor: group.canonical,
            grupo: stat?.group ?? null,
            lugares: group.weight,
            ciudades: stat?.cities.size ?? 0,
          };
        }),
        (row) => row.lugares,
      ),
    },
  };
}

const placeCatalogs = (): Promise<PlaceCatalogs> =>
  held('apiV1:catalogo:lugares', buildPlaceCatalogs);

/* ------------------------------------------------------------------- prensa */

type PressKinds = 'tonos' | 'temas' | 'regiones' | 'medios' | 'terminos';
type PressCatalogs = Record<PressKinds, CatalogBundle>;

/** «ECONOMICOS» no es un tema del dato sino el complemento del residuo `OTROS`; el filtro de prensa lo acepta. */
const ECONOMIC_TOPIC = 'ECONOMICOS';
const RESIDUAL_TOPIC = 'OTROS';

async function buildPressCatalogs(): Promise<PressCatalogs> {
  const cube = await readPressCube();
  /** [año, tono, tema, región, medio, notas] → notas por valor de cada diccionario. */
  const tally = (dimension: 1 | 2 | 3 | 4, values: readonly string[]): CatalogEntry[] => {
    const counts = new Map<string, number>();
    for (const cell of cube.cells) {
      const value = values[cell[dimension] ?? -1];
      if (value !== undefined) counts.set(value, (counts.get(value) ?? 0) + (cell[5] ?? 0));
    }
    return [...counts].map(([value, weight]) => ({ value, weight }));
  };
  const fuente = 'DatosBolivia.com: archivo de prensa (los valores que acepta /api/v1/prensa)';
  const simple = (entries: CatalogEntry[]): CatalogBundle => {
    const index = buildCatalogIndex(entries, plainKey);
    return {
      index,
      fuente,
      rows: byWeight(
        [...index.groups.values()].map((group) => ({
          valor: group.canonical,
          notas: group.weight,
        })),
        (row) => row.notas,
      ),
    };
  };

  const topics = tally(2, cube.topics);
  const residual = topics.find((entry) => entry.value === RESIDUAL_TOPIC);
  if (residual && !topics.some((entry) => entry.value === ECONOMIC_TOPIC)) {
    const all = topics.reduce((sum, entry) => sum + entry.weight, 0);
    topics.push({ value: ECONOMIC_TOPIC, weight: all - residual.weight });
  }

  const termWeights = new Map<number, number>();
  for (const cell of cube.termCells) {
    termWeights.set(cell[0] ?? -1, (termWeights.get(cell[0] ?? -1) ?? 0) + (cell[6] ?? 0));
  }
  const termEntries: CatalogEntry[] = [];
  const termInfo = new Map<string, { label: string; family: string }>();
  cube.terms.forEach((term, at) => {
    termEntries.push({ value: term.term, weight: termWeights.get(at) ?? 0 });
    termInfo.set(term.term, { label: term.label, family: term.family });
  });
  const termIndex = buildCatalogIndex(
    termEntries,
    plainKey,
    cube.terms.map((term) => [term.label, term.term] as const),
  );

  return {
    tonos: simple(tally(1, cube.tones)),
    temas: simple(topics),
    regiones: simple(tally(3, cube.regions)),
    medios: simple(tally(4, cube.outlets)),
    terminos: {
      index: termIndex,
      fuente,
      rows: byWeight(
        [...termIndex.groups.values()].map((group) => ({
          valor: group.canonical,
          nombre: termInfo.get(group.canonical)?.label ?? null,
          familia: termInfo.get(group.canonical)?.family ?? null,
          notas: group.weight,
        })),
        (row) => row.notas,
      ),
    },
  };
}

const pressCatalogs = (): Promise<PressCatalogs> =>
  held('apiV1:catalogo:prensa', buildPressCatalogs);

/* ----------------------------------------------------------------- empresas */

type BusinessKinds = 'departamentos' | 'municipios';
type BusinessCatalogs = Record<BusinessKinds, CatalogBundle>;

async function buildBusinessCatalogs(): Promise<BusinessCatalogs> {
  // El mismo predicado que el directorio (`DIRECTORY_CTE` de business-directory.ts).
  const { rows } = await pool().query<{
    department: string | null;
    municipality: string | null;
    companies: string;
  }>(
    `SELECT department, locality AS municipality, count(DISTINCT place_id)::text AS companies
       FROM read_models.national_place
      WHERE publisher = 'SEPREC' AND status = 'PUBLISHED' AND NOT superseded AND NOT outside_country
      GROUP BY department, locality`,
  );
  const departments = new Map<string, number>();
  const municipalities = new Map<string, number>();
  for (const row of rows) {
    const companies = Number(row.companies);
    if (row.department)
      departments.set(row.department, (departments.get(row.department) ?? 0) + companies);
    if (row.municipality) {
      municipalities.set(row.municipality, (municipalities.get(row.municipality) ?? 0) + companies);
    }
  }
  const fuente =
    'SEPREC, directorio de empresas del tablero (los valores que acepta /api/v1/empresas)';
  const bundle = (counts: Map<string, number>): CatalogBundle => {
    // Aquí la grafía no se funde con otras: el filtro de empresas es de igualdad, y cada valor es el del dato.
    const index = buildCatalogIndex(
      [...counts].map(([value, weight]) => ({ value, weight })),
      plainKey,
    );
    return {
      index,
      fuente,
      rows: byWeight(
        [...index.groups.values()].map((group) => ({
          valor: group.canonical,
          empresas: group.weight,
        })),
        (row) => row.empresas,
      ),
    };
  };
  return { departamentos: bundle(departments), municipios: bundle(municipalities) };
}

const businessCatalogs = (): Promise<BusinessCatalogs> =>
  held('apiV1:catalogo:empresas', buildBusinessCatalogs);

/* ---------------------------------------------------------------- el acceso */

/** El catálogo `name` completo; un fallo de lectura se propaga (es el 503 de la ruta). */
export async function readCatalog(name: CatalogName): Promise<CatalogBundle> {
  switch (name) {
    case 'ciudades':
    case 'familias':
      return (await placeCatalogs())[name];
    case 'tonos':
    case 'temas':
    case 'regiones':
    case 'medios':
    case 'terminos':
      return (await pressCatalogs())[name];
    case 'departamentos':
    case 'municipios':
      return (await businessCatalogs())[name];
  }
}

/**
 * El índice del catálogo `name` para validar un filtro. Si no se pudo leer
 * devuelve un índice vacío —que no rechaza nada— y lo deja en el registro.
 */
export async function catalogIndex(name: CatalogName): Promise<CatalogIndex> {
  try {
    return (await readCatalog(name)).index;
  } catch (error) {
    // El mensaje de una base caída puede llevar el host; va al registro, no a quien llama.
    console.warn(
      `[observatorio] api-v1 catálogo «${name}» ilegible; el filtro no se valida`,
      error,
    );
    return EMPTY_INDEX;
  }
}
