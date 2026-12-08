import test from 'node:test';
import assert from 'node:assert/strict';

await import('./_resolver-ts.mjs');
const { zoneStats } = await import('../../src/lib/zone-stats.ts');

const dias = (valores) =>
  valores.map((value, i) => ({
    date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
    value,
  }));
const precio = { kind: 'price', decimals: 2 };
const cerca = (a, b, margen = 1e-6) => assert.ok(Math.abs(a - b) < margen, `${a} ≠ ${b}`);

test('medidas de una muestra conocida', () => {
  const s = zoneStats(dias([2, 4, 4, 4, 5, 5, 7, 9]), precio);
  cerca(s.base.mean, 5);
  cerca(s.base.median, 4.5);
  cerca(s.base.variance, 32 / 7);
  cerca(s.base.q1, 4);
  cerca(s.base.q3, 5.5);
  cerca(s.meanAbsoluteDeviation, 1.5);
  assert.deepEqual(s.mode, { value: 4, count: 3 });
  assert.equal(s.quantiles.find((q) => q.p === 50).value, 4.5);
  cerca(s.change, 7);
  cerca(s.changePercent, 350);
  cerca(s.atOrBelowLast, 1);
  assert.ok(s.shape.skewness > 0);
  assert.ok(s.normality.pValue > 0 && s.normality.pValue <= 1);
});

test('las probabilidades del histograma suman uno', () => {
  const s = zoneStats(dias(Array.from({ length: 200 }, (_, i) => 10 + Math.sin(i) * 2)), precio);
  cerca(
    s.bins.reduce((sum, bin) => sum + bin.probability, 0),
    1,
  );
  assert.ok(s.kernel.length > 0 && s.normal.length > 0);
});

test('un precio fijo no inventa forma ni distribución', () => {
  const s = zoneStats(dias(Array(30).fill(6.96)), precio);
  cerca(s.base.mean, 6.96);
  assert.equal(s.shape, null);
  assert.equal(s.normality, null);
  assert.equal(s.within, null);
  assert.deepEqual(s.bins, []);
  cerca(s.volatility.daily, 0);
});

test('la tendencia se mide por día natural, también con huecos', () => {
  const s = zoneStats(
    [
      { date: '2025-01-01', value: 10 },
      { date: '2025-01-03', value: 12 },
      { date: '2025-01-11', value: 20 },
    ],
    precio,
  );
  cerca(s.trend.perDay, 1);
});

test('una brecha no tiene rendimientos ni media geométrica', () => {
  const s = zoneStats(dias([-1, 0, 2, 3]), { kind: 'ratio', decimals: 2 });
  assert.equal(s.volatility, null);
  assert.equal(s.geometricMean, null);
  assert.equal(s.changePercent, null);
});

test('con menos de dos lecturas no hay estadística', () => {
  assert.equal(zoneStats(dias([3]), precio), null);
  assert.equal(zoneStats([], precio), null);
});
