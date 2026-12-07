/**
 * Los catálogos de valores de `/api/v1`: qué ciudades, familias, tonos, temas,
 * regiones, medios, términos, departamentos y municipios existen de verdad, y
 * cómo se resuelve lo que escribe quien llama contra ellos.
 *
 * Puro —sin `server-only`, sin base, sin importar valores de otros módulos—
 * para probarlo con `node --test`. La lectura de los catálogos y su sostén en
 * memoria están aquí también (`createCatalogs`), con las lecturas y `held`
 * inyectados; `catalogos.ts` solo les conecta la base y `held` de verdad.
 *
 * Por qué existe: un filtro con un valor que no está en los datos daba un 200
 * vacío, y el 200 vacío cuenta una consulta. «familia=Farmacias» (la familia
 * real es FARMACIA) devolvía un archivo sin filas y sin una palabra de por qué.
 * Ahora un valor desconocido es un 400 con las dos o tres grafías más cercanas.
 *
 * La resolución no distingue mayúsculas, tildes ni signos («farmacia» es
 * «FARMACIA», «cochabamba» es «Cochabamba») y siempre vuelve a la grafía
 * canónica, la que más filas tiene. Las grafías que el dato trae para una misma
 * ciudad se agrupan: pedir cualquiera de ellas lee todas, y cada lugar sale una
 * sola vez, con la grafía canónica.
 */

/** Los catálogos que publica `GET /api/v1/catalogos/{nombre}`. */
export const CATALOG_NAMES = [
  'ciudades',
  'familias',
  'tonos',
  'temas',
  'regiones',
  'medios',
  'terminos',
  'departamentos',
  'municipios',
] as const;
export type CatalogName = (typeof CATALOG_NAMES)[number];

/** Qué filtro valida cada catálogo y qué columnas trae: las filas de `GET /api/v1/catalogos`. */
export const CATALOG_ROWS: Readonly<
  Record<CatalogName, { ruta: string; filtro: string; columnas: string }>
> = {
  ciudades: { ruta: '/api/v1/lugares', filtro: 'ciudad', columnas: 'valor, lugares, variantes' },
  familias: { ruta: '/api/v1/lugares', filtro: 'familia', columnas: 'valor, grupo, lugares, ciudades' },
  tonos: { ruta: '/api/v1/prensa', filtro: 'tono', columnas: 'valor, notas' },
  temas: { ruta: '/api/v1/prensa', filtro: 'tema', columnas: 'valor, notas' },
  regiones: { ruta: '/api/v1/prensa', filtro: 'region', columnas: 'valor, notas' },
  medios: { ruta: '/api/v1/prensa', filtro: 'medio', columnas: 'valor, notas' },
  terminos: { ruta: '/api/v1/prensa', filtro: 'termino', columnas: 'valor, nombre, familia, notas' },
  departamentos: { ruta: '/api/v1/empresas', filtro: 'departamento', columnas: 'valor, empresas' },
  municipios: { ruta: '/api/v1/empresas', filtro: 'municipio', columnas: 'valor, empresas' },
};

/** Un valor del dato tal como está escrito y cuántas filas tiene. */
export interface CatalogEntry {
  value: string;
  weight: number;
}

/** Las grafías de un mismo valor, con la canónica (la de más peso) a la cabeza. */
export interface CatalogGroup {
  key: string;
  canonical: string;
  /** Todas las grafías del dato, la canónica incluida. */
  variants: string[];
  weight: number;
}

export interface CatalogIndex {
  /** Los grupos por su clave normalizada. */
  groups: ReadonlyMap<string, CatalogGroup>;
  /** Clave normalizada (o sinónimo) → grupo. */
  lookup: ReadonlyMap<string, CatalogGroup>;
  /** Cada grafía exacta del dato → la canónica. */
  canonicalOf: ReadonlyMap<string, string>;
  normalize: (text: string) => string;
  /**
   * Con qué se busca cuando la clave exacta no existe (y con qué se comparan las
   * sugerencias): `normalize` salvo que el catálogo no pliega grafías (ver
   * `buildCatalogIndex`, opción `loose`).
   */
  searchKey: (text: string) => string;
  /** Clave de búsqueda → los grupos que la comparten (casi siempre uno). */
  search: ReadonlyMap<string, readonly CatalogGroup[]>;
  /** `true` si `normalize` no pliega mayúsculas/tildes y `search` hace de segunda vía. */
  loose: boolean;
}

/**
 * Sin mayúsculas, tildes, signos ni espacios repetidos: la clave con que se comparan los valores.
 *
 * Los signos cuentan como separador, así que «A_B», «A-B» y «A B» son una sola
 * clave y se funden en un grupo: es lo buscado para las familias y las ciudades,
 * cuyos filtros leen TODAS las grafías del grupo (`variants`), de modo que
 * fundirlas no pierde filas. Un valor hecho solo de signos («-», «?») no tiene
 * letras ni dígitos que comparar: su clave es el propio texto en minúsculas, y
 * no queda fuera del catálogo (un valor que el dato trae es un valor que existe).
 * Una clave así nunca choca con otra: las demás solo llevan `a-z`, `0-9` y espacios.
 */
export function plainKey(text: string): string {
  const key = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim();
  return key === '' ? text.trim().toLowerCase() : key;
}

/**
 * PENDIENTE DE MEDIR contra Postgres (no se pudo en esta entrega).
 *
 * «Santa Cruz» es el departamento, que el dato también usa como localidad
 * (27 filas con esa grafía exacta, medido el 2026-12-06 en /api/familias).
 * Tratarlo como Santa Cruz de la Sierra hace que `ciudad=Santa Cruz` pase de
 * 27 filas a ~54.000 (53.962 entre las cinco grafías), que es cerca del techo de
 * lectura (`EXPORT_PLACE_LIMIT` = 60.000: queda un margen de ~6.000, y cualquier
 * ciudad más pedida junto a ella la truncaría). Es un cambio de significado de
 * una consulta que antes devolvía 27 filas; falta medir cuántas de las 27 son
 * de verdad la ciudad y si la lectura de 54.000 filas cabe en el plazo de la API.
 *
 * DECISIÓN (mientras no se mida contra Postgres): el alias está APAGADO.
 * «Santa Cruz» es una grafía propia (27 filas, como antes de esta API) y no se
 * funde con «Santa Cruz de la Sierra». Encenderlo es cambiar esta constante a
 * `true` DESPUÉS de medir: (1) que `ciudad=Santa Cruz` (~54.000 filas) cabe en
 * el plazo de 25 s de un pedido, porque cada página de un plan sin tope relee
 * esas filas sin caché; (2) que no se trunca junto a otra ciudad grande
 * («Santa Cruz,La Paz» pasaría de `EXPORT_PLACE_LIMIT` y `ORDER BY city`
 * recortaría el final de Santa Cruz); (3) cuántas de las 27 filas son de verdad
 * la ciudad. La lógica del alias sigue escrita y probada (`makeCityKey`,
 * `buildPlaceCatalogs(rows, aliases)`), de modo que encenderlo no toca nada más.
 */
export const MERGE_SANTA_CRUZ_DEPARTMENT = false;

/**
 * Las grafías de una ciudad que no son otra mayúscula o tilde de la misma.
 * Es la única equivalencia que se declara; cualquier otra necesita su propia
 * medición, no una suposición.
 */
export const CITY_ALIASES: Readonly<Record<string, string>> = MERGE_SANTA_CRUZ_DEPARTMENT
  ? { 'santa cruz': 'santa cruz de la sierra' }
  : {};

/** La clave de una ciudad bajo unos alias: con el de Santa Cruz, «Santa Cruz» y «Municipio Santa Cruz de la Sierra» son «santa cruz de la sierra». */
export function makeCityKey(aliases: Readonly<Record<string, string>>): (text: string) => string {
  return (text) => {
    const key = plainKey(text).replace(/^municipio( de)? /u, '');
    return aliases[key] ?? key;
  };
}

/** La clave de una ciudad con los alias vigentes (`CITY_ALIASES`). */
export const cityKey: (text: string) => string = makeCityKey(CITY_ALIASES);

/**
 * La clave de un valor que NO se pliega: solo espacios. Para los filtros que la
 * base compara por igualdad (departamento y municipio de empresas): leer
 * «Potosí» no lee «POTOSI», así que fundirlos en un grupo perdía filas en
 * silencio. Cada grafía del dato es su propio valor.
 */
export function exactKey(text: string): string {
  // Identidad: «La Paz», «La Paz » y «La  Paz» son tres valores. Plegar los
  // espacios los fundía en un grupo cuyo valor canónico era el único que leía el
  // filtro de empresas (`department = $n`), y las filas de las otras grafías se
  // perdían. Un valor en blanco no es un valor. Una grafía con espacios en los
  // bordes sale en el catálogo, pero no se puede pedir (los parámetros se
  // recortan): sus filas no son alcanzables por esta API hasta que el filtro lea
  // `= ANY(grafías)`; es una limitación, no una pérdida silenciosa.
  return text.trim() === '' ? '' : text;
}

/**
 * Agrupa las grafías de los valores bajo `normalize` y deja a la de más peso
 * como canónica (a igual peso, la que se ordena primero, para que sea estable).
 * `synonyms` suma claves de búsqueda a un valor sin que se vuelvan otro valor:
 * el nombre largo de un término vigilado, por ejemplo.
 */
export function buildCatalogIndex(
  entries: ReadonlyArray<CatalogEntry>,
  normalize: (text: string) => string = plainKey,
  synonyms: ReadonlyArray<readonly [synonym: string, value: string]> = [],
  /**
   * Segunda vía para los catálogos que no pliegan (`normalize` = `exactKey`):
   * lo escrito sin la grafía exacta se busca por esta clave. Si la coincidencia
   * es una sola grafía, se usa; si son varias («Potosi» y «POTOSI»), es
   * ambigua y el 400 pide la grafía tal cual figura en el catálogo.
   */
  loose?: (text: string) => string,
): CatalogIndex {
  const draft = new Map<string, CatalogEntry[]>();
  for (const entry of entries) {
    const key = normalize(entry.value);
    if (key === '') continue;
    const list = draft.get(key);
    if (list) list.push(entry);
    else draft.set(key, [entry]);
  }
  const groups = new Map<string, CatalogGroup>();
  const canonicalOf = new Map<string, string>();
  for (const [key, list] of draft) {
    const sorted = [...list].sort(
      (left, right) =>
        right.weight - left.weight ||
        (left.value < right.value ? -1 : left.value > right.value ? 1 : 0),
    );
    const canonical = sorted[0]?.value ?? '';
    const variants = sorted.map((entry) => entry.value);
    groups.set(key, {
      key,
      canonical,
      variants,
      weight: sorted.reduce((sum, entry) => sum + entry.weight, 0),
    });
    for (const variant of variants) canonicalOf.set(variant, canonical);
  }
  const lookup = new Map<string, CatalogGroup>(groups);
  const byValue = new Map<string, CatalogGroup>();
  for (const group of groups.values())
    for (const variant of group.variants) byValue.set(variant, group);
  for (const [synonym, value] of synonyms) {
    const group = byValue.get(value);
    const key = normalize(synonym);
    if (group && key !== '' && !lookup.has(key)) lookup.set(key, group);
  }
  const searchKey = loose ?? normalize;
  const search = new Map<string, CatalogGroup[]>();
  for (const [key, group] of lookup) {
    const at = loose ? loose(key) : key;
    const list = search.get(at);
    if (!list) search.set(at, [group]);
    else if (!list.includes(group)) list.push(group);
  }
  return { groups, lookup, canonicalOf, normalize, searchKey, search, loose: loose !== undefined };
}

/**
 * Distancia de edición entre dos claves, acotada: si pasa de `limit` devuelve
 * `limit + 1` sin terminar. Descarta por diferencia de largo (la distancia no
 * puede ser menor que ella), calcula solo la banda de ±`limit` alrededor de la
 * diagonal (fuera de ella ya pasa del tope) y corta en cuanto toda la banda de
 * una fila pasa de `limit`.
 */
let bufferA = new Int32Array(128);
let bufferB = new Int32Array(128);

export function boundedDistance(left: string, right: string, limit: number): number {
  if (left === right) return 0;
  const over = limit + 1;
  const m = left.length;
  const n = right.length;
  if (Math.abs(m - n) > limit) return over;
  if (m === 0 || n === 0) return Math.max(m, n);
  // Dos filas reutilizadas entre llamadas: esto corre por cada candidato de cada 400.
  if (bufferA.length < n + 2) {
    bufferA = new Int32Array(n + 2);
    bufferB = new Int32Array(n + 2);
  }
  let previous = bufferA;
  let row = bufferB;
  for (let at = 0; at <= n; at += 1) previous[at] = at <= limit ? at : over;
  for (let i = 1; i <= m; i += 1) {
    const from = Math.max(1, i - limit);
    const to = Math.min(n, i + limit);
    row[from - 1] = from === 1 ? Math.min(i, over) : over;
    let lowest = from === 1 ? (row[0] ?? over) : over;
    const letter = left.charCodeAt(i - 1);
    for (let j = from; j <= to; j += 1) {
      const diagonal = (previous[j - 1] ?? over) + (letter === right.charCodeAt(j - 1) ? 0 : 1);
      const above = (previous[j] ?? over) + 1;
      const side = (row[j - 1] ?? over) + 1;
      let here = diagonal < above ? diagonal : above;
      if (side < here) here = side;
      if (here > over) here = over;
      row[j] = here;
      if (here < lowest) lowest = here;
    }
    if (to + 1 <= n) row[to + 1] = over;
    if (lowest > limit) return over;
    const swap = previous;
    previous = row;
    row = swap;
  }
  return Math.min(previous[n] ?? over, over);
}

/** Las últimas sugerencias por índice: el mismo error de tipeo no se recalcula. */
const SUGGESTION_CACHE_SIZE = 64;
const suggestionCache = new WeakMap<CatalogIndex, Map<string, string[]>>();

/**
 * Hasta `max` valores canónicos que se parecen a lo escrito: los que lo
 * contienen o están contenidos en él, y los que difieren en pocas letras
 * («farmacias» y «FARMACIA»). Primero los más cercanos; a igual cercanía, los
 * que más filas tienen.
 *
 * Cada 400 de valor desconocido recorre todo el catálogo, y es CPU síncrona del
 * proceso: por eso la distancia está acotada (`boundedDistance`) y el resultado
 * se recuerda (64 por índice, el más viejo sale primero).
 */
export function suggestValues(index: CatalogIndex, input: string, max = 3): string[] {
  const key = index.searchKey(input.slice(0, 80));
  if (key === '') return [];
  let cache = suggestionCache.get(index);
  if (!cache) {
    cache = new Map();
    suggestionCache.set(index, cache);
  }
  const cacheKey = `${max}|${key}`;
  const remembered = cache.get(cacheKey);
  if (remembered) {
    cache.delete(cacheKey);
    cache.set(cacheKey, remembered);
    return [...remembered];
  }
  const found: Array<{ canonical: string; score: number; weight: number }> = [];
  for (const [candidate, groups] of index.search) {
    const reach = Math.max(2, Math.floor(Math.max(key.length, candidate.length) * 0.3));
    const near =
      key.length >= 3 &&
      candidate.length >= 3 &&
      (candidate.includes(key) || key.includes(candidate));
    if (!near && Math.abs(key.length - candidate.length) > reach) continue;
    // Lo contenido solo distingue 0, 1 y «2 o más» (`Math.min(gap, 1.5)`): con tope 2 basta.
    const gap = boundedDistance(key, candidate, near ? 2 : reach);
    if (gap > reach && !near) continue;
    for (const group of groups) {
      found.push({
        canonical: group.canonical,
        score: near ? Math.min(gap, 1.5) : gap,
        weight: group.weight,
      });
    }
  }
  found.sort((left, right) => left.score - right.score || right.weight - left.weight);
  const result = [...new Set(found.map((one) => one.canonical))].slice(0, max);
  cache.set(cacheKey, result);
  if (cache.size > SUGGESTION_CACHE_SIZE) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return [...result];
}

/** Lo que dicen los valores pedidos una vez resueltos contra un catálogo. */
export type Resolution =
  | {
      ok: true;
      /** Un valor por cada grupo pedido, en la grafía canónica y sin repetidos. */
      canonical: string[];
      /** Todas las grafías del dato que hay que leer, sin repetidos. */
      variants: string[];
    }
  | {
      ok: false;
      /** La frase del 400, sin punto final (la completa `BadParam.invalid`). */
      rule: string;
    };

/** ««Farmacias» no es una familia conocida (¿quisiste decir «FARMACIA»?); la lista está en /api/v1/catalogos/familias». */
export function unknownValueRule(
  value: string,
  what: string,
  listing: string,
  suggestions: readonly string[],
): string {
  const quoted = suggestions.map((one) => `«${one}»`);
  const hint =
    quoted.length === 0
      ? ''
      : ` (¿quisiste decir ${quoted.length === 1 ? quoted[0] : `${quoted.slice(0, -1).join(', ')} o ${quoted[quoted.length - 1]}`}?)`;
  return `«${value.slice(0, 40)}» no es ${what}${hint}; los valores válidos están en ${listing}`;
}

/** Lo que lleva un valor pedido a un grupo: uno, varios (ambiguo) o ninguno. */
function findGroups(index: CatalogIndex, value: string): readonly CatalogGroup[] {
  const exact = index.lookup.get(index.normalize(value));
  if (exact) return [exact];
  return index.loose ? (index.search.get(index.searchKey(value)) ?? []) : [];
}

/**
 * Cada valor pedido contra el catálogo: su grafía canónica y todas las grafías
 * del dato que le corresponden, o la frase del primer valor que no existe.
 *
 * Un catálogo vacío —la lectura falló o aún no hay datos— no se usa para
 * rechazar nada: sin lista no se sabe qué es válido, y un 400 inventado sería
 * peor que el 200 vacío de antes. Los valores pasan tal cual.
 */
export function resolveValues(
  index: CatalogIndex,
  values: readonly string[],
  what: string,
  listing: string,
): Resolution {
  if (index.groups.size === 0) return { ok: true, canonical: [...values], variants: [...values] };
  const picked = new Map<string, CatalogGroup>();
  for (const value of values) {
    const found = findGroups(index, value);
    if (found.length === 0) {
      return {
        ok: false,
        rule: unknownValueRule(value, what, listing, suggestValues(index, value)),
      };
    }
    if (found.length > 1) {
      const spellings = found.map((group) => `«${group.canonical}»`).join(', ');
      return {
        ok: false,
        rule: `«${value.slice(0, 40)}» coincide con varias grafías del dato (${spellings}); escribe una tal cual figura en ${listing}`,
      };
    }
    const [group] = found;
    if (group) picked.set(group.key, group);
  }
  return {
    ok: true,
    canonical: [...picked.values()].map((group) => group.canonical),
    variants: [...new Set([...picked.values()].flatMap((group) => group.variants))],
  };
}

/**
 * El aviso para una ciudad pedida que es el comienzo del nombre de otra grafía
 * MUCHO mayor del dato: «Santa Cruz» (27 filas, el departamento usado como
 * localidad) frente a «Santa Cruz de la Sierra» (la ciudad, ~54.000) mientras el
 * alias está apagado (`MERGE_SANTA_CRUZ_DEPARTMENT`). Sin él, quien pide la
 * ciudad con ese nombre corto recibe 27 filas y un 200 que parece completo.
 *
 * Es un texto para un encabezado HTTP (`X-Aviso-Ciudad`): una línea, ASCII y sin
 * saltos, porque un valor de encabezado con otros caracteres no es válido.
 * `null` si ninguna ciudad pedida lo necesita (y siempre con el alias encendido,
 * que las funde en un solo grupo).
 */
export function largerSpellingNotice(index: CatalogIndex, values: readonly string[]): string | null {
  const notices: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const found = findGroups(index, value);
    const [group] = found;
    if (found.length !== 1 || !group || seen.has(group.key)) continue;
    seen.add(group.key);
    let larger: CatalogGroup | undefined;
    for (const other of index.groups.values()) {
      if (other.key.startsWith(`${group.key} `) && other.weight > group.weight && (!larger || other.weight > larger.weight)) {
        larger = other;
      }
    }
    if (larger) {
      notices.push(
        `"${group.canonical}" trae ${group.weight} lugares y NO incluye "${larger.canonical}" (${larger.weight} lugares), que es otra grafia del dato; para esa ciudad pida ciudad=${larger.canonical}`,
      );
    }
  }
  if (notices.length === 0) return null;
  return headerText(notices.join(' | ')).slice(0, 400);
}

/** Un texto apto para el valor de un encabezado: sin tildes y solo con ASCII imprimible. */
function headerText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/gu, '')
    .replace(/[^ -~]/gu, '?');
}

/**
 * Un solo valor opcional (el departamento o el municipio de las empresas): vacío
 * es «sin filtro»; lo demás, la grafía exacta del dato.
 */
export function resolveOne(
  index: CatalogIndex,
  value: string,
  what: string,
  listing: string,
): { ok: true; value: string } | { ok: false; rule: string } {
  if (value === '') return { ok: true, value: '' };
  const resolved = resolveValues(index, [value], what, listing);
  return resolved.ok ? { ok: true, value: resolved.canonical[0] ?? value } : resolved;
}

/**
 * Los valores de un filtro contra el catálogo que `load` lee, y SOLO si hay algo
 * que validar: sin filtro no se lee ni se espera el catálogo (una petición sin
 * `familia` no paga el catálogo de familias).
 */
export async function resolveFilter(
  load: () => Promise<CatalogIndex>,
  values: readonly string[],
  what: string,
  listing: string,
): Promise<Resolution> {
  if (values.length === 0) return { ok: true, canonical: [], variants: [] };
  return resolveValues(await load(), values, what, listing);
}

/** Lo mismo para un valor opcional único (`resolveOne`). */
export async function resolveOneFilter(
  load: () => Promise<CatalogIndex>,
  value: string,
  what: string,
  listing: string,
): Promise<{ ok: true; value: string } | { ok: false; rule: string }> {
  if (value === '') return { ok: true, value: '' };
  return resolveOne(await load(), value, what, listing);
}

/* ===================================================================== lectura
 *
 * De dónde salen los catálogos y cómo se sostienen. Vive aquí, y no en
 * `catalogos.ts`, para que las pruebas lo ejerzan con una base y un `held` de
 * mentira (`createCatalogs`); `catalogos.ts` solo le conecta los de verdad.
 */

/** Una fila de un catálogo publicado: valores simples, listos para JSON y CSV. */
export type CatalogRow = Record<string, string | number | boolean | null>;

export interface CatalogBundle {
  index: CatalogIndex;
  rows: CatalogRow[];
  fuente: string;
}

/** Lo que el catálogo de lugares necesita de una fila de `readPlaceFamilies`. */
export interface PlaceFamilyLike {
  city: string;
  entityGroup: string;
  entityFamily: string;
  places: number;
}

/** Lo que los catálogos de prensa necesitan de `readPressCube`. */
export interface PressCubeLike {
  tones: string[];
  topics: string[];
  regions: string[];
  outlets: string[];
  terms: Array<{ term: string; label: string; family: string }>;
  /** [año, tono, tema, región, medio, notas] */
  cells: number[][];
  /** [término, año, tono, tema, región, medio, notas] */
  termCells: number[][];
}

/** Una fila del `GROUP BY department, locality` del directorio de empresas. */
export interface BusinessCountRow {
  department: string | null;
  municipality: string | null;
  companies: string | number;
}

export interface CatalogSources {
  placeFamilies: () => Promise<PlaceFamilyLike[]>;
  pressCube: () => Promise<PressCubeLike>;
  businessCounts: () => Promise<BusinessCountRow[]>;
  /** `held` de `lib/hold.ts`: una lectura por clave, la promesa compartida, los fallos no se recuerdan. */
  hold: <T>(key: string, build: () => Promise<T>) => Promise<T>;
  /** Dónde queda dicho que un catálogo no se pudo leer (el mensaje puede llevar el host: al registro, no a quien llama). */
  warn?: (message: string, error: unknown) => void;
  /** El reloj, en milisegundos: solo para espaciar los avisos (las pruebas lo adelantan). */
  now?: () => number;
  /** Los alias de ciudad con que se arma el catálogo de lugares (por omisión `CITY_ALIASES`). */
  cityAliases?: Readonly<Record<string, string>>;
}

/**
 * Cada cuánto, como mucho, se avisa de que un catálogo no se pudo leer. Con la
 * base caída cada pedido con filtro pasa por `catalogIndex`: sin este espacio el
 * registro recibiría una línea (con el error de conexión) por pedido.
 */
export const CATALOG_WARN_EVERY_MS = 60_000;

/**
 * Un catálogo que salió vacío porque la lectura no encontró nada (tabla sin
 * permiso, vista sin crear: `readPlaceFamilies` devuelve `[]` en esos casos).
 * Es un fallo, no un catálogo vacío legítimo: se propaga para que `held` no lo
 * sostenga cinco minutos y para que `/catalogos/…` conteste 503 en vez de un
 * 200 vacío cobrado.
 */
export class CatalogUnreadable extends Error {
  constructor(what: string) {
    super(`el catálogo de ${what} salió vacío`);
    this.name = 'CatalogUnreadable';
  }
}

/** Ordena filas por peso descendente y valor ascendente: estable entre páginas. */
function byWeight<T extends { valor: string }>(rows: T[], weight: (row: T) => number): T[] {
  return rows.sort(
    (left, right) =>
      weight(right) - weight(left) ||
      (left.valor < right.valor ? -1 : left.valor > right.valor ? 1 : 0),
  );
}

/** «ECONOMICOS» no es un tema del dato sino el complemento del residuo `OTROS`; el filtro de prensa lo acepta siempre. */
export const ECONOMIC_TOPIC = 'ECONOMICOS';
export const RESIDUAL_TOPIC = 'OTROS';

/** Un índice sin valores: no rechaza nada (ver `resolveValues`). */
export const EMPTY_INDEX: CatalogIndex = buildCatalogIndex([]);

type PlaceCatalogs = { ciudades: CatalogBundle; familias: CatalogBundle };
type PressCatalogs = Record<'tonos' | 'temas' | 'regiones' | 'medios' | 'terminos', CatalogBundle>;
type BusinessCatalogs = Record<'departamentos' | 'municipios', CatalogBundle>;

export function buildPlaceCatalogs(
  families: readonly PlaceFamilyLike[],
  aliases: Readonly<Record<string, string>> = CITY_ALIASES,
): PlaceCatalogs {
  if (families.length === 0) throw new CatalogUnreadable('lugares');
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
  const cityIndex = buildCatalogIndex(
    [...cityWeights].map(([value, weight]) => ({ value, weight })),
    aliases === CITY_ALIASES ? cityKey : makeCityKey(aliases),
  );
  const familyIndex = buildCatalogIndex(
    [...familyStats].map(([value, stat]) => ({ value, weight: stat.places })),
    plainKey,
  );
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

export function buildPressCatalogs(cube: PressCubeLike): PressCatalogs {
  if (cube.cells.length === 0) throw new CatalogUnreadable('prensa');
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

  // El filtro de prensa acepta ECONOMICOS con o sin residuo en el dato (series.ts):
  // se lista siempre que haya temas; pesa todo menos el residuo (todo, si no hay).
  const topics = tally(2, cube.topics);
  if (topics.length > 0 && !topics.some((entry) => entry.value === ECONOMIC_TOPIC)) {
    const all = topics.reduce((sum, entry) => sum + entry.weight, 0);
    const residual = topics.find((entry) => entry.value === RESIDUAL_TOPIC)?.weight ?? 0;
    topics.push({ value: ECONOMIC_TOPIC, weight: all - residual });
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

export function buildBusinessCatalogs(rows: readonly BusinessCountRow[]): BusinessCatalogs {
  if (rows.length === 0) throw new CatalogUnreadable('empresas');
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
    // El filtro de empresas es de igualdad en la base (`department = $n`): las
    // grafías NO se funden —«Potosi» y «POTOSI» son dos valores—, o leer una
    // perdería en silencio las filas de la otra. Quien escribe sin acertar la
    // grafía exacta llega a ella por `plainKey` si es única (ver `loose`).
    const index = buildCatalogIndex(
      [...counts].map(([value, weight]) => ({ value, weight })),
      exactKey,
      [],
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

export interface Catalogs {
  /** El catálogo `name` completo; un fallo de lectura se propaga (es el 503 de la ruta). */
  readCatalog: (name: CatalogName) => Promise<CatalogBundle>;
  /**
   * El índice del catálogo `name` para validar un filtro. Si no se pudo leer
   * devuelve un índice vacío —que no rechaza nada— y lo deja en el registro.
   */
  catalogIndex: (name: CatalogName) => Promise<CatalogIndex>;
  /**
   * Lee los tres grupos de catálogos, uno tras otro, para que la primera
   * petición de la API no pague la lectura fría. Nunca lanza.
   */
  warmCatalogs: () => Promise<{ readable: CatalogName[]; unreadable: CatalogName[] }>;
}

export function createCatalogs(sources: CatalogSources): Catalogs {
  const warn = sources.warn ?? ((message, error) => console.warn(message, error));
  const now = sources.now ?? Date.now;
  const lastWarned = new Map<string, number>();
  /** `warn`, a lo más una vez por `CATALOG_WARN_EVERY_MS` y por catálogo. */
  const warnSparingly = (name: string, message: string, error: unknown): void => {
    const at = now();
    const before = lastWarned.get(name);
    if (before !== undefined && at - before < CATALOG_WARN_EVERY_MS) return;
    lastWarned.set(name, at);
    warn(message, error);
  };
  const places = (): Promise<PlaceCatalogs> =>
    sources.hold('apiV1:catalogo:lugares', async () =>
      buildPlaceCatalogs(await sources.placeFamilies(), sources.cityAliases),
    );
  const press = (): Promise<PressCatalogs> =>
    sources.hold('apiV1:catalogo:prensa', async () =>
      buildPressCatalogs(await sources.pressCube()),
    );
  const business = (): Promise<BusinessCatalogs> =>
    sources.hold('apiV1:catalogo:empresas', async () =>
      buildBusinessCatalogs(await sources.businessCounts()),
    );

  async function readCatalog(name: CatalogName): Promise<CatalogBundle> {
    switch (name) {
      case 'ciudades':
      case 'familias':
        return (await places())[name];
      case 'tonos':
      case 'temas':
      case 'regiones':
      case 'medios':
      case 'terminos':
        return (await press())[name];
      case 'departamentos':
      case 'municipios':
        return (await business())[name];
    }
  }

  async function catalogIndex(name: CatalogName): Promise<CatalogIndex> {
    try {
      return (await readCatalog(name)).index;
    } catch (error) {
      warnSparingly(
        name,
        `[observatorio] api-v1 catálogo «${name}» ilegible; el filtro no se valida`,
        error,
      );
      return EMPTY_INDEX;
    }
  }

  async function warmCatalogs() {
    const readable: CatalogName[] = [];
    const unreadable: CatalogName[] = [];
    for (const name of ['ciudades', 'tonos', 'departamentos'] as const) {
      try {
        await readCatalog(name);
        readable.push(name);
      } catch (error) {
        unreadable.push(name);
        warn(`[observatorio] api-v1 calentamiento del catálogo «${name}» falló`, error);
      }
    }
    return { readable, unreadable };
  }

  return { readCatalog, catalogIndex, warmCatalogs };
}
