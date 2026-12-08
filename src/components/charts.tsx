'use client';

import { Fragment, useCallback, useState } from 'react';
import { candleSummary } from '@/lib/candles';
import type { CandleGrouping, DayCandle } from '@/lib/candles';
import { additive } from '@/lib/choice';
import { Icon } from './icons';
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  LabelList,
  Line,
  ReferenceArea,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { TooltipContentProps } from 'recharts';
import type { NameType, ValueType } from 'recharts/types/component/DefaultTooltipContent';
import { axisDecimals, fittedDomain, tickCountOf } from '@/lib/chart-axis';
import { celda, useDatosDeFigura } from '@/components/ui/panel-data';
import { filasDeSeries } from '@/lib/export/datos';
import { ZoneStatsCard } from './zone-stats-card';
import type { ZoneMetric } from '@/lib/zone-stats';

/**
 * One chart language for the whole report.
 *
 * Every series shares an axis treatment, a tooltip, a stroke weight and a draw
 * animation, so moving between sections never feels like moving between
 * products. Colour is spent only where it carries meaning: one hue for the
 * administered rate, one for the market, one for the distance between them.
 *
 * Rate axes are fitted rather than zeroed — a move from 9.6 to 11.6 is large in
 * economic terms and a zero baseline would flatten it into a straight line. The
 * gap axis keeps its zero, because there parity is a real reference.
 */

/**
 * The shape Recharts hands a custom tooltip, parameterised with the library's
 * own generics: pinning it tighter makes the renderer unassignable to `content`.
 */
export type TooltipRender = TooltipContentProps<ValueType, NameType>;

/** Shared so a redesign happens in one place, not in six. */
export const MOTION = { duration: 900, easing: 'ease-out' } as const;

/**
 * El trazo de toda línea y área del tablero (pedido del usuario, 20-oct-2026: líneas suaves).
 *
 * «monotone» es la curva monótona en x (Fritsch-Carlson): pasa exactamente por cada dato y,
 * entre dos datos, nunca sube por encima del mayor ni baja por debajo del menor. Así suaviza
 * los quiebres sin inventar un pico ni un valle que la serie no tiene. Las curvas «natural»,
 * «basis» o «cardinal» sí los inventan (o ni siquiera pasan por los datos): no se usan.
 */
export const CURVA = 'monotone' as const;

/**
 * Los rótulos del eje son texto, y se leían a 3,8:1.
 *
 * `--ink-faint` es el gris de una nota al margen; en una cifra de 11 px pegada
 * al borde del dibujo es una sugerencia. `--axis-ink` es el mismo gris subido a
 * 4,6:1, que es el umbral a partir del cual un número pequeño se lee sin
 * acercarse a la pantalla.
 */
export const AXIS = {
  stroke: 'var(--axis-ink)',
  fontSize: 12,
  tickLine: false,
  axisLine: false,
} as const;

/** Rejilla: un pelo sólido a un paso de la superficie, nunca discontinua. */
export const GRID = { stroke: 'var(--grid)', vertical: false } as const;

/**
 * El grosor máximo de una barra.
 *
 * Sin tope, una barra ocupa toda su banda y el gráfico se convierte en un muro
 * de bloques saturados: el dato deja de ser una marca y pasa a ser el fondo.
 * Con el tope, lo que sobra de la banda es aire, que es lo que separa una
 * barra de la siguiente sin dibujar nada.
 */
export const BAR_CAP = 24;

/**
 * El grosor de una barra de ránking: una línea gruesa, no un bloque.
 *
 * Con 24 px y un solo azul saturado, doce filas eran un muro: el ojo no
 * encontraba la diferencia entre 8.775 y 6.060 porque el color pesaba más que
 * el largo. Delgada y sobre una pista clara (la medida completa de la
 * escala), la barra vuelve a ser una longitud, que es lo que se lee.
 */
export const RANK_BAR = 12;

/** Cuántas letras de un rótulo de categoría caben antes de cortarlo con «…». */
const ROW_LABEL_MAX = 34;

/** Un rótulo largo, cortado; el nombre completo sigue en el emergente. */
const clipLabel = (value: unknown, max = ROW_LABEL_MAX): string => {
  const text = String(value ?? '');
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};

/**
 * Cuántas letras de un rótulo de fila caben sin comerse las barras.
 *
 * El eje de categorías mide el rótulo más largo y le da esa columna entera: en un
 * panel de 350 px, «Gasolina Especial + Internacional» se llevaba más de la mitad
 * y la barra mayor quedaba en 75 px. La columna no pasa del 36 % del ancho medido
 * (a unos 6,3 px la letra, en 12 px de texto) y un panel ancho sigue en el tope
 * de siempre. El nombre completo sigue en el emergente y en la tabla.
 */
function useRowLabelMax(): { max: number; onResize: (width: number) => void } {
  const [width, setWidth] = useState(0);
  const max =
    width > 0
      ? Math.min(ROW_LABEL_MAX, Math.max(12, Math.floor((width * 0.36) / 6.3)))
      : ROW_LABEL_MAX;
  return { max, onResize: (next: number) => setWidth(Math.round(next)) };
}

/**
 * Un rótulo partido en a lo sumo dos líneas de `max` letras, por palabras.
 *
 * Recortar a 19 letras dejaba «Gasolina Especial…» sobre tres filas distintas
 * («Gasolina Especial», «…+ Internacional» y «…Internacional»): en un panel angosto
 * el recorte borra justo lo que distingue una fila de otra. Partido por
 * palabras, cada una se lee entera y lo que no cabe en dos líneas se corta con «…».
 */
function wrapLabel(text: string, max: number): string[] {
  if (text.length <= max) return [text];
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(/\s+/u)) {
    const joined = current ? `${current} ${word}` : word;
    if (joined.length <= max || !current) current = joined;
    else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  if (lines.length <= 2) return lines.map((line) => clipLabel(line, max));
  return [clipLabel(lines[0] ?? '', max), clipLabel(lines.slice(1).join(' '), max)];
}

/** El rótulo de una fila: una línea en panel ancho, hasta dos en panel angosto. */
function RowTick({
  x = 0,
  y = 0,
  payload,
  max,
  className,
}: {
  x?: number;
  y?: number;
  payload?: { value?: unknown };
  max: number;
  /** Recharts mide el ancho del eje por esta clase: sin ella la columna de rótulos mide 0. */
  className?: string;
}) {
  const lines =
    max < ROW_LABEL_MAX
      ? wrapLabel(String(payload?.value ?? ''), max)
      : [clipLabel(payload?.value)];
  return (
    <text
      x={x}
      y={y}
      textAnchor="end"
      fill={ROW_TICK.fill}
      fontSize={ROW_TICK.fontSize}
      className={className}
    >
      {lines.map((line, index) => (
        <tspan
          key={line + index}
          x={x}
          dy={index === 0 ? (lines.length > 1 ? '-0.2em' : '0.35em') : '1.15em'}
        >
          {line}
        </tspan>
      ))}
    </text>
  );
}

/**
 * El tono de una barra de ránking según cuánto pesa frente a la primera.
 *
 * La primera lleva EXACTAMENTE el azul de la serie (`--series-1`), el mismo que
 * la leyenda dibuja en su cuadrito; las demás se aclaran hacia `--seq-300` en
 * proporción a su largo, por mezcla y nunca con transparencia. Así la leyenda y
 * la barra mayor coinciden, el tono dice lo mismo que el largo y ninguna barra
 * se confunde con el fondo. En oscuro `--seq-300` es el paso que se apaga hacia
 * el fondo, así que «menos» sigue siendo «menos».
 */
const rankShade = (ratio: number): string => {
  const share = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
  return `color-mix(in srgb, var(--series-1) ${share}%, var(--seq-300))`;
};

/** El azul «oficial» por defecto: el único tono que se gradúa; los demás van planos. */
const isDefaultTone = (tone: string): boolean =>
  tone === 'var(--official)' || tone === 'var(--series-1)';

/** La pista que se dibuja detrás de cada barra de ránking. */
const RANK_TRACK = { fill: 'var(--rule-soft)', radius: RANK_BAR / 2 } as const;

/** Rótulo de categoría: tinta de texto a 12 px, no el gris de una nota al margen. */
const ROW_TICK = { fill: 'var(--ink-soft)', fontSize: 12 } as const;

/**
 * La rendija que separa dos marcas que se tocan.
 *
 * Son 2 px del color de la superficie entre los tramos de un apilado. Es el
 * mecanismo —no un borde alrededor de cada tramo, que añade tinta con peso de
 * dato— y tiene que medir lo mismo en todo el apilado.
 */
export const STACK_GAP = { stroke: 'var(--chart-surface)', strokeWidth: 2 } as const;

/**
 * El anillo de superficie de un punto.
 *
 * Un punto de fin de línea cruza la línea de al lado y se pierde; 2 px del
 * color del panel alrededor lo devuelven. Forma parte del área sensible, no
 * solo del dibujo.
 */
const DOT_RING = { stroke: 'var(--chart-surface)', strokeWidth: 2 } as const;

/**
 * A frame height that follows the screen instead of the figure it was written
 * with.
 *
 * The callers of these bar charts pass pixels, and they have to: a list of
 * fourteen rows needs more box than a list of four, and only the caller knows
 * how many rows it has. But the figure was chosen against a laptop, so on a
 * desktop the chart drew itself exactly as small as it always had and left the
 * bottom of the screen empty.
 *
 * The caller's number becomes the floor — nothing gets shorter than it was, on
 * any display — and above it the frame takes the same share of the viewport
 * that number was of a 900-pixel one. The cap keeps a six-bar chart from
 * stretching its bars into bands.
 */
export const framed = (base: number): string =>
  `clamp(${base}px, ${((base / 900) * 100).toFixed(1)}vh, ${Math.round(base * 1.55)}px)`;

/**
 * Las casillas de identidad, en su orden, y ese orden NO se toca.
 *
 * Es la única lista de la que puede salir el color de una serie. Se asignan en
 * orden y no se ciclan: la séptima serie no inventa un color —dos colores
 * generados son indistinguibles bajo daltonismo y rompen la validación— sino
 * que se pliega en «Otros», que es el gris de `--series-rest`.
 */
export const SERIES = [
  'var(--series-1)',
  'var(--series-2)',
  'var(--series-3)',
  'var(--series-4)',
  'var(--series-5)',
  'var(--series-6)',
] as const;

/** El color de la casilla `index`, o el gris del resto si ya no quedan. */
export const seriesTone = (index: number): string => SERIES[index] ?? 'var(--series-rest)';

export interface LegendItem {
  color: string;
  label: string;
  /** `line` para las series que son línea; `fill` (el defecto) para rellenos. */
  shape?: 'fill' | 'line';
  /** Marca discontinua, para la serie que el gráfico dibuja discontinua. */
  dashed?: boolean;
}

/**
 * La clave que nombra cada color, bajo el dibujo.
 *
 * Está SIEMPRE, y no como adorno: el color es el único canal que puede fallarle
 * a un lector —daltonismo, una impresión en gris, una captura de pantalla
 * recomprimida—. La leyenda es el canal que no falla, y las etiquetas directas
 * sobre las marcas la complementan en lugar de sustituirla.
 *
 * También cuando la serie es una sola. Antes se omitía ahí, con el argumento de
 * que el título ya la nombra; no la nombra. El título dice de qué trata el
 * panel —«Nivel», «Intensidad energética»— y la leyenda dice qué es esa línea y
 * en qué unidad, que es lo que hace falta para leerla. Un cuadrito de más gasta
 * una línea de texto; una línea anónima cuesta releer el párrafo de arriba.
 *
 * La marca imita la marca del gráfico: cuadrado para un relleno, trazo para una
 * línea, discontinuo si la línea lo es.
 */
export function ChartLegend({ items }: { items: ReadonlyArray<LegendItem> }) {
  return (
    <ul className="chart-legend">
      {items.map((item) => (
        <li key={item.label}>
          <span
            className={
              item.shape === 'line'
                ? `chart-legend-mark chart-legend-mark-line${
                    item.dashed ? ' chart-legend-mark-dashed' : ''
                  }`
                : 'chart-legend-mark'
            }
            style={item.shape === 'line' ? { color: item.color } : { background: item.color }}
          />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * Los renglones de la leyenda de un gráfico de líneas, a partir de sus series.
 *
 * Tres gráficos distintos armaban la misma lista a mano y uno de ellos —el de
 * años, el que dibuja la mitad del capítulo de Energía— se quedó sin armarla:
 * siete líneas de colores y ninguna clave, con los nombres escondidos en el
 * emergente, que no existe al imprimir ni en una captura. Es la misma lista
 * siempre, así que se escribe una vez.
 */
function lineLegend(
  series: ReadonlyArray<{ label: string; tone: string; dashed?: boolean }>,
): ReadonlyArray<LegendItem> {
  return series.map((one) => ({
    color: one.tone,
    label: one.label,
    shape: 'line' as const,
    ...(one.dashed ? { dashed: true } : {}),
  }));
}

export interface RatePoint {
  date: string;
  parallelBuy?: number | null;
  parallelSell?: number | null;
  official?: number | null;
  archived?: boolean;
}

export interface GapChartPoint {
  date: string;
  gapPercent: number;
}

export interface SpreadPoint {
  date: string;
  spread: number;
  venues: number | null;
}

export interface MacroSeriesPoint {
  period: string;
  value: number;
}

const dayMonth = new Intl.DateTimeFormat('es-BO', {
  day: '2-digit',
  month: 'short',
  timeZone: 'UTC',
});
const longDate = new Intl.DateTimeFormat('es-BO', {
  day: '2-digit',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

/** Month names, for the tooltips that name a month rather than plot it. */
const MONTH_NAME = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

/** A day written out, for the captions that sit outside a chart. */
export const sayDate = (value: string): string => longDate.format(asDate(value));

const asDate = (value: string): Date => new Date(`${value}T12:00:00Z`);
/**
 * A day on the axis, and the year whenever the axis crosses into one.
 *
 * These series run for years, and "16-ene" on its own leaves the reader to
 * work out which January they are looking at from the ticks either side of it.
 * A January tick therefore carries the year instead of the day — the same
 * convention a price chart uses, and it costs nothing on a series short enough
 * never to reach one.
 */
const shortLabel = (value: string): string => {
  const date = asDate(value);
  // Only the tick that opens a January carries the year. Marking every January
  // tick printed «ene '26» three times in a row on a zoomed axis, which reads
  // as a broken chart rather than as a year boundary.
  if (date.getUTCMonth() === 0 && date.getUTCDate() <= 10) {
    return `ene ’${String(date.getUTCFullYear()).slice(2)}`;
  }
  return dayMonth.format(date);
};

/**
 * A month on the axis of a monthly series: «ago ’24».
 *
 * Every point of a monthly series sits on the first of its month, so the
 * day-and-month label above prints «01-ago» on every tick and never says which
 * year the reader is looking at.
 */
const monthLabel = (value: string): string => {
  const date = asDate(value);
  return `${MONTH_NAME[date.getUTCMonth()]?.slice(0, 3) ?? ''} ’${String(date.getUTCFullYear()).slice(2)}`;
};

/** A year on its own, for a series whose points are whole years: «2024». */
const yearLabel = (value: string): string => String(asDate(value).getUTCFullYear());

/** A quarter, for a series whose points are quarters: «T3 2024». */
const quarterLabel = (value: string): string => {
  const date = asDate(value);
  return `T${Math.floor(date.getUTCMonth() / 3) + 1} ${date.getUTCFullYear()}`;
};

/** A month written out, for the tooltip of a monthly series: «agosto de 2024». */
const longMonth = (value: string): string => {
  const date = asDate(value);
  return `${MONTH_NAME[date.getUTCMonth()] ?? ''} de ${date.getUTCFullYear()}`;
};
const number = (value: number, decimals = 2): string =>
  value.toLocaleString('es-BO', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });

/**
 * Drag across a chart to zoom into those dates.
 *
 * Press anywhere on the plot and a line marks where you started; keep the
 * button down and it opens into a band that follows the pointer; let go and the
 * chart redraws to that stretch alone. It is the gesture a reader already knows
 * from every trading terminal, and it answers the question a fixed period
 * control cannot: "what happened between those two weeks in particular".
 *
 * The right button works as well as the left, because that is the one people
 * reach for, and the context menu is suppressed only while a drag is in
 * progress — a reader who right-clicks without dragging still gets their menu.
 *
 * A drag that covers fewer than two readings is treated as a click and clears
 * the zoom instead of setting one: pinching the chart to a single day would
 * leave nothing to look at and no obvious way back.
 */
export interface RangeZoom {
  /** The rows the chart should draw: the whole series, or the chosen stretch. */
  visible: <T>(rows: readonly T[]) => T[];
  /** Whether a stretch is currently chosen. */
  zoomed: boolean;
  /** The band being dragged right now, if any. */
  marking: { from: string; to: string } | null;
  /** The labels bounding the chosen stretch, for the caption. */
  bounds: { from: string; to: string } | null;
  begin: (label?: unknown) => void;
  drag: (label?: unknown) => void;
  finish: () => void;
  reset: () => void;
  /** Acerca el gráfico a un tramo, por sus rótulos. */
  apply: (from: string, to: string) => void;
}

export function useRangeZoom(
  labels: readonly string[],
  /**
   * Con esto, soltar el arrastre no acerca: entrega el tramo marcado (o `null` tras un clic) y
   * quien llama decide. Acercar queda a un paso, con `apply`.
   */
  onSelect?: (range: { from: string; to: string } | null) => void,
): RangeZoom {
  const [anchor, setAnchor] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [range, setRange] = useState<[number, number] | null>(null);

  const at = (label: string): number => labels.indexOf(label);
  /*
   * `labels` son todas las fechas de la serie, así que sus índices ya son absolutos: un
   * acercamiento dentro de otro no suma desplazamientos (sumarlos saltaba a otras fechas).
   */
  const apply = (from: string, to: string): void => {
    const low = at(from);
    const high = at(to);
    if (low >= 0 && high - low >= 2) setRange([low, high]);
  };

  return {
    zoomed: range !== null,
    bounds:
      range && labels[range[0]] && labels[range[1]]
        ? { from: labels[range[0]] as string, to: labels[range[1]] as string }
        : null,
    marking: anchor && cursor && anchor !== cursor ? { from: anchor, to: cursor } : null,
    visible: <T,>(rows: readonly T[]): T[] =>
      range ? rows.slice(range[0], range[1] + 1) : [...rows],
    begin: (label?: unknown) => {
      // The axis holds dates, but Recharts types the active label as a string
      // or a number; anything that is not one of our labels is ignored.
      if (typeof label !== 'string') return;
      setAnchor(label);
      setCursor(label);
    },
    drag: (label?: unknown) => {
      if (anchor && typeof label === 'string') setCursor(label);
    },
    finish: () => {
      if (anchor && cursor) {
        const edges = [at(anchor), at(cursor)].sort((left, right) => left - right);
        const low = edges[0] ?? -1;
        const high = edges[1] ?? -1;
        const from = labels[low];
        const to = labels[high];
        const wide = low >= 0 && high - low >= 2 && from !== undefined && to !== undefined;
        if (onSelect) onSelect(wide ? { from, to } : null);
        else if (wide) apply(from, to);
      }
      setAnchor(null);
      setCursor(null);
    },
    reset: () => setRange(null),
    apply,
  };
}

/** The band a drag is painting, drawn over the series it is selecting. */
export function ZoomBand({ zoom }: { zoom: RangeZoom }) {
  if (!zoom.marking) return null;
  return (
    <ReferenceArea
      x1={zoom.marking.from}
      x2={zoom.marking.to}
      strokeOpacity={0.9}
      stroke="var(--ink-faint)"
      fill="var(--ink)"
      fillOpacity={0.08}
    />
  );
}

/** The way back out, shown only once there is somewhere to go back to. */
export function ZoomExit({
  zoom,
  format,
}: {
  zoom: RangeZoom;
  format?: (label: string) => string;
}) {
  if (!zoom.zoomed || !zoom.bounds) return null;
  const say = format ?? ((label: string) => label);
  return (
    <button type="button" className="zoom-exit" onClick={zoom.reset}>
      <Icon name="refrescar" size={13} />
      {say(zoom.bounds.from)} → {say(zoom.bounds.to)} · ver todo
    </button>
  );
}

/**
 * The box a chart is drawn in, and the one place the context menu is refused.
 *
 * Readers reach for the right button to drag a range — it is what a trading
 * terminal trains them to do — and the browser answers with its own menu
 * instead. Suppressing it here, over the plot and nowhere else, lets either
 * button paint the band. Everywhere else on the page the menu still works,
 * including on the text and links inside these panels.
 */
function Frame({ children, tall }: { children: React.ReactElement; tall?: boolean }) {
  return (
    <div
      className={tall ? 'chart-frame chart-frame-tall' : 'chart-frame'}
      onContextMenu={(event) => event.preventDefault()}
    >
      <ResponsiveContainer width="100%" height="100%">
        {children}
      </ResponsiveContainer>
    </div>
  );
}

export interface TooltipRow {
  name: string;
  value: string;
  /** El color de la serie, dibujado como trazo corto delante del nombre. */
  color?: string;
}

/**
 * Lo que dice el gráfico cuando el lector apunta.
 *
 * Tres reglas, y ninguna es de estilo. La cifra manda y el rótulo la sigue,
 * porque quien apunta ya sabe qué serie mira y lo que le falta es el número.
 * La serie se identifica con un trazo de su color delante del nombre, no
 * pintando el nombre —un ámbar como texto no se lee—. Y el tooltip AÑADE: todo
 * lo que enseña está también en el eje, en una etiqueta directa o en la tabla,
 * porque un valor que solo existe al pasar el ratón no existe para quien lee
 * con teclado, imprime o mira una captura.
 */
export function TooltipShell({
  label,
  rows,
  note,
}: {
  label: string;
  rows: Array<TooltipRow>;
  note?: string;
}) {
  return (
    <div className="tooltip">
      <div className="t-date">{label}</div>
      {rows.map((row) => (
        <div className="t-row" key={row.name}>
          <span>
            {row.color ? <i className="t-key" style={{ color: row.color }} /> : null}
            {row.name}
          </span>
          <strong>{row.value}</strong>
        </div>
      ))}
      {note ? <div className="t-note">{note}</div> : null}
    </div>
  );
}

/**
 * Las tres series del tipo de cambio, nombradas.
 *
 * Este gráfico llevaba tres líneas y ninguna clave: las dos del paralelo
 * comparten tono y se distinguen solo por el trazo, así que un lector que
 * llegaba por primera vez tenía que pasar el ratón por encima para saber cuál
 * era la compra y cuál la venta —y quien imprimía la página no podía saberlo
 * nunca—.
 */
const RATE_KEY: ReadonlyArray<LegendItem> = [
  { color: 'var(--official)', label: 'Oficial', shape: 'line' },
  { color: 'var(--parallel)', label: 'Paralelo · compra', shape: 'line' },
  { color: 'var(--parallel)', label: 'Paralelo · venta', shape: 'line', dashed: true },
];

/**
 * A rate against time, with the market's two published sides and, where it
 * exists, the administered rate.
 */
export function RateChart({
  data,
  tall,
  zoom: shared,
}: {
  data: RatePoint[];
  tall?: boolean;
  /**
   * A zoom owned by the panel rather than by this chart.
   *
   * The exchange-rate panel draws the same dates as a line and as candles, and
   * a reader who drags a stretch on one and then switches expects to still be
   * looking at it. A zoom that lives inside one chart cannot be honoured by the
   * other, so the panel holds it and both are handed the same one.
   */
  zoom?: RangeZoom;
}) {
  useDatosDeFigura(
    () => ({
      etiqueta: 'Tipo de cambio',
      unidad: 'Bs por USD',
      columnas: ['Fecha', 'Paralelo · compra (Bs)', 'Paralelo · venta (Bs)', 'Oficial (Bs)'],
      filas: data.map((p) => [
        p.date,
        celda(p.parallelBuy),
        celda(p.parallelSell),
        celda(p.official),
      ]),
    }),
    [data],
  );
  const own = useRangeZoom(data.map((point) => point.date));
  const zoom = shared ?? own;
  const shown = zoom.visible(data);
  const domain = fittedDomain(
    shown.flatMap((point) =>
      [point.parallelBuy, point.parallelSell, point.official].filter(
        (value): value is number => typeof value === 'number',
      ),
    ),
  );

  const renderTooltip = ({ active, payload, label }: TooltipRender) => {
    if (!active || !payload?.length || typeof label !== 'string') return null;
    const point = payload[0]?.payload as RatePoint | undefined;
    const rows = [
      { name: 'Paralelo compra', value: point?.parallelBuy, color: 'var(--parallel)' },
      { name: 'Paralelo venta', value: point?.parallelSell, color: 'var(--parallel)' },
      { name: 'Oficial', value: point?.official, color: 'var(--official)' },
    ]
      .filter(
        (row): row is { name: string; value: number; color: string } =>
          typeof row.value === 'number',
      )
      .map((row) => ({
        name: row.name,
        value: `${number(row.value, 4)} Bs/USD`,
        color: row.color,
      }));

    return (
      <TooltipShell
        label={longDate.format(asDate(label))}
        rows={rows}
        {...(point?.archived ? { note: 'Incluye serie de promedio diario' } : {})}
      />
    );
  };

  /*
   * El punto del final de cada línea, con su anillo de superficie.
   *
   * Es el único punto que se dibuja: marcar los mil y pico días llenaría el
   * gráfico de puntos y no diría nada, pero el último es la lectura de hoy —la
   * cifra por la que se abre este panel— y sin él la línea se acaba en el aire.
   * El anillo del color del panel lo separa de la línea que cruza por detrás.
   */
  const last = shown.at(-1);
  const endDot = (key: 'official' | 'parallelBuy', color: string) =>
    last && typeof last[key] === 'number' ? (
      <ReferenceDot x={last.date} y={last[key] as number} r={4.5} fill={color} {...DOT_RING} />
    ) : null;

  return (
    <div className="chart-stack">
      <ZoomExit zoom={zoom} format={(label) => longDate.format(asDate(label))} />
      <Frame {...(tall ? { tall: true } : {})}>
        <ComposedChart
          data={shown}
          margin={{ top: 10, right: 14, bottom: 4, left: 4 }}
          onMouseDown={(event) => zoom.begin(event?.activeLabel)}
          onMouseMove={(event) => zoom.drag(event?.activeLabel)}
          onMouseUp={zoom.finish}
          onMouseLeave={zoom.finish}
        >
          <defs>
            {/*
             * Un lavado, no un bloque. El relleno de un área está para decir
             * de qué lado del eje vive la línea, no para competir con ella: a
             * 18 % el azul pesaba más que el trazo que es el dato.
             */}
            <linearGradient id="fillOfficial" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--official)" stopOpacity={0.1} />
              <stop offset="100%" stopColor="var(--official)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid {...GRID} />
          <XAxis dataKey="date" tickFormatter={shortLabel} minTickGap={52} {...AXIS} />
          <YAxis
            domain={domain}
            tickCount={tickCountOf(domain)}
            width={54}
            tickFormatter={(value) => number(value, axisDecimals(domain, 2))}
            {...AXIS}
          />
          <Tooltip content={renderTooltip} cursor={{ stroke: 'var(--rule)', strokeWidth: 1 }} />
          <Area
            type={CURVA}
            dataKey="official"
            name="Oficial"
            stroke="var(--official)"
            strokeWidth={2}
            fill="url(#fillOfficial)"
            dot={false}
            connectNulls
            animationDuration={MOTION.duration}
            animationEasing={MOTION.easing}
          />
          <Line
            type={CURVA}
            dataKey="parallelBuy"
            name="Paralelo compra"
            stroke="var(--parallel)"
            strokeWidth={2}
            dot={false}
            connectNulls
            animationDuration={MOTION.duration}
            animationEasing={MOTION.easing}
          />
          <Line
            type={CURVA}
            dataKey="parallelSell"
            name="Paralelo venta"
            stroke="var(--parallel)"
            strokeWidth={1.4}
            strokeDasharray="4 3"
            dot={false}
            connectNulls
            animationDuration={MOTION.duration}
            animationEasing={MOTION.easing}
          />
          {endDot('official', 'var(--official)')}
          {endDot('parallelBuy', 'var(--parallel)')}
          <ZoomBand zoom={zoom} />
        </ComposedChart>
      </Frame>
      <ChartLegend items={RATE_KEY} />
    </div>
  );
}

export function GapChart({ data, tall }: { data: GapChartPoint[]; tall?: boolean }) {
  useDatosDeFigura(
    () => ({
      etiqueta: 'Brecha cambiaria',
      unidad: '% sobre el oficial',
      columnas: ['Fecha', 'Brecha cambiaria (%)'],
      filas: data.map((p) => [p.date, celda(p.gapPercent)]),
    }),
    [data],
  );
  const zoom = useRangeZoom(data.map((point) => point.date));
  const shown = zoom.visible(data);
  const domain = fittedDomain([0, ...shown.map((point) => point.gapPercent)]);
  const renderTooltip = ({ active, payload, label }: TooltipRender) => {
    if (!active || !payload?.length || typeof label !== 'string') return null;
    const point = payload[0]?.payload as GapChartPoint | undefined;
    if (!point) return null;
    return (
      <TooltipShell
        label={longDate.format(asDate(label))}
        rows={[{ name: 'Brecha', value: `${number(point.gapPercent)} %` }]}
      />
    );
  };

  return (
    <>
      <ZoomExit zoom={zoom} format={(label) => longDate.format(asDate(label))} />
      <Frame {...(tall ? { tall: true } : {})}>
        <ComposedChart
          data={shown}
          margin={{ top: 10, right: 14, bottom: 4, left: 4 }}
          onMouseDown={(event) => zoom.begin(event?.activeLabel)}
          onMouseMove={(event) => zoom.drag(event?.activeLabel)}
          onMouseUp={zoom.finish}
          onMouseLeave={zoom.finish}
        >
          <defs>
            <linearGradient id="fillGap" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--gap)" stopOpacity={0.12} />
              <stop offset="100%" stopColor="var(--gap)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid {...GRID} />
          <XAxis dataKey="date" tickFormatter={shortLabel} minTickGap={52} {...AXIS} />
          <YAxis
            domain={domain}
            tickCount={tickCountOf(domain)}
            width={54}
            tickFormatter={(value) => `${number(value, 0)}%`}
            {...AXIS}
          />
          <Tooltip content={renderTooltip} cursor={{ stroke: 'var(--rule)', strokeWidth: 1 }} />
          {/*
           * Parity is a real reference here, unlike on a rate axis — y es una
           * regla del eje, no un umbral que alguien eligió, así que va sólida:
           * el discontinuo dice «límite» y aquí solo dice «cero».
           */}
          <ReferenceLine y={0} stroke="var(--axis-rule)" strokeWidth={1} />
          <Area
            type={CURVA}
            dataKey="gapPercent"
            name="Brecha"
            stroke="var(--gap)"
            fill="url(#fillGap)"
            strokeWidth={2}
            dot={false}
            animationDuration={MOTION.duration}
            animationEasing={MOTION.easing}
          />
          <ZoomBand zoom={zoom} />
        </ComposedChart>
      </Frame>
    </>
  );
}

export function SpreadChart({ data }: { data: SpreadPoint[] }) {
  useDatosDeFigura(
    () => ({
      etiqueta: 'Dispersión entre plazas',
      unidad: 'Bs',
      columnas: ['Fecha', 'Dispersión entre plazas (Bs)', 'Plazas'],
      filas: data.map((p) => [p.date, celda(p.spread), celda(p.venues)]),
    }),
    [data],
  );
  const renderTooltip = ({ active, payload, label }: TooltipRender) => {
    if (!active || !payload?.length || typeof label !== 'string') return null;
    const point = payload[0]?.payload as SpreadPoint | undefined;
    if (!point) return null;
    return (
      <TooltipShell
        label={longDate.format(asDate(label))}
        rows={[{ name: 'Dispersión', value: `${number(point.spread, 4)} Bs` }]}
        {...(point.venues ? { note: `${point.venues} plazas cotizando` } : {})}
      />
    );
  };

  return (
    <Frame>
      <ComposedChart data={data} margin={{ top: 10, right: 14, bottom: 4, left: 4 }}>
        <defs>
          <linearGradient id="fillSpread" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--parallel)" stopOpacity={0.12} />
            <stop offset="100%" stopColor="var(--parallel)" stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid {...GRID} />
        <XAxis dataKey="date" tickFormatter={shortLabel} minTickGap={52} {...AXIS} />
        <YAxis width={54} tickFormatter={(value) => number(value, 2)} {...AXIS} />
        <Tooltip content={renderTooltip} cursor={{ stroke: 'var(--rule)', strokeWidth: 1 }} />
        <Area
          type={CURVA}
          dataKey="spread"
          name="Dispersión"
          stroke="var(--parallel)"
          fill="url(#fillSpread)"
          strokeWidth={2}
          dot={false}
          animationDuration={MOTION.duration}
          animationEasing={MOTION.easing}
        />
      </ComposedChart>
    </Frame>
  );
}

/**
 * An annual series on its own axis.
 *
 * Small enough to sit in a grid of its peers, because a macroeconomic reading
 * is understood against its own history, not against another indicator's scale.
 */
export function MacroChart({
  data,
  unit,
  tone,
  label: seriesName,
}: {
  data: MacroSeriesPoint[];
  unit: string;
  tone: string;
  /**
   * Cómo se llama la línea, para la clave de abajo y para el emergente.
   *
   * Sin él el emergente decía «Valor», que es lo que ya se sabe de cualquier
   * número de un gráfico, y la línea no tenía nombre en ninguna parte: en una
   * fila de dos paneles el lector no puede decir cuál de los dos títulos manda
   * sobre cuál dibujo. Opcional porque los paneles macro más viejos llevan el
   * nombre en su propio pie; donde se pasa, se dibuja la clave.
   */
  label?: string;
}) {
  useDatosDeFigura(
    () => ({
      unidad: unit,
      etiqueta: seriesName,
      columnas: ['Periodo', seriesName ? `${seriesName} (${unit})` : `Valor (${unit})`],
      filas: data.map((p) => [p.period, celda(p.value)]),
    }),
    [data, unit, seriesName],
  );
  const zoom = useRangeZoom(data.map((point) => point.period));
  const shown = zoom.visible(data);
  const domain = fittedDomain(shown.map((point) => point.value));
  /*
   * Una magnitud grande se abrevia lleve la unidad que lleve.
   *
   * Sólo se abreviaba en dólares, porque hasta ahora las demás series de este
   * gráfico eran porcentajes y tasas. El primer panel con una magnitud grande
   * en otra unidad —el PIB departamental, en miles de bolivianos— destapó lo
   * que faltaba: el eje tiene un ancho fijo y una etiqueta de doce caracteres
   * se **recorta por la izquierda**, así que «10.830.820,6» salía dibujado como
   * «30.820,6». Tres marcas distintas del eje mostraban el mismo número y
   * ninguna era el suyo, que es peor que no rotular. El ancho subió de 46 a 54
   * en el mismo arreglo, porque abreviar acorta la etiqueta pero no la hace
   * corta.
   */
  const compact = (value: number): string =>
    unit === 'USD' || Math.abs(value) >= 1_000_000
      ? Math.abs(value) >= 1_000_000_000
        ? `${number(value / 1_000_000_000, 1)} MM`
        : `${number(value / 1_000_000, 0)} M`
      : number(value, 1);

  /*
   * En el eje, los decimales son los del paso y no uno fijo: con un paso de 1.000 se
   * leía «4.000,0 · 5.000,0», y con uno de 1 «1,0 · 2,0». El emergente conserva el decimal.
   */
  // Una sola escala para todo el eje, decidida por su tope: antes cada marca elegía la suya y
  // un eje que llegaba al millón se leía «800.000 · 1 M».
  const tope = Math.max(Math.abs(domain[0]), Math.abs(domain[1]));
  const escala = tope >= 1e10 ? 1e9 : unit === 'USD' || tope >= 1e6 ? 1e6 : 1;
  const sufijo = escala === 1e9 ? ' MM' : ' M';
  const paso = (domain[1] - domain[0]) / Math.max(1, tickCountOf(domain) - 1);
  const decimalesEscalados = [0, 1, 2].find(
    (d) => Math.abs((paso / escala) * 10 ** d - Math.round((paso / escala) * 10 ** d)) < 1e-6,
  );
  const axisTick = (value: number): string =>
    escala === 1
      ? number(value, axisDecimals(domain, 1))
      : `${number(value / escala, decimalesEscalados ?? 2)}${sufijo}`;

  const renderTooltip = ({ active, payload, label }: TooltipRender) => {
    if (!active || !payload?.length || typeof label !== 'string') return null;
    const point = payload[0]?.payload as MacroSeriesPoint | undefined;
    if (!point) return null;
    return (
      <TooltipShell
        label={label}
        rows={[{ name: seriesName ?? 'Valor', value: compact(point.value) }]}
      />
    );
  };

  return (
    <div className="chart-stack">
      <ZoomExit zoom={zoom} />
      <div
        className="chart-frame chart-frame-small"
        onContextMenu={(event) => event.preventDefault()}
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={shown}
            margin={{ top: 8, right: 6, bottom: 0, left: 0 }}
            onMouseDown={(event) => zoom.begin(event?.activeLabel)}
            onMouseMove={(event) => zoom.drag(event?.activeLabel)}
            onMouseUp={zoom.finish}
            onMouseLeave={zoom.finish}
          >
            <CartesianGrid {...GRID} />
            <XAxis dataKey="period" minTickGap={34} {...AXIS} />
            <YAxis
              domain={domain}
              tickCount={tickCountOf(domain)}
              width={54}
              tickFormatter={axisTick}
              {...AXIS}
            />
            <Tooltip content={renderTooltip} cursor={{ stroke: 'var(--rule)', strokeWidth: 1 }} />
            {domain[0] < 0 ? (
              <ReferenceLine y={0} stroke="var(--axis-rule)" strokeWidth={1} />
            ) : null}
            <Line
              type={CURVA}
              dataKey="value"
              stroke={tone}
              strokeWidth={2}
              dot={false}
              animationDuration={MOTION.duration}
              animationEasing={MOTION.easing}
            />
            <ZoomBand zoom={zoom} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {seriesName ? (
        <ChartLegend items={lineLegend([{ label: `${seriesName} (${unit})`, tone }])} />
      ) : null}
    </div>
  );
}

/**
 * The shape of a series behind its headline figure.
 *
 * No axes and no labels: it answers "which way has this been going", which is
 * the only question a number on a card leaves open.
 */
export function Sparkline({ data, tone }: { data: number[]; tone: string }) {
  const points = data.map((value, index) => ({ index, value }));
  return (
    <div className="sparkline">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={points} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
          <YAxis domain={fittedDomain(data)} hide />
          <Line
            type={CURVA}
            dataKey="value"
            stroke={tone}
            strokeWidth={1.6}
            dot={false}
            animationDuration={MOTION.duration}
            animationEasing={MOTION.easing}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

/* Econometric views ------------------------------------------------------ */

export interface SeriesPoint {
  date: string;
  value: number;
}

/**
 * One series against time, in whichever mark suits what it measures.
 *
 * A single component rather than four, so a rolling correlation and a rolling
 * volatility cannot drift apart in axis treatment, tooltip or timing. The mark
 * changes; the language does not.
 */
export function SeriesChart({
  data,
  kind,
  tone,
  unit,
  label: seriesName,
  decimals = 2,
  zeroLine,
  boundary,
  domain,
  height,
}: {
  data: SeriesPoint[];
  kind: 'line' | 'area' | 'bar';
  tone: string;
  unit: string;
  /**
   * Qué es esta serie, para la clave de abajo y para el emergente.
   *
   * Sin él el emergente decía «Valor» y el dibujo no decía nada: en una fila de
   * dos paneles —volatilidad al lado de distribución, correlación al lado de
   * caída— nada ataba cada trazo a su título, y menos al imprimir, donde el
   * emergente no existe. Opcional para no romper las llamadas que aún no lo
   * pasan; donde se pasa, se dibuja la clave.
   */
  label?: string;
  decimals?: number;
  /** Draw the zero reference, where crossing it means something. */
  zeroLine?: boolean;
  /** Day the measurement method changes, marked so it is not read as a signal. */
  boundary?: string | null;
  domain?: [number, number];
  height?: 'small' | 'normal' | 'tall';
}) {
  useDatosDeFigura(
    () => ({
      unidad: unit,
      etiqueta: seriesName,
      columnas: ['Fecha', seriesName ? `${seriesName} (${unit})` : `Valor (${unit})`],
      filas: data.map((p) => [p.date, celda(p.value)]),
    }),
    [data, unit, seriesName],
  );
  const gradientId = `grad-${tone.replace(/[^a-z]/gu, '')}-${kind}`;
  const values = data.map((point) => point.value);
  const zoom = useRangeZoom(data.map((point) => point.date));
  const shown = zoom.visible(data);
  /*
   * Una barra se lee por su largo, y un largo solo es honesto si parte de cero: con el eje
   * «ajustado» las recalificaciones de 14.000 y de 31.000 parecían tener una razón de 1 a 20.
   */
  const axisDomain = domain ?? fittedDomain(kind === 'bar' ? [0, ...values] : values);
  /** Una serie con un dato por año (todos en 1.º de enero) rotula años, no «ene ’17». */
  const yearly = data.length > 1 && data.every((point) => point.date.endsWith('-01-01'));
  const sayTick = (value: string): string => (yearly ? value.slice(0, 4) : shortLabel(value));
  const sayWhen = (value: string): string =>
    yearly ? value.slice(0, 4) : longDate.format(asDate(value));
  /*
   * Rotulación selectiva: el máximo, el mínimo y el último dato llevan su cifra sobre la barra;
   * el resto se lee en el eje y en el emergente. Una cifra sobre cada barra se pisa en medio
   * panel y convierte el dibujo en una tabla con barras.
   */
  const labelled = kind === 'bar' && shown.length > 2 && shown.length <= 14;
  const marked = new Set<number>();
  if (labelled) {
    const high = values.length ? Math.max(...shown.map((point) => point.value)) : 0;
    const low = values.length ? Math.min(...shown.map((point) => point.value)) : 0;
    marked.add(shown.findIndex((point) => point.value === high));
    marked.add(shown.findIndex((point) => point.value === low));
    marked.add(shown.length - 1);
  }

  const renderTooltip = ({ active, payload, label }: TooltipRender) => {
    if (!active || !payload?.length || typeof label !== 'string') return null;
    const point = payload[0]?.payload as SeriesPoint | undefined;
    if (!point) return null;
    return (
      <TooltipShell
        label={sayWhen(label)}
        rows={[{ name: seriesName ?? 'Valor', value: `${number(point.value, decimals)} ${unit}` }]}
      />
    );
  };

  /** Dónde cae la frontera dentro de lo que se está dibujando, de 0 a 1. */
  const boundaryAt = boundary ? shown.findIndex((point) => point.date === boundary) : -1;
  const boundaryLate = boundaryAt >= 0 && shown.length > 1 && boundaryAt / shown.length > 0.62;

  const frameClass =
    height === 'tall'
      ? 'chart-frame chart-frame-tall'
      : height === 'small'
        ? 'chart-frame chart-frame-small'
        : 'chart-frame';

  return (
    <div className="chart-stack">
      <ZoomExit zoom={zoom} format={(label) => sayWhen(label)} />
      <div className={frameClass} onContextMenu={(event) => event.preventDefault()}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={shown}
            margin={{ top: labelled ? 22 : 10, right: 14, bottom: 4, left: 4 }}
            onMouseDown={(event) => zoom.begin(event?.activeLabel)}
            onMouseMove={(event) => zoom.drag(event?.activeLabel)}
            onMouseUp={zoom.finish}
            onMouseLeave={zoom.finish}
          >
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={tone} stopOpacity={0.12} />
                <stop offset="100%" stopColor={tone} stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid {...GRID} />
            <XAxis
              dataKey="date"
              tickFormatter={sayTick}
              minTickGap={yearly ? 24 : 52}
              interval={yearly && shown.length <= 14 ? 0 : 'preserveEnd'}
              {...AXIS}
            />
            <YAxis
              domain={axisDomain}
              tickCount={tickCountOf(axisDomain)}
              width={54}
              tickFormatter={(value) =>
                number(value, axisDecimals(axisDomain, decimals === 0 ? 0 : 1))
              }
              {...AXIS}
            />
            <Tooltip content={renderTooltip} cursor={{ stroke: 'var(--rule)', strokeWidth: 1 }} />
            {zeroLine ? <ReferenceLine y={0} stroke="var(--axis-rule)" strokeWidth={1} /> : null}
            {boundary ? (
              <ReferenceLine
                x={boundary}
                stroke="var(--axis-rule)"
                strokeDasharray="2 4"
                label={{
                  value: 'cambio de método',
                  position: boundaryLate ? 'insideTopRight' : 'insideTopLeft',
                  fontSize: 11,
                  fill: 'var(--axis-ink)',
                }}
              />
            ) : null}
            {kind === 'bar' ? (
              /*
               * Opaca y con tope de grosor, no traslúcida y a toda la banda.
               * Bajar la opacidad de una barra para «suavizarla» la pone a
               * medio camino del fondo y hace que dos barras que se solapan
               * mientan sobre su valor; lo que la suaviza es ser delgada.
               */
              <Bar
                dataKey="value"
                fill={tone}
                maxBarSize={labelled ? 30 : BAR_CAP}
                radius={[6, 6, 0, 0]}
                isAnimationActive
                animationDuration={MOTION.duration}
                animationEasing={MOTION.easing}
              >
                {labelled ? (
                  <LabelList
                    dataKey="value"
                    content={(props: unknown) => {
                      const { x, y, width, value, index } = props as {
                        x: number;
                        y: number;
                        width: number;
                        value: number;
                        index: number;
                      };
                      if (!marked.has(index) || typeof value !== 'number') return null;
                      return (
                        <text
                          x={x + width / 2}
                          y={y - 7}
                          textAnchor="middle"
                          fontSize={12}
                          fontWeight={600}
                          fill="var(--ink)"
                          style={{ fontVariantNumeric: 'tabular-nums' }}
                        >
                          {number(value, decimals)}
                        </text>
                      );
                    }}
                  />
                ) : null}
              </Bar>
            ) : kind === 'area' ? (
              <Area
                type={CURVA}
                dataKey="value"
                stroke={tone}
                strokeWidth={2}
                fill={`url(#${gradientId})`}
                dot={false}
                animationDuration={MOTION.duration}
                animationEasing={MOTION.easing}
              />
            ) : (
              <Line
                type={CURVA}
                dataKey="value"
                stroke={tone}
                strokeWidth={2}
                dot={false}
                animationDuration={MOTION.duration}
                animationEasing={MOTION.easing}
              />
            )}
            <ZoomBand zoom={zoom} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {seriesName ? (
        <ChartLegend
          items={
            kind === 'bar'
              ? [{ color: tone, label: unit ? `${seriesName} (${unit})` : seriesName }]
              : lineLegend([{ label: unit ? `${seriesName} (${unit})` : seriesName, tone }])
          }
        />
      ) : null}
    </div>
  );
}

export interface HistogramBucket {
  bin: string;
  count: number;
  tail: boolean;
}

/**
 * The distribution of daily returns.
 *
 * The buckets below the fifth percentile are drawn apart, because the tail is
 * the part of this shape an analyst is looking for and reading it off a uniform
 * bar chart means counting.
 */
export function Histogram({ data }: { data: HistogramBucket[] }) {
  useDatosDeFigura(
    () => ({
      etiqueta: 'Distribución',
      columnas: ['Intervalo', 'Cantidad', 'Cola'],
      filas: data.map((b) => [b.bin, celda(b.count), b.tail ? 'sí' : 'no']),
    }),
    [data],
  );
  const renderTooltip = ({ active, payload }: TooltipRender) => {
    if (!active || !payload?.length) return null;
    const point = payload[0]?.payload as HistogramBucket | undefined;
    if (!point) return null;
    return (
      <TooltipShell
        label={`${point.bin} %`}
        rows={[
          {
            name: point.tail ? 'Días (cola inferior)' : 'Días',
            value: String(point.count),
            color: point.tail ? 'var(--up)' : 'var(--official)',
          },
        ]}
        {...(point.tail ? { note: 'Cola inferior (5 %)' } : {})}
      />
    );
  };

  return (
    <div className="chart-stack">
      <div className="chart-frame">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 10, right: 14, bottom: 4, left: 4 }}>
            <CartesianGrid {...GRID} />
            <XAxis dataKey="bin" minTickGap={26} {...AXIS} />
            <YAxis width={44} allowDecimals={false} {...AXIS} />
            <Tooltip content={renderTooltip} cursor={{ fill: 'var(--rule-soft)' }} />
            <Bar
              dataKey="count"
              maxBarSize={BAR_CAP}
              radius={[4, 4, 0, 0]}
              animationDuration={MOTION.duration}
              animationEasing={MOTION.easing}
            >
              {data.map((bucket) => (
                /*
                 * Énfasis, no dos series: la cola es el hallazgo y el resto es
                 * el contexto contra el que se lee. Las dos opacidades que
                 * había antes decían lo mismo dos veces y dejaban el cuerpo de
                 * la distribución medio borrado; el peso lo lleva el color.
                 */
                <Cell key={bucket.bin} fill={bucket.tail ? 'var(--up)' : 'var(--official)'} />
              ))}
            </Bar>
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <ChartLegend items={TAIL_KEY} />
    </div>
  );
}

/** Los dos colores del histograma, nombrados bajo el dibujo. */
const TAIL_KEY: ReadonlyArray<LegendItem> = [
  { color: 'var(--up)', label: 'Cola inferior (peor 5 % de las jornadas)' },
  { color: 'var(--official)', label: 'Resto de las jornadas' },
];

export interface CandlePoint {
  period: string;
  open: number;
  close: number;
}

/**
 * Year-on-year change as candles.
 *
 * Each candle spans from the previous year's level to this one's, so its body
 * IS the annual change: tall means the series moved a lot, and the colour says
 * which way. A line answers "what was the level"; this answers "what did the
 * year do", which is the question an annual series is usually asked.
 *
 * Drawn rather than composed from a chart library's OHLC series, because what
 * is wanted here is two numbers a year and not a trading instrument.
 */
export function YearCandles({ data, unit }: { data: CandlePoint[]; unit: string }) {
  useDatosDeFigura(
    () => ({
      etiqueta: 'Velas por año',
      unidad: unit,
      columnas: ['Periodo', `Apertura (${unit})`, `Cierre (${unit})`],
      filas: data.map((c) => [c.period, celda(c.open), celda(c.close)]),
    }),
    [data, unit],
  );
  const [hover, setHover] = useState<number | null>(null);

  if (data.length < 2) {
    return <div className="callout">Se necesitan al menos dos años para comparar.</div>;
  }

  const width = 1000;
  const height = 132;
  const covered = `${data[0]?.period ?? ''} a ${data.at(-1)?.period ?? ''}`;
  const values = data.flatMap((point) => [point.open, point.close]);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low || 1;
  const pad = 10;
  const scale = (value: number): number =>
    height - pad - ((value - low) / span) * (height - pad * 2);

  const step = width / data.length;
  const body = Math.min(step * 0.6, 20);
  const shown = hover === null ? null : data[hover];
  /*
   * The change the candle draws, stated as the reader reads it. A body is only
   * a length until it says how much: the percentage is what an economist quotes
   * and the points are what the axis shows, so the label carries both.
   */
  const move =
    shown && shown.open !== 0 ? ((shown.close - shown.open) / Math.abs(shown.open)) * 100 : null;

  return (
    <div className="candles">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Cambio anual de la serie, ${data.length} años, de ${covered}, en ${unit}. Cada vela va del nivel del año anterior al de ese año.`}
        onMouseLeave={() => setHover(null)}
      >
        <line x1="0" y1={height - pad} x2={width} y2={height - pad} className="candle-axis" />
        {data.map((point, index) => {
          const centre = step * (index + 0.5);
          const top = scale(Math.max(point.open, point.close));
          const bottom = scale(Math.min(point.open, point.close));
          const rising = point.close >= point.open;
          return (
            <g
              key={point.period}
              className={rising ? 'candle candle-up' : 'candle candle-down'}
              onMouseEnter={() => setHover(index)}
            >
              {/* A full-height target: a two-pixel body is not something a
                  pointer can be expected to find. */}
              <rect
                x={centre - step / 2}
                y={0}
                width={step}
                height={height}
                className="candle-hit"
              />
              <line x1={centre} y1={top} x2={centre} y2={bottom} className="candle-wick" />
              <rect
                x={centre - body / 2}
                y={top}
                width={body}
                height={Math.max(bottom - top, 1.2)}
              />
              {hover === index ? (
                <rect
                  x={centre - step / 2}
                  y={0}
                  width={step}
                  height={height}
                  className="candle-lit"
                />
              ) : null}
            </g>
          );
        })}
      </svg>
      {shown ? (
        <div className="candle-tip">
          <b>{shown.period}</b>
          <span className={move !== null && move >= 0 ? 'delta-up' : 'delta-down'}>
            {move === null
              ? '—'
              : `${move > 0 ? '+' : ''}${move.toLocaleString('es-BO', {
                  minimumFractionDigits: 1,
                  maximumFractionDigits: 1,
                })} %`}
          </span>
          <span className="candle-tip-detail">
            {number(shown.open, 2)} → {number(shown.close, 2)} {unit}
          </span>
        </div>
      ) : (
        <div className="candle-foot">
          <span>{data[0]?.period}</span>
          <span className="candle-scale">
            {low.toLocaleString('es-BO', { maximumFractionDigits: 2 })} –{' '}
            {high.toLocaleString('es-BO', { maximumFractionDigits: 2 })} {unit}
          </span>
          <span>{data.at(-1)?.period}</span>
        </div>
      )}
    </div>
  );
}

/*
 * La forma de una vela vive en `@/lib/candles` junto con la agregación que la
 * produce, porque el paralelo, las fichas por riel y el nivel real la piden
 * los tres. Se reexporta desde aquí para que quien importa el dibujo no tenga
 * que saber dónde está el cálculo.
 */
export type { DayCandle } from '@/lib/candles';

/**
 * The parallel dollar as one candle per session.
 *
 * Built from exactly what the source publishes and nothing more. It quotes two
 * prices a day — the two sides it labels `buy` and `sell` — so the day's range
 * is those two, and the body runs from yesterday's mid-point to today's. That
 * is a real high, a real low and a real change, which is what a candle is for.
 *
 * It is NOT an intraday candle and the caption says so. A true one would need
 * the ticks inside the session and the observatory holds one reading a day;
 * drawing four numbers from a single quote and calling it OHLC would be an
 * invention dressed as a market chart.
 *
 * The wick is the published spread, so a day where the two sides diverged shows
 * a long wick — which is exactly when the parallel market is under strain.
 */
export function DayCandles({ data, unit }: { data: DayCandle[]; unit: string }) {
  useDatosDeFigura(
    () => ({
      etiqueta: 'Velas por jornada',
      unidad: unit,
      columnas: [
        'Fecha',
        `Apertura (${unit})`,
        `Cierre (${unit})`,
        `Máximo (${unit})`,
        `Mínimo (${unit})`,
      ],
      filas: data.map((c) => [c.date, celda(c.open), celda(c.close), celda(c.high), celda(c.low)]),
    }),
    [data, unit],
  );
  const [hover, setHover] = useState<number | null>(null);

  if (data.length < 2) {
    return <div className="callout">Se necesitan al menos dos jornadas para comparar.</div>;
  }

  /*
   * A fixed drawing space, and a body that cannot become a slab.
   *
   * The box is stretched to whatever width the panel takes, so its own width
   * decides how much every horizontal length is magnified. Sizing it per candle
   * made that factor depend on how many there were: thirteen weekly candles
   * across a wide screen came out as hundred-pixel slabs wider than they were
   * tall, which is not a candle. A thousand units is close to the panel's real
   * width, so the stretch stays near 1:1, and the body is capped so a short
   * selection draws candles rather than blocks.
   */
  const width = 1000;
  const height = 260;
  const covered = `${data[0]?.date ?? ''} a ${data.at(-1)?.date ?? ''}`;
  const values = data.flatMap((point) => [point.high, point.low, point.open, point.close]);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const span = high - low || 1;
  const pad = 14;
  const scale = (value: number): number =>
    height - pad - ((value - low) / span) * (height - pad * 2);

  const step = width / data.length;
  /** Square, like a real candle body: a rounded one is a pill at this size. */
  const body = step * 0.62;
  const shown = hover === null ? null : data[hover];
  const move = shown && shown.open !== 0 ? ((shown.close - shown.open) / shown.open) * 100 : null;

  return (
    <div className="candles">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Una vela por jornada, ${data.length} jornadas, de ${covered}, en ${unit}. El cuerpo va del punto medio de la jornada anterior al de esta; la mecha es la horquilla publicada.`}
        onMouseLeave={() => setHover(null)}
      >
        {data.map((point, index) => {
          const centre = step * (index + 0.5);
          const top = scale(Math.max(point.open, point.close));
          const bottom = scale(Math.min(point.open, point.close));
          const rising = point.close >= point.open;
          return (
            <g
              key={point.date}
              className={rising ? 'candle candle-up' : 'candle candle-down'}
              onMouseEnter={() => setHover(index)}
            >
              <rect
                x={centre - step / 2}
                y={0}
                width={step}
                height={height}
                className="candle-hit"
              />
              <line
                x1={centre}
                y1={scale(point.high)}
                x2={centre}
                y2={scale(point.low)}
                className="candle-wick"
              />
              <rect
                x={centre - body / 2}
                y={top}
                width={body}
                height={Math.max(bottom - top, 1.2)}
              />
              {hover === index ? (
                <rect
                  x={centre - step / 2}
                  y={0}
                  width={step}
                  height={height}
                  className="candle-lit"
                />
              ) : null}
            </g>
          );
        })}
      </svg>
      {shown ? (
        <div className="candle-tip">
          <b>{shown.date}</b>
          <span className={move !== null && move >= 0 ? 'delta-up' : 'delta-down'}>
            {move === null
              ? '—'
              : `${move > 0 ? '+' : ''}${move.toLocaleString('es-BO', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })} %`}
          </span>
          <span className="candle-tip-detail">
            apertura {number(shown.open, 4)} · cierre {number(shown.close, 4)} · rango{' '}
            {number(shown.low, 4)}/{number(shown.high, 4)} {unit}
          </span>
        </div>
      ) : (
        <div className="candle-foot">
          <span>{data[0]?.date}</span>
          <span className="candle-scale">
            {low.toLocaleString('es-BO', { maximumFractionDigits: 2 })} –{' '}
            {high.toLocaleString('es-BO', { maximumFractionDigits: 2 })} {unit}
          </span>
          <span>{data.at(-1)?.date}</span>
        </div>
      )}
    </div>
  );
}

/**
 * Lo que las velas dicen del tramo, en cuatro cifras debajo del dibujo.
 *
 * Un gráfico de velas se pide para un análisis variacional, y la pregunta de
 * ese análisis no es «qué nivel hay» sino «cuánto se movió, entre qué extremos
 * y cuándo se abrió más». Las tres respuestas están en las velas dibujadas y
 * aquí se leen de ellas —`candleSummary` recorre la misma lista que el SVG—,
 * así que la cifra del pie y la vela que la produce no pueden desacordarse ni
 * envejecer por separado. Nada de este pie está redactado a mano.
 *
 * La variación va de la primera apertura al último cierre, no del primer
 * cierre: la primera vela ya lleva dentro el movimiento desde la jornada
 * anterior, y contar desde su cierre le quitaría un día al tramo.
 */
export function CandleReading({
  data,
  unit,
  grouping,
  decimals = 2,
}: {
  data: readonly DayCandle[];
  unit: string;
  grouping: CandleGrouping;
  decimals?: number;
}) {
  /*
   * Con menos de dos velas el dibujo ya dice que no hay con qué comparar; un
   * resumen de una sola vela contradiría esa frase justo debajo de ella.
   */
  const summary = data.length < 2 ? null : candleSummary(data);
  if (!summary) return null;
  const each = grouping === 'SEMANA' ? 'semana' : 'jornada';
  const signedAbs = (value: number, places: number): string =>
    `${value > 0 ? '+' : value < 0 ? '−' : ''}${number(Math.abs(value), places)}`;

  return (
    <div className="stat-strip candle-reading">
      <div className="stat">
        <span className="stat-label">
          <Icon name="tendencia" size={12} />
          Variación del tramo
        </span>
        <span className={`stat-value ${summary.change >= 0 ? 'delta-up' : 'delta-down'}`}>
          {signedAbs(summary.changePercent, 2)} %
        </span>
        <span className="stat-hint">
          {signedAbs(summary.change, decimals)} {unit} · de {number(summary.open, decimals)} a{' '}
          {number(summary.close, decimals)} en {summary.count} {each}
          {summary.count === 1 ? '' : 's'}
        </span>
      </div>
      <div className="stat">
        <span className="stat-label">
          <Icon name="area" size={12} />
          Máximo del tramo
        </span>
        <span className="stat-value">{number(summary.high, decimals)}</span>
        <span className="stat-hint">
          {unit} · {each} del {summary.highOn}
        </span>
      </div>
      <div className="stat">
        <span className="stat-label">
          <Icon name="area" size={12} />
          Mínimo del tramo
        </span>
        <span className="stat-value">{number(summary.low, decimals)}</span>
        <span className="stat-hint">
          {unit} · {each} del {summary.lowOn}
        </span>
      </div>
      <div className="stat">
        <span className="stat-label">
          <Icon name="rayo" size={12} />
          Mayor amplitud
        </span>
        <span className="stat-value">{number(summary.widest.range, decimals)}</span>
        <span className="stat-hint">
          {unit} de mínimo a máximo ({number(summary.widest.rangePercent, 2)} %) · {each} del{' '}
          {summary.widest.date}
        </span>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------------------
 * The social register's charts.
 *
 * Everything above draws a series against time. These draw a breakdown at one
 * moment, because that is what a published reading is: a compiler's count of a
 * corpus in a month, never a value that moved. So there is no zoom, no drag and
 * no date axis - offering them would promise a history the source never had.
 *
 * They keep the axis, tooltip and draw animation of the charts above so the
 * section does not read as a different product.
 * ------------------------------------------------------------------------- */

export interface ShareSlice {
  name: string;
  value: number;
  /** Set where one slice is the finding rather than one of several. */
  emphasis?: boolean;
  /**
   * The numbers `value` was computed from, named, for the hover.
   *
   * A percentage on its own is a claim the reader has to take on faith: «56,7 %
   * de cobertura adversa» says nothing about whether it is 17 mentions out of
   * 30 or 4.036 out of 7.118, and those are not the same finding. Where a bar
   * is a division, its two sides travel with it and the tooltip spells the
   * division out.
   */
  parts?: ReadonlyArray<{ name: string; value: number; unit?: string }>;
  /** One line under the numbers saying what the bar means. */
  note?: string;
  /**
   * La categoría que esta barra representa, cuando se puede filtrar por ella.
   *
   * `name` es el rótulo —«Comercio exterior»— y un recuento indexado por un
   * texto de pantalla no se puede volver a convertir en un filtro. Esto es el
   * código crudo, y su ausencia es lo que distingue una barra que se toca de
   * una que sólo se lee: los tonos de un tema no son un recorte de nada.
   */
  pick?: string;
}

/**
 * A breakdown, ranked, as horizontal bars.
 *
 * Horizontal because the categories are Spanish phrases: a vertical axis would
 * either truncate them or turn them sideways. Ranked because the order is the
 * reading - nobody asks what share Instagram took without asking who took more.
 *
 * La cifra va en la punta de cada barra, y por eso el eje de valores ya no está
 * dibujado: un eje numérico existe para dar los valores que no se rotularon, y
 * aquí están todos rotulados. Dibujarlo además era pedirle al lector que
 * midiera contra una rejilla lo que ya tenía escrito al lado.
 *
 * Cuando una fila va marcada, el gráfico pasa a la forma de énfasis: la marcada
 * se queda con el color y TODAS las demás bajan al gris de contexto. Antes la
 * marcada se pintaba de rojo, que en este informe significa «adverso», así que
 * elegir una familia en el buscador la teñía de alarma sin que nadie lo hubiera
 * medido.
 */
export function ShareBars({
  data,
  tone = 'var(--official)',
  unit = '%',
  onPick,
  decimals: fixedDecimals,
  declare = true,
}: {
  data: ShareSlice[];
  tone?: string;
  unit?: string;
  /**
   * Ya no manda: el alto sale del número de filas (36 px cada una). Se conserva en la firma
   * para que las llamadas que lo pasaban —pensado para barras de 24 px— sigan compilando.
   */
  height?: number;
  /** Decimales fijos, para conteos: «13 menciones», no «13,0». */
  decimals?: number;
  /**
   * Qué hacer cuando el lector toca una barra que lleva `pick`.
   *
   * El segundo argumento dice si el gesto traía Ctrl/⌘/Mayús, igual que en el
   * resto del informe: el gráfico no decide qué significa sumar, sólo reporta
   * cómo se tocó. Sin este prop las barras siguen siendo un dibujo.
   */
  onPick?: (value: string, additive: boolean) => void;
  /**
   * Si las barras declaran sus cifras al panel que las contiene (sí, por omisión).
   * Un panel que ya aporta las cifras completas por su cuenta —las barras muestran
   * solo las primeras, con los nombres recortados— lo apaga para no ofrecer dos
   * descargas distintas de lo mismo.
   */
  declare?: boolean;
}) {
  useDatosDeFigura(
    () =>
      declare
        ? {
            etiqueta: 'Reparto',
            unidad: unit,
            columnas: ['Categoría', `Valor (${unit})`],
            filas: data.map((s) => [s.name, celda(s.value)]),
          }
        : undefined,
    [data, unit, declare],
  );
  const rows = [...data].sort((left, right) => right.value - left.value);
  const peak = rows.reduce((highest, row) => Math.max(highest, row.value), 0);
  const labelMax = useRowLabelMax();
  const marked = rows.some((row) => row.emphasis);
  /*
   * El dibujo se toca sólo si hay adónde ir.
   *
   * Un puntero de mano sobre una barra que no hace nada es una promesa que el
   * gráfico no puede cumplir; y el teclado llega a estas mismas categorías por
   * la lista del carril, que es donde vive el camino accesible. Esto es un
   * atajo sobre el dibujo, nunca la única puerta.
   */
  const clickable = Boolean(onPick) && rows.some((row) => row.pick);
  /** Cada fila gasta 36 px: la barra es delgada y el resto es aire, no un hueco que rellenar. */
  const frame = Math.max(96, rows.length * 36 + 8);
  /** Solo el azul por defecto se gradúa; un tono pedido (naranja, violeta…) va plano. */
  const graded = isDefaultTone(tone);
  /** Un decimal donde cambia algo, ninguno donde la cifra son miles (o lo que pida quien cuenta). */
  const decimals = fixedDecimals ?? (peak >= 100 ? 0 : 1);
  const say = (value: number): string =>
    unit === '%' ? `${number(value, decimals)} %` : number(value, decimals);

  const renderTooltip = ({ active, payload }: TooltipRender) => {
    if (!active || !payload?.length) return null;
    const point = payload[0]?.payload as ShareSlice | undefined;
    if (!point) return null;
    return (
      <TooltipShell
        label={point.name}
        rows={[
          {
            name: 'Valor',
            value: `${number(point.value, 1)} ${unit}`,
            color: marked && !point.emphasis ? 'var(--series-rest)' : tone,
          },
          ...(point.parts ?? []).map((part) => ({
            name: part.name,
            value: `${number(part.value, 0)}${part.unit ? ` ${part.unit}` : ''}`,
          })),
        ]}
        {...(point.note ? { note: point.note } : {})}
      />
    );
  };

  return (
    <div className="chart-frame chart-frame-rows" style={{ height: frame }}>
      <ResponsiveContainer width="100%" height="100%" onResize={labelMax.onResize}>
        {/* El margen derecho es el sitio donde vive la cifra de la barra más larga. */}
        <BarChart
          data={rows}
          layout="vertical"
          margin={{ top: 2, right: 76, bottom: 2, left: 4 }}
          barCategoryGap="30%"
        >
          <XAxis type="number" domain={[0, peak > 0 ? peak : 1]} hide />
          {/*
           * `auto`, and not the 172 pixels this column used to be fixed at: a
           * fixed column is wrong in both directions at once. «Actividad
           * económica» left sixty pixels of padding the bars could have used,
           * and a longer name was wrapped onto two lines or cut. Recharts
           * measures the longest label it actually has to draw and gives the
           * rest of the width to the bars. Un nombre de más de 34 letras se corta
           * con «…» y su texto completo va en el emergente.
           */}
          <YAxis
            type="category"
            interval={0}
            dataKey="name"
            width="auto"
            tickFormatter={(value: unknown) => clipLabel(value, labelMax.max)}
            tick={(props: object) => <RowTick {...props} max={labelMax.max} />}
            {...AXIS}
          />
          <Tooltip content={renderTooltip} cursor={{ fill: 'var(--rule-soft)', opacity: 0.6 }} />
          <Bar
            dataKey="value"
            maxBarSize={RANK_BAR}
            radius={RANK_BAR / 2}
            background={RANK_TRACK}
            animationDuration={MOTION.duration}
            animationEasing={MOTION.easing}
            {...(clickable
              ? {
                  cursor: 'pointer',
                  onClick: (_entry: unknown, index: number, event: unknown) => {
                    const row = rows[index];
                    if (!row?.pick) return;
                    const gesture = (event ?? {}) as {
                      ctrlKey?: boolean;
                      metaKey?: boolean;
                      shiftKey?: boolean;
                    };
                    onPick?.(row.pick, additive(gesture));
                  },
                }
              : {})}
          >
            <LabelList
              dataKey="value"
              position="right"
              offset={10}
              fontSize={12}
              fontWeight={600}
              fill="var(--ink)"
              style={{ fontVariantNumeric: 'tabular-nums' }}
              formatter={(value: unknown) => (typeof value === 'number' ? say(value) : '')}
            />
            {rows.map((row) => (
              <Cell
                key={row.name}
                fill={
                  marked
                    ? row.emphasis
                      ? tone
                      : 'var(--series-rest)'
                    : graded
                      ? rankShade(peak > 0 ? row.value / peak : 0)
                      : tone
                }
              />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export interface ReachBar {
  platform: string;
  value: number;
  exceeds: boolean;
}

/**
 * Declared platform reach against the number of people who are online at all.
 *
 * The reference line is the chart. Reading these bars without it invites the
 * ranking question - who is biggest - when the finding is that the tallest bar
 * claims more reachable adults than Bolivia has internet users, and so counts
 * accounts rather than people.
 */
export function ReachChart({
  data,
  ceiling,
  height = 260,
}: {
  data: ReachBar[];
  ceiling: number | null;
  height?: number;
}) {
  useDatosDeFigura(
    () => ({
      etiqueta: 'Alcance',
      columnas: ['Plataforma', 'Alcance declarado', 'Excede a los internautas del país'],
      filas: data.map((r) => [r.platform, celda(r.value), r.exceeds ? 'sí' : 'no']),
    }),
    [data],
  );
  const millions = (value: number): string => `${number(value / 1_000_000, 1)} M`;
  const renderTooltip = ({ active, payload }: TooltipRender) => {
    if (!active || !payload?.length) return null;
    const point = payload[0]?.payload as ReachBar | undefined;
    if (!point) return null;
    return (
      <TooltipShell
        label={point.platform}
        rows={[{ name: 'Alcance declarado', value: point.value.toLocaleString('es-BO') }]}
        {...(point.exceeds ? { note: 'Excede a los internautas del pais' } : {})}
      />
    );
  };

  return (
    <div className="chart-stack">
      <div className="chart-frame" style={{ height: framed(height) }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            layout="vertical"
            margin={{ top: 4, right: 64, bottom: 0, left: 4 }}
          >
            <XAxis type="number" hide />
            <YAxis type="category" interval={0} dataKey="platform" width={96} {...AXIS} />
            <Tooltip content={renderTooltip} cursor={{ fill: 'var(--rule-soft)' }} />
            {ceiling === null ? null : (
              <ReferenceLine
                x={ceiling}
                stroke="var(--ink)"
                /*
                 * Discontinua, y aquí sí: esta línea no es el eje, es un techo
                 * medido aparte contra el que se leen las barras. El trazo
                 * partido es exactamente lo que distingue un umbral de una
                 * regla del dibujo.
                 */
                strokeDasharray="4 3"
                /*
                 * Bottom, not top. The line falls where the tallest bar is, and
                 * a label there sat on a dark fill in pale ink. The short bars
                 * leave the foot of the plot empty on both sides of it.
                 */
                label={{
                  value: `${millions(ceiling)} internautas`,
                  position: 'insideBottomLeft',
                  fill: 'var(--ink-soft)',
                  fontSize: 11,
                  offset: 10,
                }}
              />
            )}
            <Bar
              dataKey="value"
              maxBarSize={BAR_CAP}
              radius={[0, 4, 4, 0]}
              animationDuration={MOTION.duration}
              animationEasing={MOTION.easing}
            >
              <LabelList
                dataKey="value"
                position="right"
                offset={8}
                fontSize={11}
                fill="var(--ink-soft)"
                formatter={(value: unknown) => (typeof value === 'number' ? millions(value) : '')}
              />
              {data.map((row) => (
                <Cell key={row.platform} fill={row.exceeds ? 'var(--up)' : 'var(--official)'} />
              ))}
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ChartLegend items={REACH_KEY} />
    </div>
  );
}

/**
 * Los dos colores del alcance, nombrados.
 *
 * El hallazgo del panel es cuáles barras pasan el techo, y eso se estaba
 * diciendo solo con el color: quien no distingue el rojo del azul —o quien
 * imprime la página— veía un ranking y no el hallazgo.
 */
const REACH_KEY: ReadonlyArray<LegendItem> = [
  { color: 'var(--up)', label: 'Declara más alcance que internautas hay en el país' },
  { color: 'var(--official)', label: 'Dentro de los internautas del país' },
];

export interface StackedRow {
  name: string;
  informal: number;
  mixto: number;
  formal: number;
  note?: string;
}

/**
 * A basket's channels, split by whether the trade is invoiced anywhere.
 *
 * Stacked and not a ring, and the difference is not decorative: these
 * penetrations are multi-response — the same household buys clothing in a fair
 * and in a mall — so the bar does not exhaust a whole and a ring would invent
 * the denominator. The axis is left free to pass 100 for exactly that reason,
 * and the caption under the chart states what the total means.
 */
export function StackedBars({ data, height = 200 }: { data: StackedRow[]; height?: number }) {
  useDatosDeFigura(
    () => ({
      etiqueta: 'Formalidad',
      columnas: ['Grupo', 'Informal', 'Mixto', 'Formal'],
      filas: data.map((r) => [r.name, celda(r.informal), celda(r.mixto), celda(r.formal)]),
    }),
    [data],
  );
  const renderTooltip = ({ active, payload, label }: TooltipRender) => {
    if (!active || !payload?.length) return null;
    const point = payload[0]?.payload as StackedRow | undefined;
    if (!point) return null;
    const total = point.informal + point.mixto + point.formal;
    return (
      <TooltipShell
        label={String(label)}
        rows={[
          { name: 'Informal', value: `${number(point.informal, 0)} %`, color: 'var(--ord-1)' },
          { name: 'Mixto', value: `${number(point.mixto, 0)} %`, color: 'var(--ord-2)' },
          { name: 'Formal', value: `${number(point.formal, 0)} %`, color: 'var(--ord-3)' },
        ]}
        note={`Las penetraciones suman ${number(total, 0)} % porque un hogar compra en varios canales`}
      />
    );
  };

  return (
    <div className="chart-stack">
      <div className="chart-frame" style={{ height: framed(height) }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            layout="vertical"
            margin={{ top: 4, right: 24, bottom: 0, left: 4 }}
          >
            <CartesianGrid {...GRID} horizontal={false} vertical />
            <XAxis type="number" tickFormatter={(value: number) => number(value, 0)} {...AXIS} />
            <YAxis type="category" interval={0} dataKey="name" width={128} {...AXIS} />
            <Tooltip content={renderTooltip} cursor={{ fill: 'var(--rule-soft)' }} />
            {/*
             * Informal, mixto, formal es una escala CON orden: cambiar los tres
             * de sitio cambia lo que dice la barra. Por eso los tres tramos son
             * un solo tono en tres luminosidades y no tres colores distintos —el
             * orden se ve en el color—. Antes el tramo informal iba en el rojo
             * de «adverso», que convertía una descripción de canales de compra
             * en un juicio, y el mixto y el formal eran dos identidades sin
             * relación entre sí.
             */}
            <Bar
              dataKey="informal"
              stackId="mix"
              fill="var(--ord-1)"
              maxBarSize={BAR_CAP}
              {...STACK_GAP}
              animationDuration={MOTION.duration}
              animationEasing={MOTION.easing}
            />
            <Bar
              dataKey="mixto"
              stackId="mix"
              fill="var(--ord-2)"
              maxBarSize={BAR_CAP}
              {...STACK_GAP}
              animationDuration={0}
            />
            <Bar
              dataKey="formal"
              stackId="mix"
              fill="var(--ord-3)"
              maxBarSize={BAR_CAP}
              {...STACK_GAP}
              radius={[0, 4, 4, 0]}
              animationDuration={0}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ChartLegend items={CHANNEL_KEY} />
    </div>
  );
}

/** Los tres tramos del apilado, en el orden en el que están apilados. */
const CHANNEL_KEY: ReadonlyArray<LegendItem> = [
  { color: 'var(--ord-1)', label: 'Informal' },
  { color: 'var(--ord-2)', label: 'Mixto' },
  { color: 'var(--ord-3)', label: 'Formal' },
];

export interface DivergingRow {
  name: string;
  value: number;
  meta?: string;
}

/**
 * Distances from a reference, drawn on both sides of zero.
 *
 * Bars and a zero line rather than two series side by side: the quantity here
 * is the difference itself, and drawing the two levels would invite the reader
 * to compare heights and miss it. Por encima de la referencia es el color
 * cálido y por debajo el frío: es la convención del propio informe, no un
 * semáforo —la misma del tipo de cambio, donde una cifra por encima de la serie
 * medida es la que obliga a frenar—.
 *
 * El polo frío era verde. Rojo contra verde es el único par que un lector
 * daltónico no puede separar, y aquí el color es la mitad de la lectura, así
 * que el frío pasó a verde azulado: misma lectura, y los dos polos se
 * distinguen bajo protanopía y deuteranopía.
 *
 * Con `signed` el signo es solo signo —ingreso o gasto, sube o baja—, no una distancia a una
 * referencia: se dibuja en dos tonos de la paleta de series y la leyenda dice «Positivo» y
 * «Negativo». El cálido/frío de arriba dice «por encima de lo que se mide», y para una cuenta
 * pública o una variación eso pinta los ingresos de rojo.
 */
export function DivergingBars({
  data,
  unit = 'puntos',
  signed = false,
  ordered = false,
  sides,
}: {
  data: DivergingRow[];
  /** Cómo se llama cada lado del cero en la leyenda, si «Positivo/Negativo» no dice nada al lector. */
  sides?: readonly [string, string];
  unit?: string;
  /** Ya no manda: el alto sale del número de filas. Se conserva para las llamadas que lo pasan. */
  height?: number;
  signed?: boolean;
  /** Respeta el orden de `data` (años, meses) en lugar de ordenar de mayor a menor. */
  ordered?: boolean;
}) {
  const plus = signed ? 'var(--series-1)' : 'var(--up)';
  const minus = signed ? 'var(--series-2)' : 'var(--down)';
  useDatosDeFigura(
    () => ({
      etiqueta: 'Comparación',
      unidad: unit,
      columnas: ['Nombre', `Valor (${unit})`, 'Nota'],
      filas: data.map((r) => [r.name, celda(r.value), r.meta ?? null]),
    }),
    [data, unit],
  );
  const rows = (
    ordered ? [...data] : [...data].sort((left, right) => right.value - left.value)
  ).map((row) => ({
    ...row,
    above: row.value >= 0 ? row.value : null,
    below: row.value < 0 ? row.value : null,
  }));
  const axisDomain = fittedDomain([0, ...data.map((row) => row.value)]);
  const renderTooltip = ({ active, payload }: TooltipRender) => {
    if (!active || !payload?.length) return null;
    const point = payload[0]?.payload as DivergingRow | undefined;
    if (!point) return null;
    return (
      <TooltipShell
        label={point.name}
        rows={[
          {
            name: signed
              ? point.value >= 0
                ? 'Positivo'
                : 'Negativo'
              : point.value >= 0
                ? 'Por encima'
                : 'Por debajo',
            value: `${point.value > 0 ? '+' : ''}${number(point.value, 1)} ${unit}`,
            color: point.value >= 0 ? plus : minus,
          },
        ]}
        {...(point.meta ? { note: point.meta } : {})}
      />
    );
  };

  const labelMax = useRowLabelMax();
  const hasPlus = rows.some((row) => row.value >= 0);
  const hasMinus = rows.some((row) => row.value < 0);
  /* La leyenda nombra solo los lados que el dibujo tiene: «Negativo» sin una barra es ruido. */
  const named = signed ? SIGN_KEY(unit) : DISTANCE_KEY(unit);
  const legend = sides
    ? named.map((item, index) => ({ ...item, label: sides[index] ?? item.label }))
    : named;
  const key = legend.filter((_item, index) => (index === 0 ? hasPlus || !hasMinus : hasMinus));
  const signedLabel = (value: unknown): string =>
    typeof value === 'number' ? `${value > 0 ? '+' : ''}${number(value, 1)}` : '';

  return (
    <div className="chart-stack">
      <div
        className="chart-frame chart-frame-rows"
        style={{ height: Math.max(120, rows.length * 34 + 44) }}
      >
        <ResponsiveContainer width="100%" height="100%" onResize={labelMax.onResize}>
          <BarChart
            data={rows}
            layout="vertical"
            margin={{ top: 2, right: 64, bottom: 0, left: 4 }}
            barCategoryGap="30%"
          >
            <CartesianGrid {...GRID} horizontal={false} vertical />
            <XAxis
              type="number"
              /* Marcas redondas y con los decimales del paso: con el paso de 0,5 y sin
                 decimales, la tendencia del clima rotulaba «0 · +1 · +1 · +2 · +2». */
              domain={axisDomain}
              tickCount={tickCountOf(axisDomain)}
              tickFormatter={(value: number) =>
                `${value > 0 ? '+' : ''}${number(value, axisDecimals(axisDomain, 0))}`
              }
              /* La cifra de la barra negativa más larga va a la izquierda de su punta: sitio para ella. */
              padding={{ left: hasMinus ? 52 : 0, right: 0 }}
              {...AXIS}
            />
            <YAxis
              type="category"
              interval={0}
              dataKey="name"
              width="auto"
              tickFormatter={(value: unknown) => clipLabel(value, labelMax.max)}
              tick={(props: object) => <RowTick {...props} max={labelMax.max} />}
              {...AXIS}
            />
            <Tooltip content={renderTooltip} cursor={{ fill: 'var(--rule-soft)', opacity: 0.6 }} />
            {/* El cero es la referencia del gráfico: una regla del eje, sólida. */}
            <ReferenceLine x={0} stroke="var(--axis-rule)" strokeWidth={1} />
            {/*
             * Dos barras sobre una sola pila, una por lado del cero. Cada fila trae su valor en
             * una sola de las dos claves, así que no se dibuja nada dos veces.
             *
             * Recharts dibuja la barra negativa con ancho negativo desde el cero, y tanto el radio
             * como la posición de la cifra se leen en el sentido en que crece la barra, no en el de
             * la pantalla: «derecha» es su punta, a la izquierda del cero. Con el radio y la cifra
             * escritos en pantalla, las naranjas salían redondeadas del lado del cero, planas en la
             * punta y con la cifra pegada al eje: barras al revés.
             */}
            <Bar
              dataKey="above"
              stackId="cero"
              fill={plus}
              maxBarSize={RANK_BAR}
              radius={[0, RANK_BAR / 2, RANK_BAR / 2, 0]}
              animationDuration={MOTION.duration}
              animationEasing={MOTION.easing}
            >
              <LabelList
                dataKey="above"
                position="right"
                offset={8}
                fontSize={12}
                fontWeight={600}
                fill="var(--ink)"
                style={{ fontVariantNumeric: 'tabular-nums' }}
                formatter={signedLabel}
              />
            </Bar>
            <Bar
              dataKey="below"
              stackId="cero"
              fill={minus}
              maxBarSize={RANK_BAR}
              radius={[0, RANK_BAR / 2, RANK_BAR / 2, 0]}
              animationDuration={MOTION.duration}
              animationEasing={MOTION.easing}
            >
              <LabelList
                dataKey="below"
                position="right"
                offset={8}
                fontSize={12}
                fontWeight={600}
                fill="var(--ink)"
                style={{ fontVariantNumeric: 'tabular-nums' }}
                formatter={signedLabel}
              />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ChartLegend items={key} />
    </div>
  );
}

const SIGN_KEY = (unit: string): ReadonlyArray<LegendItem> => [
  { color: 'var(--series-1)', label: `Positivo, en ${unit}` },
  { color: 'var(--series-2)', label: `Negativo, en ${unit}` },
];

/**
 * Los dos lados del cero, dichos con palabras.
 *
 * El signo está en el eje, pero el eje no dice qué significa estar de un lado o
 * del otro, y ese era justo el sentido que el gráfico daba por supuesto.
 */
const DISTANCE_KEY = (unit: string): ReadonlyArray<LegendItem> => [
  { color: 'var(--up)', label: `Por encima de la referencia, en ${unit}` },
  { color: 'var(--down)', label: `Por debajo de la referencia, en ${unit}` },
];

export interface HeatCell {
  row: string;
  column: string;
  value: number;
  hint?: string;
}

/**
 * A matrix where the ink is the count.
 *
 * Used where the question is coverage rather than magnitude: which forms of
 * trade somebody measured, in which place, and where nobody measured anything.
 * An empty cell is drawn empty on purpose — a zero would read as a measurement
 * that came out zero, and the whole point of this grid is to show the holes.
 *
 * Not a chart library: a grid of cells reads at a glance, prints, and survives
 * a screenshot, which a canvas heatmap with a hover-only legend does not.
 */
export function HeatGrid({
  rows,
  columns,
  cells,
  unit = 'lecturas',
}: {
  rows: readonly string[];
  columns: readonly string[];
  cells: readonly HeatCell[];
  unit?: string;
}) {
  useDatosDeFigura(
    () => ({
      etiqueta: 'Mapa de calor',
      unidad: unit,
      columnas: ['Fila', 'Columna', `Valor (${unit})`],
      filas: cells.map((c) => [c.row, c.column, celda(c.value)]),
    }),
    [cells, unit],
  );
  const index = new Map(cells.map((cell) => [`${cell.row}|${cell.column}`, cell]));
  const peak = cells.reduce((highest, cell) => Math.max(highest, cell.value), 0);
  /*
   * Cinco pasos de un solo tono, y no una opacidad continua.
   *
   * El relleno era `color-mix(… , transparent)`: un azul translúcido que deja
   * pasar lo que tenga debajo, así que la misma cuenta se veía de un color en
   * una fila pinchada y de otro sobre el panel, y el número escrito encima
   * perdía contraste sin avisar. Cinco pasos opacos de la rampa de magnitud
   * dan la misma lectura —más oscuro es más— con un color que es el que es, y
   * permiten elegir la tinta del número por lo oscuro que sea el paso.
   */
  const step = (value: number): number =>
    peak > 0 ? Math.min(SEQ_STEPS.length - 1, Math.floor((value / peak) * SEQ_STEPS.length)) : 0;

  return (
    <div className="heat-scroll">
      <div
        className="heat-grid"
        /*
         * A floor under the data columns, because the same grid now holds seven
         * years or eighty-one months: with a bare `1fr` the months squeezed
         * themselves into slivers too narrow for their own numbers instead of
         * letting the box scroll, which is what the box is for.
         */
        style={{
          gridTemplateColumns: `minmax(9rem, 1.4fr) repeat(${columns.length}, minmax(2.9rem, 1fr))`,
        }}
      >
        <span className="heat-corner" />
        {columns.map((column) => (
          <span className="heat-head" key={column}>
            {column}
          </span>
        ))}
        {rows.map((row) => (
          <Fragment key={row}>
            <span className="heat-row">{row}</span>
            {columns.map((column) => {
              const cell = index.get(`${row}|${column}`);
              const at = cell ? step(cell.value) : -1;
              return (
                <span
                  className={cell ? 'heat-cell heat-cell-filled' : 'heat-cell'}
                  key={`${row}|${column}`}
                  style={
                    cell
                      ? {
                          background: SEQ_STEPS[at]?.fill,
                          color: SEQ_STEPS[at]?.ink,
                        }
                      : undefined
                  }
                  title={
                    cell
                      ? `${row} · ${column}: ${number(cell.value, 0)} ${cell.hint ?? unit}`
                      : `${row} · ${column}: sin lectura`
                  }
                >
                  {cell ? number(cell.value, 0) : ''}
                </span>
              );
            })}
          </Fragment>
        ))}
      </div>
      <HeatScale unit={unit} peak={peak} />
    </div>
  );
}

/**
 * Los cinco pasos de la rampa de magnitud, de poco a mucho, con la tinta que le
 * toca a cada uno.
 *
 * La tinta viaja con el paso y no se deduce de su número. Es la única excepción
 * a «el texto nunca lleva el color del dato» —un rótulo escrito DENTRO de un
 * relleno tiene que elegir blanco o tinta según lo oscuro que sea el relleno—,
 * y deducirla del índice falla en cuanto la rampa se ancla al revés, que es
 * exactamente lo que pasa en modo oscuro.
 */
const SEQ_STEPS = [
  { fill: 'var(--seq-200)', ink: 'var(--seq-ink-1)' },
  { fill: 'var(--seq-300)', ink: 'var(--seq-ink-2)' },
  { fill: 'var(--seq-400)', ink: 'var(--seq-ink-3)' },
  { fill: 'var(--seq-500)', ink: 'var(--seq-ink-4)' },
  { fill: 'var(--seq-600)', ink: 'var(--seq-ink-5)' },
] as const;

/** La clave de la retícula: qué vale un paso, y que el hueco es un hueco. */
function HeatScale({ unit, peak }: { unit: string; peak: number }) {
  return (
    <div className="heat-scale">
      <span>0</span>
      <span className="heat-scale-steps">
        {SEQ_STEPS.map((step) => (
          <span key={step.fill} style={{ background: step.fill }} />
        ))}
      </span>
      <span>
        {number(peak, 0)} {unit}
      </span>
      <span className="heat-scale-steps" style={{ marginLeft: '0.6rem' }}>
        <span style={{ background: 'var(--rule-soft)' }} />
      </span>
      <span>sin lectura</span>
    </div>
  );
}

export interface MonthBar {
  month: string;
  mentions: number;
  adverse: number;
}

/**
 * What the two colours of a stacked month or year mean.
 *
 * Both charts stack the same division and neither said so: a reader met a red
 * block and a blue one and had to guess which was which, or hover every bar to
 * find out. The key is drawn under the chart, in the colours themselves.
 */
const TONE_KEY = [
  { color: 'var(--up)', label: 'Tono adverso (alarma, deterioro, conflicto, incertidumbre)' },
  { color: 'var(--official)', label: 'Resto de las menciones' },
] as const;

/**
 * A subject's coverage month by month, with the share that read badly inside
 * each bar.
 *
 * Bars and not a line, because the quantity is a count of notes in a month and
 * a line between two months asserts values in between that nobody published.
 * Stacked in two parts rather than coloured by a dominant tone: a month covered
 * with equal alarm and improvement is a real month, and naming one winner would
 * erase it.
 *
 * The axis labels a month only when the year turns, which keeps eighty months
 * legible without rotating anything.
 */
export function MonthlyBars({ data, height = 220 }: { data: MonthBar[]; height?: number }) {
  useDatosDeFigura(
    () => ({
      etiqueta: 'Menciones por mes',
      columnas: ['Mes', 'Menciones', 'Con tono adverso'],
      filas: data.map((r) => [r.month, celda(r.mentions), celda(r.adverse)]),
    }),
    [data],
  );
  const rows = data.map((row) => ({
    ...row,
    calm: Math.max(0, row.mentions - row.adverse),
  }));
  let lastYear = '';
  const renderTooltip = ({ active, payload }: TooltipRender) => {
    if (!active || !payload?.length) return null;
    const point = payload[0]?.payload as (MonthBar & { calm: number }) | undefined;
    if (!point) return null;
    const [year = '', month = ''] = point.month.split('-');
    return (
      <TooltipShell
        label={`${MONTH_NAME[Number(month) - 1] ?? month} de ${year}`}
        rows={[
          { name: 'Notas', value: number(point.mentions, 0) },
          { name: 'Tono adverso', value: number(point.adverse, 0), color: 'var(--up)' },
          { name: 'Resto', value: number(point.calm, 0), color: 'var(--official)' },
        ]}
      />
    );
  };

  return (
    <div className="chart-stack">
      <div className="chart-frame" style={{ height: framed(height) }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid {...GRID} />
            <XAxis
              dataKey="month"
              interval={0}
              tickFormatter={(value: string) => {
                const year = value.slice(0, 4);
                if (year === lastYear) return '';
                lastYear = year;
                return year;
              }}
              {...AXIS}
            />
            <YAxis tickFormatter={(value: number) => number(value, 0)} width={38} {...AXIS} />
            <Tooltip content={renderTooltip} cursor={{ fill: 'var(--rule-soft)' }} />
            <Bar
              dataKey="adverse"
              stackId="mes"
              fill="var(--up)"
              animationDuration={MOTION.duration}
              animationEasing={MOTION.easing}
            />
            {/*
             * Sin rendija entre los dos tramos, y a propósito: con ochenta
             * meses en el cuadro la barra mide tres píxeles, y dos de borde
             * del color del panel no la separarían, la borrarían. Aquí lo que
             * separa los tramos es el contraste de los dos colores, que está
             * medido y sobra. La rendija vuelve en el gráfico por años, donde
             * las barras son anchas.
             */}
            <Bar
              dataKey="calm"
              stackId="mes"
              fill="var(--official)"
              radius={[3, 3, 0, 0]}
              animationDuration={0}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ChartLegend items={TONE_KEY} />
    </div>
  );
}

export interface YearSeriesPoint {
  year: string;
  [country: string]: string | number;
}

/**
 * One indicator across years, with a bar per country.
 *
 * Bars and not lines, and the reason is what the panel holds: an annual figure
 * for a country is a value the publisher states for that year, not a point on a
 * continuous path. A line between 1994 and 1996 draws a 1995 that may simply
 * not exist — the panel is full of series that skip years — where a missing bar
 * says so.
 *
 * The axis labels every fifth year. Sixty-six labels do not fit and rotating
 * them makes a chart nobody reads sideways.
 */
export function YearSeriesBars({
  data,
  countries,
  height = 260,
}: {
  data: YearSeriesPoint[];
  countries: readonly string[];
  height?: number;
}) {
  useDatosDeFigura(
    () => ({
      etiqueta: 'Por año',
      columnas: ['Año', ...countries],
      filas: data.map((row) => [row.year, ...countries.map((country) => celda(row[country]))]),
    }),
    [data, countries],
  );
  /*
   * El color sale de la casilla que le toca al país, y de ninguna otra parte.
   *
   * Esta lista se recorría con un módulo: el quinto país recibía otra vez el
   * color del primero, así que dos barras de la misma altura y del mismo color
   * eran dos países distintos y el lector no tenía cómo saberlo. Con seis
   * casillas y ningún ciclo, un séptimo país cae en el gris de «Otros» —que es
   * una respuesta honesta— en vez de en un color prestado.
   */
  const toneOf = (index: number): string => seriesTone(index);
  const renderTooltip = ({ active, payload, label }: TooltipRender) => {
    if (!active || !payload?.length) return null;
    return (
      <TooltipShell
        label={String(label)}
        rows={payload.map((entry) => ({
          name: String(entry.name ?? ''),
          value: number(Number(entry.value), 2),
          color: toneOf(countries.indexOf(String(entry.name ?? ''))),
        }))}
      />
    );
  };

  return (
    <div className="chart-stack">
      <div className="chart-frame" style={{ height: framed(height) }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={data} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid {...GRID} />
            <XAxis
              dataKey="year"
              interval={0}
              tickFormatter={(value: string) => (Number(value) % 5 === 0 ? value : '')}
              {...AXIS}
            />
            <YAxis
              tickFormatter={(value: number) => number(value, Math.abs(value) < 10 ? 1 : 0)}
              width={54}
              {...AXIS}
            />
            <Tooltip content={renderTooltip} cursor={{ fill: 'var(--rule-soft)' }} />
            {countries.map((country, index) => (
              <Bar
                key={country}
                dataKey={country}
                name={country}
                fill={toneOf(index)}
                maxBarSize={BAR_CAP}
                radius={[2, 2, 0, 0]}
                animationDuration={index === 0 ? MOTION.duration : 0}
                animationEasing={MOTION.easing}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ChartLegend
        items={countries.map((country, index) => ({ color: toneOf(index), label: country }))}
      />
    </div>
  );
}

export interface CloudWord {
  term: string;
  label: string;
  value: number;
  /** Share of the subject's mentions the press covered adversely, 0–100. */
  adverse: number | null;
}

/**
 * The whole watchlist at once, every subject at the size of its coverage.
 *
 * Two hundred subjects ranked down a bar chart is a chart nobody reads to the
 * bottom: the reader learns the first eight and stops. A cloud states the same
 * two hundred in one glance and answers the question this section opens with —
 * what does the country talk about — before any subject has been chosen.
 *
 * Three rules keep it a measurement rather than a decoration. Size is the
 * square root of the count, not the count, because area is what the eye reads
 * and a linear scale makes the leader forty times a word it is only six times.
 * Colour is the adverse share of that subject's own coverage, so the cloud
 * shows what is talked about and how at the same time. And the order is
 * alphabetical rather than scattered: a random layout looks more like a cloud
 * and makes a named subject impossible to find, which is the one thing a reader
 * standing in front of two hundred words actually needs to do.
 *
 * Every word is a button. The cloud is the section's coarse filter, so what it
 * shows can be opened without going back to the rail to find it.
 */
export function TermCloud({
  data,
  selected = '',
  onPick,
  limit = 120,
}: {
  data: readonly CloudWord[];
  selected?: string;
  onPick?: (term: string) => void;
  limit?: number;
}) {
  const strongest = [...data]
    .filter((word) => word.value > 0)
    .sort((left, right) => right.value - left.value)
    .slice(0, limit);
  const peak = strongest.reduce((highest, word) => Math.max(highest, word.value), 0);
  const floor = strongest.reduce((lowest, word) => Math.min(lowest, word.value), peak);
  const words = [...strongest].sort((left, right) => left.label.localeCompare(right.label, 'es'));

  if (!words.length) {
    return <p className="panel-sub">Ningún tema quedó dentro de esta selección.</p>;
  }

  /** Area, not height, carries the count — so the scale is the square root. */
  const sizeOf = (value: number): string => {
    const span = peak - floor;
    const share = span > 0 ? Math.sqrt((value - floor) / span) : 1;
    return `${(0.76 + share * 1.5).toFixed(3)}rem`;
  };

  return (
    <>
      <div className="cloud">
        {words.map((word) => {
          const heat = word.adverse === null ? null : Math.max(0, Math.min(100, word.adverse));
          return (
            <button
              key={word.term}
              type="button"
              className={word.term === selected ? 'cloud-word cloud-word-on' : 'cloud-word'}
              style={{
                fontSize: sizeOf(word.value),
                color: adverseTone(heat),
                fontWeight: word.value >= floor + (peak - floor) * 0.55 ? 600 : 500,
              }}
              title={`${word.label}: ${number(word.value, 0)} menciones${
                heat === null ? '' : ` · ${number(heat, 1)} % de cobertura adversa`
              }`}
              onClick={() => onPick?.(word.term)}
              aria-pressed={word.term === selected}
            >
              {word.label}
            </button>
          );
        })}
      </div>
      <CloudScale />
    </>
  );
}

/**
 * El color de una palabra de la nube: cuánta de su cobertura fue adversa.
 *
 * Era una mezcla continua entre el azul de «oficial» y el rojo de «adverso»,
 * y eso es un arcoíris para decir una magnitud: la mitad de la escala caía en
 * un violeta sucio que no es ninguno de los dos extremos, y los pasos claros
 * quedaban ilegibles —porque aquí el color no pinta una marca, pinta la propia
 * palabra—. Ahora son tres pasos de un solo tono, elegidos para pasar 4,5:1
 * contra el papel, más un gris para «no se midió», que es un estado y no un
 * cero.
 */
const adverseTone = (share: number | null): string => {
  if (share === null) return 'var(--adv-0)';
  if (share < 25) return 'var(--adv-1)';
  if (share < 50) return 'var(--adv-2)';
  return 'var(--adv-3)';
};

/** Qué vale cada tono de la nube. Sin esto el color es decoración. */
function CloudScale() {
  return (
    <div className="heat-scale">
      <span>Cobertura adversa</span>
      <span className="heat-scale-steps">
        <span style={{ background: 'var(--adv-1)' }} />
        <span style={{ background: 'var(--adv-2)' }} />
        <span style={{ background: 'var(--adv-3)' }} />
      </span>
      <span>0 → 100 %</span>
      <span className="heat-scale-steps" style={{ marginLeft: '0.6rem' }}>
        <span style={{ background: 'var(--adv-0)' }} />
      </span>
      <span>sin medir</span>
    </div>
  );
}

export interface YearBar {
  year: string;
  mentions: number;
  adverse: number;
}

/**
 * The same stacked reading as the monthly bars, one bar per year.
 *
 * Eighty months of a single subject is a shape; seven years of it is a
 * comparison, and the two answer different questions. Kept chronological rather
 * than ranked, because a year out of order stops being a year.
 */
export function YearlyBars({ data, height = 200 }: { data: YearBar[]; height?: number }) {
  useDatosDeFigura(
    () => ({
      etiqueta: 'Menciones por año',
      columnas: ['Año', 'Menciones', 'Con tono adverso'],
      filas: data.map((r) => [r.year, celda(r.mentions), celda(r.adverse)]),
    }),
    [data],
  );
  const rows = [...data]
    .sort((left, right) => left.year.localeCompare(right.year))
    .map((row) => ({ ...row, calm: Math.max(0, row.mentions - row.adverse) }));
  const renderTooltip = ({ active, payload }: TooltipRender) => {
    if (!active || !payload?.length) return null;
    const point = payload[0]?.payload as (YearBar & { calm: number }) | undefined;
    if (!point) return null;
    return (
      <TooltipShell
        label={point.year}
        rows={[
          { name: 'Menciones', value: number(point.mentions, 0) },
          { name: 'Tono adverso', value: number(point.adverse, 0), color: 'var(--up)' },
          { name: 'Resto', value: number(point.calm, 0), color: 'var(--official)' },
        ]}
      />
    );
  };

  return (
    <div className="chart-stack">
      <div className="chart-frame" style={{ height: framed(height) }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 4, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid {...GRID} />
            <XAxis dataKey="year" interval={0} {...AXIS} />
            <YAxis tickFormatter={(value: number) => number(value, 0)} width={40} {...AXIS} />
            <Tooltip content={renderTooltip} cursor={{ fill: 'var(--rule-soft)' }} />
            <Bar
              dataKey="adverse"
              stackId="anio"
              fill="var(--up)"
              maxBarSize={BAR_CAP * 2}
              {...STACK_GAP}
              animationDuration={MOTION.duration}
              animationEasing={MOTION.easing}
            />
            {/*
             * El mismo tope que el tramo de abajo, y no es decorativo: sin él
             * Recharts le da a este tramo la banda entera mientras el adverso
             * se queda en 48 px, así que el apilado sale con el zócalo rojo
             * estrecho y el bloque azul volado por encima —dos anchos, que se
             * leen como dos gráficos mal pegados en vez de como una barra.
             */}
            <Bar
              dataKey="calm"
              stackId="anio"
              fill="var(--official)"
              radius={[4, 4, 0, 0]}
              maxBarSize={BAR_CAP * 2}
              {...STACK_GAP}
              animationDuration={0}
            />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ChartLegend items={TONE_KEY} />
    </div>
  );
}

export interface WorldLinePoint {
  year: string;
  [place: string]: string | number | null;
}

export interface WorldLineSeries {
  /** The key each point carries this series' value under. */
  key: string;
  label: string;
  tone: string;
  /** Drawn heavier: the figure the card is about. */
  emphasis?: boolean;
  /** Drawn dashed: the reference the others are read against. */
  dashed?: boolean;
}

/**
 * The world, a region and Bolivia on one axis of years.
 *
 * Lines, where the report's other annual panels draw bars, and the reason is
 * how many series share the frame: three sets of bars across sixty years is a
 * comb nobody reads. The objection to lines still holds — a line between two
 * published years asserts the year between them — so a missing year is a break
 * in the line and never a join. `connectNulls` is off on purpose.
 */
export function WorldLines({
  data,
  series,
  format,
  tick,
  countsOnly = false,
}: {
  data: WorldLinePoint[];
  series: WorldLineSeries[];
  format: (value: number) => string;
  tick: (value: number) => string;
  /**
   * Personas, toneladas: magnitudes que no bajan de cero. El margen del eje
   * dibujaba «-74.466 pasajeros» debajo de una serie que llega a casi nada.
   */
  countsOnly?: boolean;
}) {
  useDatosDeFigura(
    () => filasDeSeries(data, { key: 'year', label: 'Año' }, series),
    [data, series],
  );
  const values = data.flatMap((row) =>
    series.map((one) => row[one.key]).filter((value): value is number => typeof value === 'number'),
  );
  const fitted = values.length ? fittedDomain(values) : undefined;
  const domain: [number, number] | undefined =
    fitted && countsOnly ? [Math.max(0, fitted[0]), fitted[1]] : fitted;

  /**
   * Wide enough for the longest label the axis will print. A fixed width fit the
   * rates and cut «72 mM» in two on an axis of dollars.
   */
  const axisWidth = domain
    ? Math.min(72, Math.max(34, Math.max(tick(domain[0]).length, tick(domain[1]).length) * 7 + 10))
    : 40;

  const renderTooltip = ({ active, payload, label }: TooltipRender) => {
    if (!active || !payload?.length) return null;
    const point = payload[0]?.payload as WorldLinePoint | undefined;
    if (!point) return null;
    const rows = series
      .map((one) => ({ name: one.label, value: point[one.key] }))
      .filter((row): row is { name: string; value: number } => typeof row.value === 'number')
      .map((row) => ({ name: row.name, value: format(row.value) }));
    return rows.length ? <TooltipShell label={String(label)} rows={rows} /> : null;
  };

  return (
    <div className="chart-stack">
      <div className="chart-frame" style={{ height: framed(190) }}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 8, right: 10, bottom: 0, left: 0 }}>
            <CartesianGrid {...GRID} />
            <XAxis dataKey="year" minTickGap={26} {...AXIS} />
            <YAxis
              {...(domain ? { domain } : {})}
              tickCount={tickCountOf(fitted)}
              width={axisWidth}
              tickFormatter={(value: number) => tick(value)}
              {...AXIS}
            />
            <Tooltip content={renderTooltip} cursor={{ stroke: 'var(--rule)', strokeWidth: 1 }} />
            {series.map((one, index) => (
              <Line
                key={one.key}
                type={CURVA}
                dataKey={one.key}
                name={one.label}
                stroke={one.tone}
                strokeWidth={one.emphasis ? 2.4 : 1.6}
                {...(one.dashed ? { strokeDasharray: '4 3' } : {})}
                dot={false}
                connectNulls={false}
                animationDuration={index === 0 ? MOTION.duration : 0}
                animationEasing={MOTION.easing}
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {/*
       * La clave, que este gráfico no tenía.
       *
       * Es el que dibuja siete líneas de colores en Energía, cinco países en
       * Consumo y las seis áreas del índice de Fraser, y hasta ahora el único
       * sitio donde estaba escrito cuál era cuál era el emergente del ratón:
       * no existe al imprimir, no existe en una captura y no existe para quien
       * no distingue el naranja del verde.
       */}
      {series.length ? <ChartLegend items={lineLegend(series)} /> : null}
    </div>
  );
}

export interface DatedLinePoint {
  date: string;
  [key: string]: string | number | null;
}

export interface DatedLineSeries {
  /** The key each point carries this series' value under. */
  key: string;
  label: string;
  tone: string;
  /** Drawn heavier: the figure the panel is about. */
  emphasis?: boolean;
  /** Drawn dashed: a reference the others are read against. */
  dashed?: boolean;
}

/** A stretch of the axis worth naming, shaded behind the lines. */
export interface DatedBand {
  from: string;
  to: string;
  label: string;
  /**
   * Which edge of the band the label hangs from. Left by default.
   *
   * A label anchored to the left edge of a band that is a sliver at the end of
   * the axis runs off the plot and arrives cut mid-word. A band that ends where
   * the series ends says `right` and the text grows inwards instead.
   */
  align?: 'left' | 'right';
}

/**
 * Several series against a calendar axis, with the regime shaded behind them.
 *
 * The report already had a line chart per shape of question and none of them fit
 * this one. `RateChart` knows about two named rates and their sides; `SeriesChart`
 * draws exactly one series; `WorldLines` is keyed on the year. What the
 * exchange-rate analysis needs is arbitrary series over days, a reference line
 * that means something when crossed, and the ability to say *which regime* a
 * stretch belongs to — because a real index read across a change of regime is
 * two different measurements sharing a line.
 *
 * The bands are drawn rather than described because the alternative is a caption
 * asking the reader to hold a date in their head while looking at a curve. They
 * sit behind the grid at low opacity and are mixed with the panel colour rather
 * than with `transparent`: a translucent fill over an unknown backdrop changes
 * shade with whatever is beneath it, which in dark mode turns a neutral wash
 * into a tint.
 *
 * A missing day breaks the line instead of joining across it, for the reason the
 * annual panels do the same: a segment drawn between two readings asserts the
 * days in between.
 */
/**
 * ¿Tiene esta serie alguna lectura sin vecina a ningún lado?
 *
 * Una línea necesita dos puntos contiguos para existir. Una serie que acaba de
 * empezar —o que tiene un hueco de un día en medio— aporta valores que no
 * forman ningún segmento, y sin marcador quedan invisibles. Se comprueba sobre
 * las filas visibles, no sobre la serie entera: al acercar el zoom un tramo
 * puede quedar reducido a un punto, y ahí también hay que verlo.
 */
function isolatedPoints(rows: readonly DatedLinePoint[], key: string): boolean {
  return rows.some((row, index) => {
    if (typeof row[key] !== 'number') return false;
    const before = rows[index - 1]?.[key];
    const after = rows[index + 1]?.[key];
    return typeof before !== 'number' && typeof after !== 'number';
  });
}

export function DatedLines({
  data,
  series,
  unit,
  decimals = 1,
  referenceLine,
  referenceLabel,
  bands,
  height,
  monthly = false,
  domain: fixedDomain,
  yearTicks = false,
  clipOutliers = false,
  cadence,
  zoneStats,
}: {
  data: DatedLinePoint[];
  series: readonly DatedLineSeries[];
  unit: string;
  decimals?: number;
  /** Eje vertical fijo, para lo que tiene un cero con sentido —un conteo—. */
  domain?: [number, number];
  /**
   * Las marcas del eje llevan mes y año («mar ’25») aunque los puntos sean días.
   * Para series de más de un año donde «14-mar» y «19-mar» no dicen de cuál; el
   * emergente sigue diciendo el día entero.
   */
  yearTicks?: boolean;
  /** Level where crossing carries meaning — 100 on an index, 0 on a change. */
  referenceLine?: number;
  referenceLabel?: string;
  bands?: readonly DatedBand[];
  height?: 'small' | 'normal' | 'tall';
  /** Points are months (the first of each): label month and year, not day. */
  monthly?: boolean;
  /**
   * Corta el eje donde termina el grueso de las lecturas y dice cuántas quedan por encima.
   *
   * Un solo mes de 8.000 en una serie que vive entre 100 y 500 aplana las demás en una raya
   * junto al cero. Solo actúa si el máximo es una espiga —más de 2,5 veces el percentil 97—,
   * nunca en una tendencia que simplemente sube; la espiga sigue en el emergente, en la tabla y
   * en la descarga, y el pie lo dice.
   */
  clipOutliers?: boolean;
  /**
   * Cada punto es un año o un trimestre entero: el eje y el emergente dicen «2019» o «T2 2019».
   * Sin esto, una serie anual fechada el 1 de enero se leía «ene ’09, ene ’11» en el eje y
   * «ene 2008 – ene 2026» en la tabla, como si fuera de enero.
   */
  cadence?: 'year' | 'quarter';
  /**
   * Con magnitudes aquí, arrastrar sobre el gráfico marca una zona y abre su ficha estadística
   * (en vez de acercar directamente; acercar queda como botón de la ficha).
   */
  zoneStats?: readonly ZoneMetric<DatedLinePoint>[];
}) {
  useDatosDeFigura(
    () => ({ unidad: unit, ...filasDeSeries(data, { key: 'date', label: 'Fecha' }, series) }),
    [data, series, unit],
  );
  const tickLabel =
    cadence === 'year'
      ? yearLabel
      : cadence === 'quarter'
        ? quarterLabel
        : monthly || yearTicks
          ? monthLabel
          : shortLabel;
  const sayLabel =
    cadence === 'year'
      ? yearLabel
      : cadence === 'quarter'
        ? quarterLabel
        : monthly
          ? longMonth
          : (label: string) => longDate.format(asDate(label));
  const [zone, setZone] = useState<{ from: string; to: string } | null>(null);
  const zoom = useRangeZoom(
    data.map((point) => point.date),
    zoneStats ? setZone : undefined,
  );
  const shown = zoom.visible(data);
  /* La zona vale mientras sus dos fechas sigan en pantalla. */
  const zoneFrom = zone ? shown.findIndex((row) => row.date === zone.from) : -1;
  const zoneTo = zone ? shown.findIndex((row) => row.date === zone.to) : -1;
  const zoneRows = zoneFrom >= 0 && zoneTo > zoneFrom ? shown.slice(zoneFrom, zoneTo + 1) : null;
  const closeZone = useCallback(() => setZone(null), []);
  const values = shown.flatMap((row) =>
    series.map((one) => row[one.key]).filter((value): value is number => typeof value === 'number'),
  );
  /* La espiga, si la hay: dónde corta el eje y cuántas lecturas quedan por encima. */
  let clipAt: number | null = null;
  if (clipOutliers && !fixedDomain && values.length > 20) {
    const sorted = [...values].sort((left, right) => left - right);
    const p97 = sorted[Math.floor(0.97 * (sorted.length - 1))] ?? 0;
    const top = sorted[sorted.length - 1] ?? 0;
    if (p97 > 0 && top > p97 * 2.5) clipAt = p97 * 1.25;
  }
  const clipped = clipAt === null ? 0 : values.filter((value) => value > (clipAt ?? 0)).length;
  const kept = clipAt === null ? values : values.filter((value) => value <= (clipAt ?? 0));
  const domain =
    fixedDomain ??
    (kept.length
      ? fittedDomain(referenceLine === undefined ? kept : [...kept, referenceLine])
      : undefined);

  /*
   * El eje mide lo que mide su rótulo más largo. Con 54 px fijos, «120.000.000» se cortaba por la
   * izquierda y el lector veía «0.000.000».
   */
  const axisDigits = axisDecimals(domain, decimals === 0 ? 0 : 1);
  const axisWidth = domain
    ? Math.max(
        54,
        Math.ceil(Math.max(...domain.map((edge) => number(edge, axisDigits).length)) * 6.8 + 12),
      )
    : 54;

  const renderTooltip = ({ active, payload, label }: TooltipRender) => {
    /* Con la ficha abierta, el emergente del cursor se calla: dos cajas encimadas no se leen. */
    if (zoneRows || !active || !payload?.length || typeof label !== 'string') return null;
    const point = payload[0]?.payload as DatedLinePoint | undefined;
    if (!point) return null;
    const rows = series
      .map((one) => ({ name: one.label, value: point[one.key] }))
      .filter((row): row is { name: string; value: number } => typeof row.value === 'number')
      .map((row) => ({ name: row.name, value: `${number(row.value, decimals)} ${unit}` }));
    return rows.length ? <TooltipShell label={sayLabel(label)} rows={rows} /> : null;
  };

  const frameClass =
    height === 'tall'
      ? 'chart-frame chart-frame-tall'
      : height === 'small'
        ? 'chart-frame chart-frame-small'
        : 'chart-frame';

  return (
    <div className={zoneStats ? 'chart-stack zona-grafico' : 'chart-stack'}>
      <ZoomExit zoom={zoom} format={sayLabel} />
      {zoneStats ? (
        <div className="zona-guia" data-export="skip">
          <span>Arrastre sobre el gráfico para ver la estadística de una zona.</span>
          <button
            type="button"
            className="chip"
            onClick={() => {
              const from = shown[0]?.date;
              const to = shown.at(-1)?.date;
              if (from && to) setZone({ from, to });
            }}
          >
            Estadística de todo lo visible
          </button>
        </div>
      ) : null}
      <div className={frameClass} onContextMenu={(event) => event.preventDefault()}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart
            data={shown}
            margin={{ top: 10, right: 14, bottom: 4, left: 4 }}
            onMouseDown={(event) => zoom.begin(event?.activeLabel)}
            onMouseMove={(event) => zoom.drag(event?.activeLabel)}
            onMouseUp={zoom.finish}
            onMouseLeave={zoom.finish}
          >
            <CartesianGrid {...GRID} />
            <XAxis dataKey="date" tickFormatter={tickLabel} minTickGap={52} {...AXIS} />
            <YAxis
              {...(domain ? { domain } : {})}
              {...(clipped ? { allowDataOverflow: true } : {})}
              tickCount={tickCountOf(domain)}
              width={axisWidth}
              tickFormatter={(value: number) => number(value, axisDigits)}
              {...AXIS}
            />
            <Tooltip content={renderTooltip} cursor={{ stroke: 'var(--rule)', strokeWidth: 1 }} />
            {(bands ?? []).map((band) => (
              <ReferenceArea
                key={`${band.from}-${band.to}`}
                x1={band.from}
                x2={band.to}
                fill="color-mix(in srgb, var(--axis-ink) 8%, var(--panel))"
                fillOpacity={1}
                label={{
                  value: band.label,
                  position: band.align === 'right' ? 'insideTopRight' : 'insideTopLeft',
                  fontSize: 11,
                  fill: 'var(--axis-ink)',
                }}
              />
            ))}
            {referenceLine === undefined ? null : (
              <ReferenceLine
                y={referenceLine}
                stroke="var(--axis-rule)"
                strokeWidth={1}
                {...(referenceLabel
                  ? {
                      label: {
                        value: referenceLabel,
                        position: 'insideBottomRight',
                        fontSize: 11,
                        fill: 'var(--axis-ink)',
                      },
                    }
                  : {})}
              />
            )}
            {series.map((one, index) => (
              <Line
                key={one.key}
                type={CURVA}
                dataKey={one.key}
                name={one.label}
                stroke={one.tone}
                strokeWidth={one.emphasis ? 2.4 : 1.6}
                {...(one.dashed ? { strokeDasharray: '4 3' } : {})}
                /*
                 * Un punto sin vecinos se dibuja; el resto, no.
                 *
                 * `connectNulls` está apagado a propósito, así que un tramo de
                 * una sola lectura no tiene segmento que trazar y con
                 * `dot={false}` no se pinta nada en absoluto: la serie aparece
                 * en la leyenda y no en el gráfico, que es peor que no estar,
                 * porque parece un fallo. Pasó con la primera jornada de una
                 * ficha estable recién incorporada. El punto solo aparece donde
                 * hace falta —una lectura aislada—, no en toda la serie, que
                 * volvería ilegibles las ochocientas jornadas de al lado.
                 */
                dot={
                  isolatedPoints(shown, one.key)
                    ? // El relleno va explícito: por defecto el marcador es
                      // blanco con el borde del color de la serie, y sin borde
                      // —que es lo que hace falta aquí— queda un disco blanco
                      // invisible sobre el panel claro.
                      { r: 2.8, strokeWidth: 0, fill: one.tone }
                    : false
                }
                connectNulls={false}
                animationDuration={index === 0 ? MOTION.duration : 0}
                animationEasing={MOTION.easing}
              />
            ))}
            {zoneRows && zone && !zoom.marking ? (
              <ReferenceArea
                x1={zone.from}
                x2={zone.to}
                stroke="var(--ink-faint)"
                fill="var(--ink)"
                fillOpacity={0.08}
              />
            ) : null}
            <ZoomBand zoom={zoom} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {zoneStats && zoneRows && !zoom.marking ? (
        <div className="zona-ancla">
          <ZoneStatsCard
            rows={zoneRows}
            metrics={zoneStats}
            side={(zoneFrom + zoneTo) / 2 < shown.length / 2 ? 'right' : 'left'}
            onZoom={
              zoneRows.length > 2 && zoneRows.length < shown.length && zone
                ? () => {
                    zoom.apply(zone.from, zone.to);
                    closeZone();
                  }
                : null
            }
            onClose={closeZone}
          />
        </div>
      ) : null}
      {/*
       * La clave va también con una sola serie. El panel del dólar real dibuja
       * una línea y su título dice de qué trata el panel, no qué es la línea ni
       * en qué unidad está; la leyenda lo dice, y es el mismo renglón que
       * llevan los gráficos de al lado.
       */}
      {series.length ? <ChartLegend items={lineLegend(series)} /> : null}
      {clipped ? (
        <p className="chart-clip-note">
          El eje llega hasta {number(domain?.[1] ?? 0, 0)} {unit}: {clipped}{' '}
          {clipped === 1 ? 'lectura queda' : 'lecturas quedan'} por encima y sigue
          {clipped === 1 ? '' : 'n'} en el emergente, la tabla y la descarga.
        </p>
      ) : null}
    </div>
  );
}

export interface RankLine {
  key: string;
  label: string;
  tone: string;
  /** El puesto de cada año en que la serie aparece; los años que faltan no se unen. */
  ranks: ReadonlyMap<number, number>;
}

/**
 * Puestos contra el tiempo, con el primero arriba.
 *
 * El eje va invertido porque en un ránking «subir» es bajar de número, y un
 * gráfico donde la empresa que mejora dibuja una línea que cae obliga a leer
 * al revés. Los años en que una empresa no está en la lista no se unen: una
 * línea que cruzara el hueco afirmaría puestos que Merco no publicó.
 */
export function RankLines({
  years,
  lines,
  floor = 100,
}: {
  years: readonly number[];
  lines: readonly RankLine[];
  /** El último puesto posible, que es el fondo del eje. */
  floor?: number;
}) {
  useDatosDeFigura(
    () => ({
      etiqueta: 'Posiciones',
      unidad: 'puesto',
      columnas: ['Año', ...lines.map((line) => line.label)],
      filas: years.map((year) => [year, ...lines.map((line) => celda(line.ranks.get(year)))]),
    }),
    [years, lines],
  );
  const data = years.map((year) => {
    const row: Record<string, number | null> = { year };
    for (const line of lines) row[line.key] = line.ranks.get(year) ?? null;
    return row;
  });
  const ticks = (
    floor <= 10 ? [1, 3, 5, 7, 10] : floor <= 25 ? [1, 5, 10, 15, 20, 25] : [1, 10, 25, 50, 75, 100]
  ).filter((tick) => tick <= floor);

  const renderTooltip = ({ active, payload, label }: TooltipRender) => {
    if (!active || !payload?.length) return null;
    const rows = lines
      .map((line) => ({ line, rank: line.ranks.get(Number(label)) }))
      .filter((row): row is { line: RankLine; rank: number } => row.rank !== undefined)
      .sort((left, right) => left.rank - right.rank)
      .map(({ line, rank }) => ({ name: line.label, value: `puesto ${rank}`, color: line.tone }));
    return rows.length ? <TooltipShell label={`Edición ${label}`} rows={rows} /> : null;
  };

  return (
    <div>
      <div className="chart-frame chart-frame-tall">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={data} margin={{ top: 12, right: 18, bottom: 4, left: 0 }}>
            <CartesianGrid {...GRID} />
            <XAxis dataKey="year" {...AXIS} minTickGap={16} />
            <YAxis
              reversed
              domain={[1, floor]}
              ticks={ticks}
              width={36}
              allowDecimals={false}
              {...AXIS}
            />
            <Tooltip content={renderTooltip} cursor={{ stroke: 'var(--rule)', strokeWidth: 1 }} />
            {lines.map((line, index) => (
              <Line
                key={line.key}
                type={CURVA}
                dataKey={line.key}
                name={line.label}
                stroke={line.tone}
                strokeWidth={2}
                dot={{ r: 3, strokeWidth: 0, fill: line.tone }}
                activeDot={{ r: 5, strokeWidth: 0, fill: line.tone }}
                connectNulls={false}
                animationDuration={index === 0 ? MOTION.duration : 0}
                animationEasing={MOTION.easing}
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {lines.length ? (
        <ChartLegend
          items={lines.map((line) => ({ color: line.tone, label: line.label, shape: 'line' }))}
        />
      ) : null}
    </div>
  );
}

export interface StackPart {
  key: string;
  label: string;
}

export interface YearStackRow {
  year: string;
  [part: string]: string | number;
}

/**
 * Una composición año a año: cuántas son de cada clase, apiladas.
 *
 * Es la pregunta del registro de comercio —cuántas empresas hay y de qué
 * tipo— y la del padrón de Impuestos. Apilado y no en líneas porque el total
 * es parte de la lectura: la columna entera es el país y cada tramo es una
 * parte de él. En modo `share` cada columna suma cien y lo que se lee es el
 * peso de cada clase, que es lo que el apilado absoluto esconde cuando una
 * clase es cien veces mayor que las otras.
 *
 * Las casillas de color son las de `SERIES`, en orden, y no se ciclan: la
 * séptima clase y las siguientes se pliegan en «Otros», que es el gris del
 * resto. El que llama decide el orden; el primero es el de abajo.
 */
export function YearStackBars({
  data,
  parts,
  mode = 'count',
  unit = 'empresas',
  height = 240,
  marks,
}: {
  data: YearStackRow[];
  parts: readonly StackPart[];
  mode?: 'count' | 'share';
  unit?: string;
  height?: number;
  /** Años con una nota: un quiebre de la serie, un corte parcial. */
  marks?: ReadonlyArray<{ year: string; label: string }>;
}) {
  useDatosDeFigura(
    () => ({
      etiqueta: 'Composición por año',
      unidad: unit,
      columnas: ['Año', ...parts.map((part) => part.label)],
      filas: data.map((row) => [row.year, ...parts.map((part) => celda(row[part.key]))]),
    }),
    [data, parts, unit],
  );
  const shown = parts.slice(0, SERIES.length);
  const folded = parts.slice(SERIES.length);
  const keys = [...shown.map((part) => part.key), ...(folded.length ? ['__rest'] : [])];
  const labels = new Map<string, string>([
    ...shown.map((part) => [part.key, part.label] as const),
    ['__rest', `Otros (${folded.length})`],
  ]);
  const rows = data.map((row) => {
    const out: YearStackRow = { year: row.year };
    let total = 0;
    for (const part of parts)
      total += typeof row[part.key] === 'number' ? (row[part.key] as number) : 0;
    for (const part of shown) {
      const value = typeof row[part.key] === 'number' ? (row[part.key] as number) : 0;
      out[part.key] = mode === 'share' && total ? (value / total) * 100 : value;
    }
    if (folded.length) {
      const rest = folded.reduce(
        (sum, part) => sum + (typeof row[part.key] === 'number' ? (row[part.key] as number) : 0),
        0,
      );
      out.__rest = mode === 'share' && total ? (rest / total) * 100 : rest;
    }
    out.__total = total;
    return out;
  });
  const say = (value: number): string =>
    mode === 'share' ? `${number(value, 1)} %` : `${number(value, 0)} ${unit}`;
  const renderTooltip = ({ active, payload, label }: TooltipRender) => {
    if (!active || !payload?.length) return null;
    const point = payload[0]?.payload as YearStackRow | undefined;
    if (!point) return null;
    const lines = [...keys].reverse().map((key, index) => ({
      name: labels.get(key) ?? key,
      value: say(typeof point[key] === 'number' ? (point[key] as number) : 0),
      color: key === '__rest' ? 'var(--series-rest)' : seriesTone(keys.length - 1 - index),
    }));
    const mark = marks?.find((one) => one.year === String(label));
    return (
      <TooltipShell
        label={`${String(label)} · ${number(Number(point.__total ?? 0), 0)} ${unit} en total`}
        rows={lines}
        {...(mark ? { note: mark.label } : {})}
      />
    );
  };
  return (
    <div className="chart-stack">
      <div className="chart-frame" style={{ height: framed(height) }}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={rows} margin={{ top: 14, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid {...GRID} />
            <XAxis dataKey="year" minTickGap={10} {...AXIS} />
            <YAxis
              width={mode === 'share' ? 40 : 58}
              tickFormatter={(value: number) =>
                mode === 'share'
                  ? `${value} %`
                  : value >= 1000
                    ? `${number(value / 1000, 0)} mil`
                    : number(value, 0)
              }
              {...(mode === 'share' ? { domain: [0, 100] as [number, number] } : {})}
              {...AXIS}
            />
            <Tooltip content={renderTooltip} cursor={{ fill: 'var(--rule-soft)' }} />
            {marks?.map((mark) => (
              <ReferenceLine
                key={mark.year}
                x={mark.year}
                stroke="var(--rule)"
                strokeDasharray="3 3"
                label={{ value: '◆', position: 'top', fill: 'var(--ink-faint)', fontSize: 11 }}
              />
            ))}
            {keys.map((key, index) => (
              <Bar
                key={key}
                dataKey={key}
                name={labels.get(key) ?? key}
                stackId="anio"
                fill={key === '__rest' ? 'var(--series-rest)' : seriesTone(index)}
                maxBarSize={BAR_CAP * 2}
                {...STACK_GAP}
                {...(index === keys.length - 1
                  ? { radius: [4, 4, 0, 0] as [number, number, number, number] }
                  : {})}
                animationDuration={index === 0 ? MOTION.duration : 0}
                animationEasing={MOTION.easing}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ChartLegend
        items={keys.map((key, index) => ({
          color: key === '__rest' ? 'var(--series-rest)' : seriesTone(index),
          label: labels.get(key) ?? key,
        }))}
      />
    </div>
  );
}
