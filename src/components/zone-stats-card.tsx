'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { zoneStats } from '@/lib/zone-stats';
import type { ZoneMetric, ZoneStats } from '@/lib/zone-stats';
import { trazoMonotono } from '@/lib/curva';

/**
 * La ficha que aparece al marcar una zona del gráfico.
 *
 * Flota sobre el gráfico, del lado contrario al tramo elegido para no taparlo; en pantalla
 * angosta pasa debajo. No viaja en las descargas del panel (`data-export="skip"`): es una
 * consulta del lector, no parte de la figura.
 */

const say = (value: number, decimals: number): string =>
  value.toLocaleString('es-BO', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
const signed = (value: number, decimals: number): string =>
  `${value > 0 ? '+' : value < 0 ? '−' : ''}${say(Math.abs(value), decimals)}`;
const percent = (share: number): string => `${say(share * 100, 1)} %`;

const shortDate = new Intl.DateTimeFormat('es-BO', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'UTC',
});
const when = (date: string): string => shortDate.format(new Date(`${date}T12:00:00Z`));

function skewWords(value: number): string {
  if (Math.abs(value) < 0.5) return 'casi simétrica';
  return value > 0 ? 'cola hacia los valores altos' : 'cola hacia los valores bajos';
}
function kurtosisWords(value: number): string {
  if (Math.abs(value) < 0.5) return 'parecida a la normal';
  return value > 0 ? 'colas más pesadas que la normal' : 'más achatada que la normal';
}

type Pair = readonly [string, string, (string | undefined)?];

function Group({ title, pairs }: { title: string; pairs: ReadonlyArray<Pair> }) {
  return (
    <section className="zona-grupo">
      <h4>{title}</h4>
      <dl>
        {pairs.map(([term, value, hint]) => (
          <div key={term}>
            <dt>{term}</dt>
            <dd>
              {value}
              {hint ? <small>{hint}</small> : null}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

const WIDTH = 560;
const HEIGHT = 150;

type Shown = Pick<ZoneMetric, 'label' | 'unit' | 'decimals' | 'kind' | 'tone'>;

function Distribution({ stats, metric }: { stats: ZoneStats; metric: Shown }) {
  const low = stats.bins[0]?.from ?? 0;
  const high = stats.bins.at(-1)?.to ?? 1;
  const top = Math.max(
    ...stats.bins.map((bin) => bin.probability),
    ...stats.kernel.map((point) => point.probability),
    ...stats.normal.map((point) => point.probability),
  );
  const x = (value: number): number => ((value - low) / (high - low)) * WIDTH;
  const y = (probability: number): number => HEIGHT - (probability / top) * (HEIGHT - 4);
  const path = (points: ZoneStats['kernel']): string =>
    trazoMonotono(points.map((point) => [x(point.x), y(point.probability)]));
  const fullest = Math.max(...stats.bins.map((bin) => bin.probability));

  return (
    <figure className="zona-distribucion" style={{ color: metric.tone }}>
      <figcaption>
        Distribución de probabilidad ({metric.unit}) · barra más alta: {percent(fullest)}
      </figcaption>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Distribución de ${metric.label} entre ${say(low, metric.decimals)} y ${say(high, metric.decimals)} ${metric.unit}`}
      >
        {stats.bins.map((bin) => (
          <rect
            key={bin.from}
            className="zona-barra"
            x={x(bin.from) + 1}
            y={y(bin.probability)}
            width={Math.max(1, x(bin.to) - x(bin.from) - 2)}
            height={HEIGHT - y(bin.probability)}
          >
            <title>
              {`${say(bin.from, metric.decimals)} – ${say(bin.to, metric.decimals)}: ${percent(bin.probability)} (${bin.count} días)`}
            </title>
          </rect>
        ))}
        <path className="zona-normal" d={path(stats.normal)} />
        <path className="zona-nucleo" d={path(stats.kernel)} />
        <line className="zona-media" x1={x(stats.base.mean)} x2={x(stats.base.mean)} y2={HEIGHT} />
        <line
          className="zona-mediana"
          x1={x(stats.base.median)}
          x2={x(stats.base.median)}
          y2={HEIGHT}
        />
      </svg>
      <div className="zona-eje">
        <span>{say(low, metric.decimals)}</span>
        <span>{say((low + high) / 2, metric.decimals)}</span>
        <span>{say(high, metric.decimals)}</span>
      </div>
      <ul className="zona-clave">
        <li>
          <i className="zona-k-barra" /> <span>Frecuencia observada</span>
        </li>
        <li>
          <i className="zona-k-nucleo" /> <span>Densidad estimada</span>
        </li>
        <li>
          <i className="zona-k-normal" /> <span>Curva normal</span>
        </li>
        <li>
          <i className="zona-k-media" /> <span>Media</span>
        </li>
        <li>
          <i className="zona-k-mediana" /> <span>Mediana</span>
        </li>
      </ul>
    </figure>
  );
}

function Figures({ stats, metric }: { stats: ZoneStats; metric: Shown }) {
  const d = metric.decimals;
  const unit = metric.kind === 'ratio' ? '%' : 'Bs';
  const spread = metric.kind === 'ratio' ? 'puntos' : 'Bs';
  const v = (value: number): string => `${say(value, d)} ${unit}`;
  const s = (value: number): string => `${say(value, d)} ${spread}`;
  const { base } = stats;

  const central: Pair[] = [
    ['Media', v(base.mean)],
    ['Mediana', v(base.median)],
    [
      'Moda',
      stats.mode ? v(stats.mode.value) : 'ningún valor se repite',
      stats.mode ? `${stats.mode.count} días` : undefined,
    ],
    ['Media recortada (10 %)', v(base.trimmedMean)],
    ...(stats.geometricMean === null ? [] : [['Media geométrica', v(stats.geometricMean)] as Pair]),
  ];

  const dispersion: Pair[] = [
    ['Desviación estándar', s(base.sd)],
    ['Varianza', say(base.variance, d + 2)],
    ['Coef. de variación', base.cv === null ? '—' : percent(base.cv)],
    ['Rango', s(base.range)],
    ['Rango intercuartílico', s(base.iqr)],
    ['Desv. absoluta media', s(stats.meanAbsoluteDeviation)],
    ['Desv. absoluta mediana', s(base.mad)],
    ['Error estándar de la media', say(stats.standardError, d + 2)],
    ['Mínimo', v(base.min.value), when(base.min.period)],
    ['Máximo', v(base.max.value), when(base.max.period)],
  ];

  const quantiles: Pair[] = stats.quantiles.map(({ p, value }) => [
    p === 25
      ? 'P25 (cuartil 1)'
      : p === 50
        ? 'P50 (mediana)'
        : p === 75
          ? 'P75 (cuartil 3)'
          : `P${p}`,
    v(value),
  ]);

  const form: Pair[] = [
    ...(stats.shape
      ? ([
          ['Asimetría', signed(stats.shape.skewness, 2), skewWords(stats.shape.skewness)],
          [
            'Curtosis en exceso',
            signed(stats.shape.kurtosis, 2),
            kurtosisWords(stats.shape.kurtosis),
          ],
        ] as Pair[])
      : ([['Asimetría y curtosis', 'no definidas', 'el valor no se mueve']] as Pair[])),
    ...(stats.normality
      ? ([
          [
            'Jarque-Bera',
            say(stats.normality.statistic, 2),
            stats.normality.pValue < 0.001
              ? 'p < 0,001: no es normal'
              : `p = ${say(stats.normality.pValue, 3)}: ${stats.normality.pValue < 0.05 ? 'no es normal' : 'compatible con la normal'}`,
          ],
        ] as Pair[])
      : []),
    ...(stats.within
      ? ([
          ['Dentro de ±1 desviación', percent(stats.within.one), 'normal: 68,3 %'],
          ['Dentro de ±2 desviaciones', percent(stats.within.two), 'normal: 95,4 %'],
        ] as Pair[])
      : []),
    ['Prob. de estar en el último valor o menos', percent(stats.atOrBelowLast)],
    ['Atípicos (regla de Tukey)', `${base.outliers.length} de ${base.n}`],
  ];

  const evolution: Pair[] = [
    ['Primer dato', v(stats.first.value), when(stats.first.date)],
    ['Último dato', v(stats.last.value), when(stats.last.date)],
    [
      'Cambio en el tramo',
      `${signed(stats.change, d)} ${spread}`,
      stats.changePercent === null ? undefined : `${signed(stats.changePercent, 1)} %`,
    ],
    ...(stats.trend
      ? ([
          [
            'Tendencia lineal',
            `${signed(stats.trend.perDay * 30, d)} ${spread} cada 30 días`,
            `R² = ${say(stats.trend.r2, 2)}`,
          ],
        ] as Pair[])
      : []),
    ...(stats.volatility
      ? ([
          ['Volatilidad diaria', `${say(stats.volatility.daily, 2)} %`],
          ['Volatilidad anualizada', `${say(stats.volatility.annual, 1)} %`],
        ] as Pair[])
      : []),
  ];

  return (
    <div className="zona-grupos">
      <Group title="Tendencia central" pairs={central} />
      <Group title="Dispersión" pairs={dispersion} />
      <Group title="Cuantiles" pairs={quantiles} />
      <Group title="Forma y probabilidad" pairs={form} />
      <Group title="Evolución en el tramo" pairs={evolution} />
    </div>
  );
}

export function ZoneStatsCard<Row extends { date: string }>({
  rows,
  metrics,
  side,
  onZoom,
  onClose,
}: {
  /** Las filas de la zona, en orden de fecha. */
  rows: readonly Row[];
  metrics: readonly ZoneMetric<Row>[];
  /** Lado del gráfico donde flota: el contrario al tramo elegido. */
  side: 'left' | 'right';
  onZoom: (() => void) | null;
  onClose: () => void;
}) {
  const [chosen, setChosen] = useState(metrics[0]?.key ?? '');
  const metric = metrics.find((one) => one.key === chosen) ?? metrics[0];

  /* El gráfico puede estar al pie de la pantalla: lo justo para que la ficha se vea. */
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    card.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  useEffect(() => {
    const esc = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  const stats = useMemo(() => {
    if (!metric) return null;
    const readings = rows.flatMap((row) => {
      const value = metric.read(row);
      return value === null ? [] : [{ date: row.date, value }];
    });
    return zoneStats(readings, { kind: metric.kind, decimals: metric.decimals });
  }, [rows, metric]);

  const from = rows[0]?.date;
  const to = rows.at(-1)?.date;
  if (!metric || !from || !to) return null;
  const crosses = metric.breakAt && from < metric.breakAt.date && to >= metric.breakAt.date;

  return (
    <div
      ref={card}
      className={`zona-ficha zona-ficha-${side}`}
      role="dialog"
      aria-label="Estadística de la zona seleccionada"
      data-export="skip"
    >
      <header>
        <div>
          <strong>
            {when(from)} – {when(to)}
          </strong>
          <span>{stats ? `${stats.base.n} días con dato` : 'sin datos suficientes'}</span>
        </div>
        <button type="button" className="chip" onClick={onClose} aria-label="Cerrar la estadística">
          Cerrar
        </button>
      </header>
      <div className="chips" role="group" aria-label="Magnitud analizada">
        {metrics.map((one) => (
          <button
            key={one.key}
            type="button"
            className={one.key === metric.key ? 'chip chip-on' : 'chip'}
            aria-pressed={one.key === metric.key}
            onClick={() => setChosen(one.key)}
          >
            {one.label}
          </button>
        ))}
        {onZoom ? (
          <button type="button" className="chip zona-acercar" onClick={onZoom}>
            Acercar el gráfico
          </button>
        ) : null}
      </div>
      {crosses ? <p className="zona-aviso">{metric.breakAt?.note}</p> : null}
      {stats ? (
        <>
          {stats.bins.length ? (
            <Distribution stats={stats} metric={metric} />
          ) : (
            <p className="zona-aviso">
              El valor no cambió en todo el tramo: no hay distribución que dibujar.
            </p>
          )}
          <Figures stats={stats} metric={metric} />
        </>
      ) : (
        <p className="zona-aviso">La zona necesita al menos dos días con dato.</p>
      )}
    </div>
  );
}
