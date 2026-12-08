/**
 * Las tasas de rendimiento de la Bolsa Boliviana de Valores, listas para dibujar.
 *
 * Una tasa sólo significa algo junto a cinco cosas: la rueda, la moneda, la
 * operación, quién emitió el papel y a qué plazo. Por eso aquí no se promedia
 * nada: se filtra, y cada línea es un emisor con su instrumento. Las filas sin
 * emisor son las que la propia bolsa publica por instrumento para todo el
 * mercado, y se ofrecen aparte para no contarlas dos veces.
 *
 * Puro —sin React ni base— para probarlo con `node --test`.
 */

export interface YieldRow {
  /** La rueda, `AAAA-MM-DD`. */
  date: string;
  currency: string;
  operation: string;
  instrument: string;
  /** `null` en las filas que la bolsa publica por instrumento, sin emisor. */
  issuer: string | null;
  /** El plazo como lo encabeza la bolsa: «271-360», «1081-Más». */
  tenor: string;
  tenorFrom: number;
  /** Tasa anual en por ciento. */
  value: number;
}

/** El Tesoro emite la deuda; el Banco Central, el papel de regulación. */
export const STATE_ISSUERS: readonly string[] = ['TGN', 'BCB'];

export const STATE = 'ESTADO';
export const MARKET = 'MERCADO';
export const ALL = 'TODOS';

/** Los nombres que la propia página de la bolsa da a sus códigos; lo demás se deja en código. */
const INSTRUMENTS: Readonly<Record<string, string>> = {
  BBB: 'Bonos bancarios bursátiles',
  BLP: 'Bonos de largo plazo',
  BTS: 'Bonos del Tesoro',
  DPF: 'Depósitos a plazo fijo',
  PGB: 'Pagarés bursátiles',
  VTD: 'Valores de contenido crediticio',
};

const ISSUERS: Readonly<Record<string, string>> = {
  BCB: 'Banco Central de Bolivia',
  BGA: 'Banco Ganadero',
  BME: 'Banco Mercantil Santa Cruz',
  BNB: 'Banco Nacional de Bolivia',
  BSO: 'BancoSol',
  BTB: 'Banco de Crédito de Bolivia',
  BUN: 'Banco Unión',
  FCZ: 'Farmacia Chávez',
  FIE: 'Banco FIE',
  GYE: 'Gas & Electricidad',
  NIB: 'Nibol',
  NUT: 'Nutrioil',
  TGN: 'Tesoro General de la Nación',
  TYS: 'Toyosa',
};

export const CURRENCIES: Readonly<Record<string, string>> = {
  BOB: 'Bolivianos',
  USD: 'Dólares',
  UFV: 'UFV (unidad de fomento de vivienda)',
};

export const OPERATIONS: Readonly<Record<string, string>> = {
  COMPRAVENTA: 'Compraventa',
  REPORTO: 'Reporto',
};

export const instrumentName = (code: string): string =>
  INSTRUMENTS[code] ? `${INSTRUMENTS[code]} (${code})` : code;

export const issuerName = (code: string): string =>
  ISSUERS[code] ? `${ISSUERS[code]} (${code})` : code;

export const tenorLabel = (tenor: string): string =>
  tenor.endsWith('-Más') ? `${tenor.slice(0, -4)} y más` : tenor;

export interface Selection {
  date: string;
  currency: string;
  operation: string;
  issuer: string;
  instrument: string;
}

type Dimension = keyof Selection;

function accepts(row: YieldRow, dimension: Dimension, wanted: string): boolean {
  if (dimension === 'issuer') {
    if (wanted === MARKET) return row.issuer === null;
    if (wanted === STATE) return row.issuer !== null && STATE_ISSUERS.includes(row.issuer);
    return row.issuer === wanted;
  }
  if (dimension === 'instrument') return wanted === ALL || row.instrument === wanted;
  return row[dimension] === wanted;
}

export function filterRows(rows: readonly YieldRow[], selection: Partial<Selection>): YieldRow[] {
  const wanted = Object.entries(selection) as [Dimension, string][];
  return rows.filter((row) => wanted.every(([key, value]) => accepts(row, key, value)));
}

const unique = (values: readonly string[]): string[] => [...new Set(values)].sort();

export interface Resolved {
  selection: Selection;
  dates: string[];
  currencies: string[];
  operations: string[];
  /** Incluye `ESTADO` y `MERCADO` cuando hay filas para ellos. */
  issuers: string[];
  instruments: string[];
}

/**
 * Los filtros cruzados: cada lista se arma con lo que dejan las anteriores, y una
 * elección que ya no existe (dólares en una rueda sin dólares) cae a la primera
 * disponible en vez de dejar el panel en blanco.
 */
export function resolve(rows: readonly YieldRow[], asked: Partial<Selection>): Resolved {
  const pick = (value: string | undefined, options: readonly string[], fallback: string): string =>
    value !== undefined && options.includes(value) ? value : fallback;

  const dates = unique(rows.map((row) => row.date)).reverse();
  const date = pick(asked.date, dates, dates[0] ?? '');
  const ofDate = filterRows(rows, { date });

  const currencies = unique(ofDate.map((row) => row.currency));
  const currency = pick(
    asked.currency,
    currencies,
    currencies.includes('BOB') ? 'BOB' : (currencies[0] ?? ''),
  );
  const ofCurrency = filterRows(ofDate, { currency });

  const operations = unique(ofCurrency.map((row) => row.operation));
  const operation = pick(asked.operation, operations, operations[0] ?? '');
  const ofOperation = filterRows(ofCurrency, { operation });

  const groups = [STATE, MARKET].filter((group) =>
    ofOperation.some((row) => accepts(row, 'issuer', group)),
  );
  const own = unique(ofOperation.flatMap((row) => (row.issuer ? [row.issuer] : [])));
  const issuers = [...groups, ...own];
  const issuer = pick(asked.issuer, issuers, issuers[0] ?? STATE);
  const ofIssuer = filterRows(ofOperation, { issuer });

  const instruments = unique(ofIssuer.map((row) => row.instrument));
  const instrument = pick(asked.instrument, [ALL, ...instruments], ALL);

  return {
    selection: { date, currency, operation, issuer, instrument },
    dates,
    currencies,
    operations,
    issuers,
    instruments,
  };
}

export const seriesKey = (row: Pick<YieldRow, 'issuer' | 'instrument'>): string =>
  `${row.issuer ?? ''}|${row.instrument}`;

export const seriesLabel = (row: Pick<YieldRow, 'issuer' | 'instrument'>): string =>
  row.issuer ? `${row.issuer} · ${instrumentName(row.instrument)}` : instrumentName(row.instrument);

export interface Series {
  key: string;
  label: string;
  points: number;
}

/** Las líneas presentes en unas filas, el Estado primero y luego la que más cotiza. */
export function seriesOf(rows: readonly YieldRow[]): Series[] {
  const found = new Map<string, Series & { state: boolean }>();
  for (const row of rows) {
    const key = seriesKey(row);
    const series = found.get(key) ?? {
      key,
      label: seriesLabel(row),
      points: 0,
      state: row.issuer !== null && STATE_ISSUERS.includes(row.issuer),
    };
    series.points += 1;
    found.set(key, series);
  }
  return [...found.values()]
    .sort(
      (left, right) =>
        Number(right.state) - Number(left.state) ||
        right.points - left.points ||
        left.label.localeCompare(right.label, 'es'),
    )
    .map(({ key, label, points }) => ({ key, label, points }));
}

export interface CurvePoint {
  tenor: string;
  [series: string]: string | number | null;
}

/** La curva de una rueda: un renglón por plazo, una columna por línea. */
export function curveOf(rows: readonly YieldRow[], series: readonly Series[]): CurvePoint[] {
  const tenors = new Map<string, number>();
  for (const row of rows) tenors.set(row.tenor, row.tenorFrom);
  return [...tenors.entries()]
    .sort((left, right) => left[1] - right[1])
    .map(([tenor]) => {
      const point: CurvePoint = { tenor: tenorLabel(tenor) };
      for (const one of series) {
        point[one.key] =
          rows.find((row) => row.tenor === tenor && seriesKey(row) === one.key)?.value ?? null;
      }
      return point;
    });
}

/** Los plazos que existen en unas filas, de corto a largo, y el más cotizado. */
export function tenorsOf(rows: readonly YieldRow[]): { all: string[]; busiest: string } {
  const seen = new Map<string, { from: number; count: number }>();
  for (const row of rows) {
    const one = seen.get(row.tenor) ?? { from: row.tenorFrom, count: 0 };
    one.count += 1;
    seen.set(row.tenor, one);
  }
  const ordered = [...seen.entries()].sort((left, right) => left[1].from - right[1].from);
  const busiest = [...ordered].sort((left, right) => right[1].count - left[1].count)[0]?.[0] ?? '';
  return { all: ordered.map(([tenor]) => tenor), busiest };
}

export interface HistoryPoint {
  date: string;
  [series: string]: string | number | null;
}

const DAY = 86_400_000;
/** Más que cualquier puente: por encima de esto faltan ruedas, no es un feriado. */
const GAP_DAYS = 10;

/**
 * Las ruedas en el tiempo. Donde faltan ruedas se mete un renglón vacío al día
 * siguiente de la última, para que la línea se corte: unir dos fechas lejanas
 * afirmaría tasas que nadie recogió.
 */
export function historyOf(
  rows: readonly YieldRow[],
  dates: readonly string[],
  series: readonly Series[],
): { points: HistoryPoint[]; gaps: { from: string; to: string }[] } {
  const ordered = [...dates].sort();
  const points: HistoryPoint[] = [];
  const gaps: { from: string; to: string }[] = [];
  ordered.forEach((date, index) => {
    const previous = ordered[index - 1];
    if (previous && (Date.parse(date) - Date.parse(previous)) / DAY > GAP_DAYS) {
      gaps.push({ from: previous, to: date });
      const hole: HistoryPoint = {
        date: new Date(Date.parse(previous) + DAY).toISOString().slice(0, 10),
      };
      for (const one of series) hole[one.key] = null;
      points.push(hole);
    }
    const point: HistoryPoint = { date };
    for (const one of series) {
      point[one.key] =
        rows.find((row) => row.date === date && seriesKey(row) === one.key)?.value ?? null;
    }
    points.push(point);
  });
  return { points, gaps };
}
