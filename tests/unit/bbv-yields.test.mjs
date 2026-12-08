import assert from 'node:assert/strict';
import { test } from 'node:test';

await import('./_resolver-ts.mjs');
const { MARKET, STATE, curveOf, filterRows, historyOf, resolve, seriesOf, tenorsOf } =
  await import('../../src/lib/bbv-yields.ts');

const row = (date, issuer, instrument, tenor, value, currency = 'BOB') => ({
  date,
  currency,
  operation: 'COMPRAVENTA',
  instrument,
  issuer,
  tenor,
  tenorFrom: Number(tenor.split('-')[0]),
  value,
});

const rows = [
  row('2026-08-26', 'TGN', 'BTS', '541-720', 10.71),
  row('2026-08-26', 'FIE', 'BBB', '1081-Más', 3, 'USD'),
  row('2026-12-04', 'TGN', 'BTS', '541-720', 10.8),
  row('2026-12-04', null, 'BTS', '541-720', 10.8),
  row('2026-12-04', 'BCB', 'LRS', '91-135', 9.61),
  row('2026-12-04', 'TGN', 'BTS', '46-90', 9.3),
];

test('abre en la última rueda, en bolivianos y en la deuda del Estado', () => {
  const view = resolve(rows, {});
  assert.deepEqual(view.selection, {
    date: '2026-12-04',
    currency: 'BOB',
    operation: 'COMPRAVENTA',
    issuer: STATE,
    instrument: 'TODOS',
  });
  assert.equal(filterRows(rows, view.selection).length, 3);
});

test('una elección que la rueda no tiene cae a una que sí', () => {
  const view = resolve(rows, { currency: 'USD', issuer: 'FIE' });
  assert.equal(view.selection.currency, 'BOB');
  assert.equal(view.selection.issuer, STATE);
  assert.deepEqual(view.currencies, ['BOB']);
});

test('las filas sin emisor se leen aparte, no sumadas a las del emisor', () => {
  const market = filterRows(rows, resolve(rows, { issuer: MARKET }).selection);
  assert.deepEqual(
    market.map((one) => one.issuer),
    [null],
  );
});

test('la curva ordena los plazos por días y deja vacío lo que no cotizó', () => {
  const session = filterRows(rows, resolve(rows, {}).selection);
  const curve = curveOf(session, seriesOf(session));
  assert.deepEqual(
    curve.map((point) => point.tenor),
    ['46-90', '91-135', '541-720'],
  );
  assert.equal(curve[0]['BCB|LRS'], null);
  assert.equal(curve[2]['TGN|BTS'], 10.8);
  assert.equal(tenorsOf(session).all.at(-1), '541-720');
});

test('un hueco de ruedas corta la línea en vez de unir dos fechas lejanas', () => {
  const atTenor = rows.filter((one) => one.tenor === '541-720' && one.issuer === 'TGN');
  const history = historyOf(atTenor, ['2026-12-04', '2026-08-26'], seriesOf(atTenor));
  assert.deepEqual(history.gaps, [{ from: '2026-08-26', to: '2026-12-04' }]);
  assert.deepEqual(
    history.points.map((point) => [point.date, point['TGN|BTS']]),
    [
      ['2026-08-26', 10.71],
      ['2026-08-27', null],
      ['2026-12-04', 10.8],
    ],
  );
});
