// Doble de `@/lib/exogenous-factors`: una serie de 1.200 puntos mensuales.
export async function readFactorHistory() {
  const points = Array.from({ length: 1200 }, (_, i) => ({
    period: `${1900 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`,
    value: i,
    availableAt: '2026-01-01T00:00:00Z',
    receivedAt: '2026-01-01T00:00:00Z',
    revisionId: String(i),
    isRevised: false,
    status: 'OK',
    unit: 'u',
  }));
  return {
    series: { code: 'SERIE_X', name: 'Serie X', unit: 'u', frequency: 'M', sourceUrl: 'x', publisher: 'p', family: 'F', sector: 'A' },
    asOf: '2026-12-01',
    warnings: [],
    points,
  };
}
export const readFactorSeries = async () => ({ series: [] });
