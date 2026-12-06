/**
 * Los catálogos de valores de `/api/v1`: qué ciudades, familias, tonos, temas,
 * regiones, medios, términos, departamentos y municipios existen de verdad, y
 * cómo se resuelve lo que escribe quien llama contra ellos.
 *
 * Puro —sin `server-only`, sin base, sin importar valores de otros módulos—
 * para probarlo con `node --test`. Lo que lee los catálogos de la base y los
 * sostiene en memoria vive en `catalogos.ts`.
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
}

/** Sin mayúsculas, tildes, signos ni espacios repetidos: la clave con que se comparan los valores. */
export function plainKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, ' ')
    .trim();
}

/**
 * Las grafías de una ciudad que no son otra mayúscula o tilde de la misma:
 * «Santa Cruz» (el departamento, que el dato también usa como localidad) es
 * Santa Cruz de la Sierra. Es la única equivalencia que se declara; cualquier
 * otra necesita su propia medición, no una suposición.
 */
export const CITY_ALIASES: Readonly<Record<string, string>> = {
  'santa cruz': 'santa cruz de la sierra',
};

/** La clave de una ciudad: «Municipio Santa Cruz de la Sierra» y «Santa Cruz» son «santa cruz de la sierra». */
export function cityKey(text: string): string {
  const key = plainKey(text).replace(/^municipio( de)? /u, '');
  return CITY_ALIASES[key] ?? key;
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
  return { groups, lookup, canonicalOf, normalize };
}

/** Distancia de edición entre dos claves cortas. */
function distance(left: string, right: string): number {
  if (left === right) return 0;
  let previous = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (let i = 1; i <= left.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      row[j] = Math.min(
        (previous[j] ?? 0) + 1,
        (row[j - 1] ?? 0) + 1,
        (previous[j - 1] ?? 0) + cost,
      );
    }
    previous = row;
  }
  return previous[right.length] ?? Math.max(left.length, right.length);
}

/**
 * Hasta `max` valores canónicos que se parecen a lo escrito: los que lo
 * contienen o están contenidos en él, y los que difieren en pocas letras
 * («farmacias» y «FARMACIA»). Primero los más cercanos; a igual cercanía, los
 * que más filas tienen.
 */
export function suggestValues(index: CatalogIndex, input: string, max = 3): string[] {
  const key = index.normalize(input.slice(0, 80));
  if (key === '') return [];
  const found: Array<{ canonical: string; score: number; weight: number }> = [];
  for (const [candidate, group] of index.lookup) {
    const gap = distance(key, candidate);
    const reach = Math.max(2, Math.floor(Math.max(key.length, candidate.length) * 0.3));
    const near =
      key.length >= 3 &&
      candidate.length >= 3 &&
      (candidate.includes(key) || key.includes(candidate));
    if (gap > reach && !near) continue;
    found.push({
      canonical: group.canonical,
      score: near ? Math.min(gap, 1.5) : gap,
      weight: group.weight,
    });
  }
  found.sort((left, right) => left.score - right.score || right.weight - left.weight);
  return [...new Set(found.map((one) => one.canonical))].slice(0, max);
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
    const group = index.lookup.get(index.normalize(value));
    if (!group) {
      return {
        ok: false,
        rule: unknownValueRule(value, what, listing, suggestValues(index, value)),
      };
    }
    picked.set(group.key, group);
  }
  return {
    ok: true,
    canonical: [...picked.values()].map((group) => group.canonical),
    variants: [...new Set([...picked.values()].flatMap((group) => group.variants))],
  };
}

/**
 * Un solo valor opcional (el departamento o el municipio de las empresas): vacío
 * es «sin filtro»; lo demás, la grafía canónica.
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
