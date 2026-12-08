'use client';

import { useMemo, useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AXIS,
  CURVA,
  ChartLegend,
  DatedLines,
  GRID,
  TooltipShell,
  sayDate,
  seriesTone,
  type TooltipRender,
} from './charts';
import { OnOpenNotice, useOnOpen } from './on-open';
import { Panel } from '@/components/ui/panel';
import { useDatosDeFigura } from '@/components/ui/panel-data';
import { ViewToggle } from '@/components/ui/view-toggle';
import { fittedDomain } from '@/lib/chart-axis';
import {
  ALL,
  CURRENCIES,
  MARKET,
  OPERATIONS,
  STATE,
  curveOf,
  filterRows,
  historyOf,
  instrumentName,
  issuerName,
  resolve,
  seriesKey,
  seriesOf,
  tenorLabel,
  tenorsOf,
  type CurvePoint,
  type Selection,
  type Series,
  type YieldRow,
} from '@/lib/bbv-yields';

/**
 * Las tasas de rendimiento de la bolsa: la curva de una rueda y su historia.
 *
 * Un solo juego de filtros —rueda, moneda, operación, emisor e instrumento—
 * gobierna las dos figuras. Abre en la deuda del Estado (Tesoro y Banco Central)
 * en bolivianos, que es lo que se busca al preguntar por los bonos bolivianos.
 */

const SOURCE = 'Bolsa Boliviana de Valores (tasas de rendimiento de cada rueda)';
/** Los colores de serie que se distinguen sin repetirse. */
const MAX_LINES = 6;

const rate = (value: number): string =>
  `${value.toLocaleString('es-BO', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %`;

export function BbvYieldsPanel() {
  const { payload, failed } = useOnOpen<{ yields: YieldRow[] }>('/api/bonos');
  if (!payload)
    return <OnOpenNotice what="las tasas de la Bolsa Boliviana de Valores" failed={failed} />;
  if (!payload.yields.length)
    return <div className="callout">Todavía no hay tasas de la bolsa cargadas.</div>;
  return <YieldsExplorer rows={payload.yields} />;
}

function Select({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: ReadonlyArray<readonly [string, string]>;
  onChange: (value: string) => void;
}) {
  return (
    <label className="slicer">
      <span className="slicer-label">{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map(([id, text]) => (
          <option key={id} value={id}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

const issuerOption = (code: string): string =>
  code === STATE
    ? 'Estado: Tesoro y Banco Central'
    : code === MARKET
      ? 'Todo el mercado, por instrumento'
      : issuerName(code);

function YieldsExplorer({ rows }: { rows: YieldRow[] }) {
  const [asked, setAsked] = useState<Partial<Selection>>({});
  const [askedTenor, setAskedTenor] = useState('');
  const view = useMemo(() => resolve(rows, asked), [rows, asked]);
  const { selection } = view;
  const set = (key: keyof Selection) => (value: string) =>
    setAsked((current) => ({ ...current, [key]: value }));

  const session = filterRows(rows, selection);
  const allSeries = seriesOf(session);
  const series = allSeries.slice(0, MAX_LINES);
  const curve = curveOf(
    session.filter((row) => series.some((one) => one.key === seriesKey(row))),
    series,
  );

  /* La historia sigue los mismos filtros menos la rueda, y fija un plazo. */
  const past = filterRows(rows, {
    currency: selection.currency,
    operation: selection.operation,
    issuer: selection.issuer,
    instrument: selection.instrument,
  });
  const tenors = tenorsOf(past);
  const tenor = tenors.all.includes(askedTenor) ? askedTenor : tenors.busiest;
  const atTenor = past.filter((row) => row.tenor === tenor);
  const pastSeries = seriesOf(atTenor).slice(0, MAX_LINES);
  const history = historyOf(atTenor, view.dates, pastSeries);
  const sessions = view.dates.length;
  const missing = history.gaps
    .map((gap) => ` Entre el ${sayDate(gap.from)} y el ${sayDate(gap.to)} no se recogió ninguna.`)
    .join('');

  const scope = `${CURRENCIES[selection.currency] ?? selection.currency}, ${(
    OPERATIONS[selection.operation] ?? selection.operation
  ).toLowerCase()}`;
  const best = [...session].sort((left, right) => right.value - left.value)[0];

  return (
    <>
      <div className="slicers">
        <div className="slicer-row">
          <Select
            label="Rueda"
            value={selection.date}
            options={view.dates.map((date) => [date, sayDate(date)])}
            onChange={set('date')}
          />
          <Select
            label="Moneda"
            value={selection.currency}
            options={view.currencies.map((code) => [code, CURRENCIES[code] ?? code])}
            onChange={set('currency')}
          />
          <Select
            label="Operación"
            value={selection.operation}
            options={view.operations.map((code) => [code, OPERATIONS[code] ?? code])}
            onChange={set('operation')}
          />
          <Select
            label="Emisor"
            value={selection.issuer}
            options={view.issuers.map((code) => [code, issuerOption(code)])}
            onChange={set('issuer')}
          />
          <Select
            label="Instrumento"
            value={selection.instrument}
            options={[
              [ALL, 'Todos'],
              ...view.instruments.map((code) => [code, instrumentName(code)] as const),
            ]}
            onChange={set('instrument')}
          />
        </div>
      </div>

      <Panel
        id="empresas-bbv-curva"
        title="Rendimiento por plazo (% anual)"
        lede={
          best
            ? `En la rueda del ${sayDate(selection.date)}, la tasa más alta de la selección es ${rate(best.value)}, a ${tenorLabel(best.tenor)} días. ${scope}.`
            : 'No hay tasas para esta combinación.'
        }
        source={SOURCE}
      >
        <ViewToggle
          chart={
            <>
              <CurveChart data={curve} series={series} />
              <p className="chart-note">
                Cada punto es un plazo cotizado. La línea une puntos de un mismo emisor e
                instrumento; entre ellos la bolsa no publicó tasa.
                {allSeries.length > series.length
                  ? ` Se dibujan ${series.length} de ${allSeries.length} líneas; la tabla las tiene todas.`
                  : ''}
              </p>
            </>
          }
          table={
            <div className="table-wrap">
              <table className="grid-table">
                <thead>
                  <tr>
                    <th scope="col">Emisor</th>
                    <th scope="col">Instrumento</th>
                    <th scope="col">Plazo (días)</th>
                    <th scope="col">Tasa anual</th>
                  </tr>
                </thead>
                <tbody>
                  {[...session]
                    .sort(
                      (left, right) =>
                        seriesKey(left).localeCompare(seriesKey(right)) ||
                        left.tenorFrom - right.tenorFrom,
                    )
                    .map((row) => (
                      <tr key={`${seriesKey(row)}|${row.tenor}`}>
                        <th scope="row">
                          {row.issuer ? issuerName(row.issuer) : 'Todo el mercado'}
                        </th>
                        <td>{instrumentName(row.instrument)}</td>
                        <td>{tenorLabel(row.tenor)}</td>
                        <td>{rate(row.value)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          }
        />
      </Panel>

      <Panel
        id="empresas-bbv-historia"
        title="Rendimiento en cada rueda, a un plazo fijo (% anual)"
        lede={`${sessions} ${sessions === 1 ? 'rueda guardada' : 'ruedas guardadas'}. La bolsa publica sólo la última, así que la serie crece de aquí en adelante.${missing}`}
        source={SOURCE}
      >
        <div className="slicers">
          <div className="slicer-row">
            <Select
              label="Plazo (días)"
              value={tenor}
              options={tenors.all.map((one) => [one, tenorLabel(one)])}
              onChange={setAskedTenor}
            />
          </div>
        </div>
        <ViewToggle
          chart={
            <DatedLines
              data={history.points}
              series={pastSeries.map((one, index) => ({
                key: one.key,
                label: one.label,
                tone: seriesTone(index),
              }))}
              unit="%"
              decimals={2}
            />
          }
          table={
            <div className="table-wrap">
              <table className="grid-table">
                <thead>
                  <tr>
                    <th scope="col">Rueda</th>
                    {pastSeries.map((one) => (
                      <th scope="col" key={one.key}>
                        {one.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...history.points]
                    .reverse()
                    .filter((point) => pastSeries.some((one) => typeof point[one.key] === 'number'))
                    .map((point) => (
                      <tr key={point.date}>
                        <th scope="row">{sayDate(point.date)}</th>
                        {pastSeries.map((one) => {
                          const value = point[one.key];
                          return (
                            <td key={one.key}>{typeof value === 'number' ? rate(value) : '—'}</td>
                          );
                        })}
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          }
        />
      </Panel>
    </>
  );
}

/** El eje horizontal son los plazos de la bolsa, que no son fechas ni años. */
function CurveChart({ data, series }: { data: CurvePoint[]; series: readonly Series[] }) {
  useDatosDeFigura(
    () => ({
      unidad: '% anual',
      columnas: ['Plazo (días)', ...series.map((one) => one.label)],
      filas: data.map((point) => [
        point.tenor,
        ...series.map((one) => {
          const value = point[one.key];
          return typeof value === 'number' ? value : null;
        }),
      ]),
    }),
    [data, series],
  );
  const values = data.flatMap((point) =>
    series
      .map((one) => point[one.key])
      .filter((value): value is number => typeof value === 'number'),
  );
  const domain = values.length ? fittedDomain(values) : undefined;

  const renderTooltip = ({ active, payload, label }: TooltipRender) => {
    const point = payload?.[0]?.payload as CurvePoint | undefined;
    if (!active || !point) return null;
    const lines = series.flatMap((one, index) => {
      const value = point[one.key];
      return typeof value === 'number'
        ? [{ name: one.label, value: rate(value), color: seriesTone(index) }]
        : [];
    });
    return lines.length ? <TooltipShell label={`${String(label)} días`} rows={lines} /> : null;
  };

  return (
    <div className="chart-stack">
      <div className="chart-frame">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 10, right: 14, bottom: 4, left: 4 }}>
            <CartesianGrid {...GRID} />
            <XAxis dataKey="tenor" minTickGap={8} {...AXIS} />
            <YAxis
              {...(domain ? { domain } : {})}
              width={44}
              tickFormatter={(value: number) =>
                value.toLocaleString('es-BO', { maximumFractionDigits: 1 })
              }
              {...AXIS}
            />
            <Tooltip content={renderTooltip} cursor={{ stroke: 'var(--rule)', strokeWidth: 1 }} />
            {series.map((one, index) => (
              <Line
                key={one.key}
                type={CURVA}
                dataKey={one.key}
                name={one.label}
                stroke={seriesTone(index)}
                strokeWidth={2}
                dot={{ r: 3, strokeWidth: 0, fill: seriesTone(index) }}
                connectNulls
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <ChartLegend
        items={series.map((one, index) => ({
          label: one.label,
          color: seriesTone(index),
          shape: 'line' as const,
        }))}
      />
    </div>
  );
}
