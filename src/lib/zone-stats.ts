/**
 * La estadística de un tramo elegido en un gráfico diario.
 *
 * Las descriptivas base son las de `macro-stats` —una sola definición de media, cuartil o
 * curtosis en todo el tablero—; aquí se añade lo que solo tiene sentido sobre un tramo de
 * cotizaciones diarias: percentiles de cola, distribución de frecuencias, contraste de
 * normalidad y evolución dentro del tramo.
 */

import { density, histogram, linearFit, macroStats } from './macro-stats';
import type { MacroStats } from './macro-stats';
import { chiSquareTail } from './stats-distributions';

/** Una magnitud que se puede analizar sobre las filas de un gráfico. */
export interface ZoneMetric<Row = Record<string, unknown>> {
  key: string;
  label: string;
  unit: string;
  decimals: number;
  /** `price` admite rendimientos y variación porcentual; `ratio` (un %) varía en puntos. */
  kind: 'price' | 'ratio';
  /** El color de la serie en el gráfico: la distribución se pinta con él. */
  tone: string;
  read: (row: Row) => number | null;
  /** Fecha desde la que la magnitud cambia de naturaleza, y qué decir si el tramo la cruza. */
  breakAt?: { date: string; note: string };
}

export interface ZoneReading {
  date: string;
  value: number;
}

export interface ZoneBin {
  from: number;
  to: number;
  count: number;
  /** Frecuencia relativa: la probabilidad empírica de caer en el intervalo. */
  probability: number;
}

export interface ZoneCurvePoint {
  x: number;
  /** En la misma escala que las barras: densidad por ancho de intervalo. */
  probability: number;
}

export const ZONE_QUANTILES = [1, 5, 10, 25, 50, 75, 90, 95, 99] as const;

export interface ZoneStats {
  base: MacroStats;
  /** El valor (redondeado) más repetido; null si ninguno se repite. */
  mode: { value: number; count: number } | null;
  geometricMean: number | null;
  meanAbsoluteDeviation: number;
  standardError: number;
  quantiles: ReadonlyArray<{ p: number; value: number }>;
  /** Null cuando la serie no se mueve: la forma de una constante no está definida. */
  shape: { skewness: number; kurtosis: number } | null;
  /** Contraste de Jarque-Bera; null con menos de ocho lecturas o sin dispersión. */
  normality: { statistic: number; pValue: number } | null;
  bins: ZoneBin[];
  kernel: ZoneCurvePoint[];
  normal: ZoneCurvePoint[];
  /** Parte de las lecturas a una y a dos desviaciones de la media (normal: 68,3 y 95,4 %). */
  within: { one: number; two: number } | null;
  /** Probabilidad empírica de una lectura menor o igual que la última del tramo. */
  atOrBelowLast: number;
  first: ZoneReading;
  last: ZoneReading;
  change: number;
  /** Variación porcentual entre extremos; solo para precios. */
  changePercent: number | null;
  /** Pendiente de la recta de mínimos cuadrados, por día natural. */
  trend: { perDay: number; r2: number } | null;
  /** Desviación de los rendimientos logarítmicos entre lecturas, en %; solo precios. */
  volatility: { daily: number; annual: number } | null;
}

/** Cuantil interpolado, la misma regla que usa `macro-stats` (la de una planilla). */
function quantileOf(sorted: readonly number[], q: number): number {
  const position = (sorted.length - 1) * q;
  const low = sorted[Math.floor(position)] ?? 0;
  const high = sorted[Math.ceil(position)] ?? low;
  return low + (high - low) * (position - Math.floor(position));
}

const dayNumber = (date: string): number => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

export function zoneStats(
  readings: readonly ZoneReading[],
  { kind, decimals }: { kind: 'price' | 'ratio'; decimals: number },
): ZoneStats | null {
  const ordered = readings
    .filter((one) => Number.isFinite(one.value))
    .sort((left, right) => left.date.localeCompare(right.date));
  const first = ordered[0];
  const last = ordered.at(-1);
  if (!first || !last || ordered.length < 2) return null;

  const values = ordered.map((one) => one.value);
  const n = values.length;
  const sorted = [...values].sort((left, right) => left - right);
  const base = macroStats(ordered.map((one) => ({ period: one.date, value: one.value })));
  /* Una constante en coma flotante deja una desviación de 1e-15, no un cero exacto. */
  const moves = base.range > 1e-9;
  const sd = moves ? base.sd : 0;

  const repeats = new Map<number, number>();
  for (const value of values) {
    const rounded = Number(value.toFixed(decimals));
    repeats.set(rounded, (repeats.get(rounded) ?? 0) + 1);
  }
  let mode: ZoneStats['mode'] = null;
  for (const [value, count] of repeats) {
    if (count > 1 && count > (mode?.count ?? 0)) mode = { value, count };
  }

  const shape = moves ? { skewness: base.skewness, kurtosis: base.kurtosis } : null;
  let normality: ZoneStats['normality'] = null;
  if (shape && n >= 8) {
    const statistic = (n / 6) * (shape.skewness ** 2 + shape.kurtosis ** 2 / 4);
    normality = { statistic, pValue: chiSquareTail(statistic, 2) };
  }

  const bins: ZoneBin[] = (moves ? histogram(values, 24) : []).map((bin) => ({
    from: bin.from,
    to: bin.to,
    count: bin.count,
    probability: bin.count / n,
  }));
  const width = bins[0] ? bins[0].to - bins[0].from : 0;
  const low = bins[0]?.from ?? 0;
  const high = bins.at(-1)?.to ?? 0;
  const kernel = width
    ? density(values)
        .filter((point) => point.x >= low && point.x <= high)
        .map((point) => ({ x: point.x, probability: point.density * width }))
    : [];
  const normal: ZoneCurvePoint[] = width
    ? Array.from({ length: 64 }, (_, index) => {
        const x = low + ((high - low) * index) / 63;
        const z = (x - base.mean) / sd;
        return { x, probability: (Math.exp(-0.5 * z * z) / (sd * Math.sqrt(2 * Math.PI))) * width };
      })
    : [];

  const share = (test: (value: number) => boolean): number => values.filter(test).length / n;

  const fit = linearFit(
    ordered.map((one) => ({ x: dayNumber(one.date) - dayNumber(first.date), y: one.value })),
  );

  let volatility: ZoneStats['volatility'] = null;
  if (kind === 'price' && n >= 3 && values.every((value) => value > 0)) {
    const returns = values.slice(1).map((value, i) => Math.log(value / (values[i] ?? value)) * 100);
    const average = returns.reduce((sum, value) => sum + value, 0) / returns.length;
    const daily = Math.sqrt(
      returns.reduce((sum, value) => sum + (value - average) ** 2, 0) / (returns.length - 1),
    );
    /* La serie se observa todos los días, fines de semana incluidos: raíz de 365. */
    volatility = { daily, annual: daily * Math.sqrt(365) };
  }

  return {
    base,
    mode,
    geometricMean:
      kind === 'price' && values.every((value) => value > 0)
        ? Math.exp(values.reduce((sum, value) => sum + Math.log(value), 0) / n)
        : null,
    meanAbsoluteDeviation: values.reduce((sum, v) => sum + Math.abs(v - base.mean), 0) / n,
    standardError: sd / Math.sqrt(n),
    quantiles: ZONE_QUANTILES.map((p) => ({ p, value: quantileOf(sorted, p / 100) })),
    shape,
    normality,
    bins,
    kernel,
    normal,
    within: moves
      ? {
          one: share((value) => Math.abs(value - base.mean) <= sd),
          two: share((value) => Math.abs(value - base.mean) <= 2 * sd),
        }
      : null,
    atOrBelowLast: share((value) => value <= last.value),
    first,
    last,
    change: last.value - first.value,
    changePercent:
      kind === 'price' && first.value > 0 ? (last.value / first.value - 1) * 100 : null,
    trend: n >= 3 ? { perDay: fit.slope, r2: fit.r2 } : null,
    volatility,
  };
}
