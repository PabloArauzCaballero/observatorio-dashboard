'use client';

import { useMemo, useState } from 'react';
import { MacroChart } from './charts';
import { Icon } from './icons';
import { ANY, choiceOf, list, toggle, without } from '@/lib/choice';
import { titled } from '@/lib/trade-text';
import type { Choice } from '@/lib/choice';
import type { TradeCodes, TradeView } from '@/lib/trade-records';
import type { Dimension, FilterKey } from '@/lib/trade-records-query';
import { TradeRail } from './trade-records-rail';
import { LimiteAviso } from './limite-aviso';
import { useTradeViews } from './trade-records-fetch';
import { TradeWorld } from './trade-records-world';
import {
  Headlines,
  RankingPanel,
  SOURCE_ADUANA,
  change,
  millions,
  say,
  weightName,
} from './trade-records-panels';
import { Panel } from '@/components/ui/panel';

/**
 * «Detalle aduanero»: la base de comercio exterior del INE, filtrable.
 *
 * Todo lo que el lector elige —flujo, años, producto, país, departamento,
 * clasificación— recorta a la vez la serie, los tres ránkings y las cifras de
 * arriba. Tocar una barra la pone en el filtro (Ctrl/⌘ suma) y cada ránking se
 * sigue contando sin su propio filtro, para que la alternativa quede a la
 * vista. En producto, tocar un capítulo baja un nivel: capítulo → partida →
 * subpartida → NANDINA. El mapa del mundo de arriba pinta a qué países va (o de
 * cuáles viene) lo que quedó filtrado, y tocar un país abre su ficha.
 */

export type Filters = Record<FilterKey, Choice>;

/**
 * Los filtros que significan lo mismo en las dos direcciones del comercio: al
 * pasar de exportaciones a importaciones —con el mapa o con el carril— el país,
 * el departamento y el producto siguen elegidos. La actividad, el grupo
 * tradicional y el tipo de flujo son de las exportaciones; el uso económico, de
 * las importaciones: esos no tienen equivalente y se sueltan.
 */
const SHARED_FILTERS: readonly FilterKey[] = ['product', 'section', 'country', 'department'];

export const NO_FILTERS: Filters = {
  product: ANY,
  section: ANY,
  country: ANY,
  department: ANY,
  activity: ANY,
  traditional: ANY,
  use: ANY,
  kind: ANY,
};

const LEVELS: ReadonlyArray<{ by: Dimension; label: string }> = [
  { by: 'section', label: 'Sección' },
  { by: 'chapter', label: 'Capítulo' },
  { by: 'heading', label: 'Partida (4)' },
  { by: 'subheading', label: 'Subpartida (6)' },
  { by: 'nandina', label: 'NANDINA (10)' },
];

const CLASSES: Record<'X' | 'M', ReadonlyArray<{ by: Dimension; label: string }>> = {
  X: [
    { by: 'traditionalGroup', label: 'Tradicional / no tradicional' },
    { by: 'traditional', label: 'Grupo de producto' },
    { by: 'activityGroup', label: 'Sector' },
    { by: 'activity', label: 'Actividad' },
  ],
  M: [
    { by: 'useGroup', label: 'Gran categoría' },
    { by: 'use', label: 'Uso o destino económico' },
  ],
};

const MONTHS = [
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

function Switch<T extends string>({
  options,
  value,
  onChange,
}: {
  options: ReadonlyArray<{ by: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <div className="chart-kind" role="group">
      {options.map((option) => (
        <button
          key={option.by}
          type="button"
          className={option.by === value ? 'chip chip-on' : 'chip'}
          aria-pressed={option.by === value}
          onClick={() => onChange(option.by)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** Mil millones o más sin decimales: en una cifra clave el decimal sólo ocupa sitio. */
const headline = (usd: number): string => (usd >= 1e9 ? say(usd / 1_000_000, 0) : millions(usd));

/** «26 · Minerales, escorias y cenizas» → «Minerales, escorias y cenizas», recortado. */
function shortName(label: string): string {
  const name = label.replace(/^\d+ · /u, '');
  return name.length > 34 ? `${name.slice(0, 33)}…` : name;
}

/** Los códigos que forman un grupo (zona, sector, clase) según el catálogo. */
function membersOf(codes: TradeCodes['codes'], dimension: string, group: string): string[] {
  return (codes[dimension] ?? [])
    .filter((entry) => entry.parent === group)
    .map((entry) => entry.code);
}

export function TradeRecordsExplorer({ catalogue }: { catalogue: TradeCodes }) {
  const coverage = (grain: string) => catalogue.coverage.find((entry) => entry.grain === grain);
  const [flow, setFlow] = useState<'X' | 'M'>('X');
  const span = flow === 'X' ? coverage('X_DETAIL') : coverage('M_DETAIL');
  const monthly = flow === 'X' ? coverage('X_DETAIL') : coverage('M_MONTHLY');
  const first = span?.first ?? 2010;
  const last = span?.last ?? 2025;
  const lastMonth = monthly?.lastMonth ?? 12;
  const lastFull = lastMonth < 12 ? last - 1 : last;

  const [yearFrom, setYearFrom] = useState<number | null>(null);
  const [yearTo, setYearTo] = useState<number | null>(null);
  const to = Math.min(Math.max(yearTo ?? lastFull, first), last);
  const from = Math.min(Math.max(yearFrom ?? to - 9, first), to);
  const [sameMonths, setSameMonths] = useState(false);
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [names, setNames] = useState<Record<string, string>>({});
  const [level, setLevel] = useState<Dimension>('chapter');
  const [geo, setGeo] = useState<Dimension>('country');
  const [classBy, setClassBy] = useState<Dimension>('traditionalGroup');
  const [seriesBy, setSeriesBy] = useState<Dimension>('year');
  /** El último país tocado, para la ficha del mapa; sólo cuenta mientras siga en el filtro. */
  const [lastCountry, setLastCountry] = useState<string | null>(null);
  const [measure, setMeasure] = useState<'usd' | 'kg' | 'unit'>('usd');
  const shownClass = CLASSES[flow].some((option) => option.by === classBy)
    ? classBy
    : CLASSES[flow][0]!.by;

  const url = useMemo(() => {
    const params = new URLSearchParams({
      flow,
      from: String(from),
      to: String(to),
      views:
        `serie:${seriesBy},productos:${level}:30,geo:${geo}:${geo === 'country' ? 300 : 30},` +
        `deptos:department:12,clase:${shownClass}:25${geo === 'country' ? '' : ',mapa:country:300'}`,
    });
    if (sameMonths && lastMonth < 12) params.set('months', `1-${lastMonth}`);
    for (const [key, choice] of Object.entries(filters)) {
      if (choice.size) params.set(key, list(choice).join(','));
    }
    return `/api/comercio-exterior/aduana?${params.toString()}`;
  }, [flow, from, to, seriesBy, level, geo, shownClass, sameMonths, lastMonth, filters]);

  const { views, loading, failed, limit } = useTradeViews(url);

  /**
   * Para el mapa de crecimiento: un solo año por país, con los mismos filtros.
   * Si el año está incompleto, los dos años se recortan a los meses publicados
   * —enero-julio contra enero-julio—, porque comparar siete meses con doce
   * pinta de rojo al mundo entero. Las importaciones por país no tienen mes:
   * ahí sólo se recorta si el lector lo pidió (y la vista lo dirá).
   */
  const growthMonths =
    (sameMonths || (flow === 'X' && to === last)) && lastMonth < 12 ? lastMonth : null;
  const yearUrl = (year: number): string => {
    const params = new URLSearchParams({
      flow,
      from: String(year),
      to: String(year),
      views: 'mapa:country:300',
    });
    if (growthMonths) params.set('months', `1-${growthMonths}`);
    for (const [key, choice] of Object.entries(filters)) {
      if (choice.size) params.set(key, list(choice).join(','));
    }
    return `/api/comercio-exterior/aduana?${params.toString()}`;
  };

  const pickInto = (key: FilterKey, values: readonly string[], add: boolean, label?: string) => {
    setFilters((current) => {
      let next = current[key];
      if (values.length === 1) next = toggle(next, values[0]!, add);
      else {
        const all = values.every((value) => next.has(value));
        next = all ? ANY : add ? new Set([...next, ...values]) : choiceOf(...values);
      }
      return { ...current, [key]: next };
    });
    if (label && values.length === 1)
      setNames((current) => ({ ...current, [`${key}:${values[0]}`]: label }));
  };

  const pickProduct = (code: string, add: boolean) => {
    const label = views?.productos?.items.find((item) => item.key === code)?.label;
    if (level === 'section') pickInto('section', [code], add, label);
    else pickInto('product', [code], add, label);
    const next = LEVELS.findIndex((entry) => entry.by === level) + 1;
    if (!add && next < LEVELS.length) setLevel(LEVELS[next]!.by);
  };
  const pickGeo = (code: string, add: boolean) => {
    if (geo === 'zone') pickInto('country', membersOf(catalogue.codes, 'COUNTRY', code), add);
    else pickCountry([code], add);
  };
  /** Del mapa, del ránking o del carril: un país tocado es el de la ficha. */
  const pickCountry = (codes: readonly string[], add: boolean, label?: string) => {
    pickInto('country', codes, add, label);
    if (codes.length) setLastCountry(codes[0]!);
  };
  const countryName = (code: string): string =>
    names[`country:${code}`] ??
    titled((catalogue.codes.COUNTRY ?? []).find((entry) => entry.code === code)?.name ?? code);
  const focus =
    lastCountry && filters.country.has(lastCountry)
      ? lastCountry
      : ([...filters.country].sort()[0] ?? null);
  /** Pasa de exportaciones a importaciones sin perder lo que significa lo mismo en las dos. */
  const changeFlow = (next: 'X' | 'M') => {
    if (next === flow) return;
    setFlow(next);
    setFilters((current) => ({
      ...NO_FILTERS,
      ...Object.fromEntries(SHARED_FILTERS.map((key) => [key, current[key]])),
    }));
    setLevel('chapter');
    setYearFrom(null);
    setYearTo(null);
  };
  const pickClass = (code: string, add: boolean) => {
    if (shownClass === 'activityGroup')
      pickInto('activity', membersOf(catalogue.codes, 'ACTIVITY', code), add);
    else if (shownClass === 'traditionalGroup')
      pickInto('traditional', membersOf(catalogue.codes, 'TRADITIONAL', code), add);
    else if (shownClass === 'activity') pickInto('activity', [code], add);
    else if (shownClass === 'traditional') pickInto('traditional', [code], add);
    else if (shownClass === 'useGroup') {
      const members = (catalogue.codes.USE ?? [])
        .map((entry) => entry.code)
        .filter((use) => use.startsWith(code));
      pickInto('use', members, add);
    } else pickInto('use', [code], add);
  };

  const verb = flow === 'X' ? 'Exportaciones' : 'Importaciones';
  const value = flow === 'X' ? 'FOB' : 'CIF frontera';
  const who = flow === 'X' ? 'destino' : 'origen';
  const period = sameMonths && lastMonth < 12 ? `enero-${MONTHS[lastMonth - 1]}` : null;
  const series = views?.serie;
  const byYear = new Map<number, { usd: number; kg: number }>();
  for (const item of series?.items ?? []) {
    const year = Number(item.key?.slice(0, 4));
    const entry = byYear.get(year) ?? { usd: 0, kg: 0 };
    entry.usd += item.usd;
    entry.kg += item.kg;
    byYear.set(year, entry);
  }
  const total = [...byYear.values()].reduce((sum, entry) => sum + entry.usd, 0);
  const current = byYear.get(to);
  const prior = byYear.get(to - 1);
  /** La vista por país trae todos; el ránking dibuja los treinta primeros. */
  const geoView = views?.geo ? { ...views.geo, items: views.geo.items.slice(0, 30) } : undefined;
  const mapView = geo === 'country' ? views?.geo : views?.mapa;
  const topGeo = geoView?.items[0];
  const geoTotal = (geoView?.items ?? []).reduce((sum, item) => sum + item.usd, 0);
  const topProduct = views?.productos?.items[0];
  const productTotal = (views?.productos?.items ?? []).reduce((sum, item) => sum + item.usd, 0);
  const growth = change(current?.usd ?? null, prior?.usd ?? null);
  const partialLast = to === last && lastMonth < 12 && !period;

  const seriesData = (series?.items ?? []).map((item) => ({
    period: item.key ?? '',
    value:
      measure === 'usd'
        ? item.usd / 1_000_000
        : measure === 'kg'
          ? item.kg / 1_000_000
          : item.kg > 0
            ? item.usd / item.kg
            : 0,
  }));
  const measureUnit =
    measure === 'usd' ? 'millones de USD' : measure === 'kg' ? 'miles de toneladas' : 'USD por kg';
  const context = `${verb} de Bolivia ${from}-${to}${period ? ` (${period})` : ''}, INE; filtros: ${
    Object.entries(filters)
      .filter(([, choice]) => choice.size)
      .map(([key, choice]) => `${key}=${list(choice).join('|')}`)
      .join('; ') || 'ninguno'
  }`;

  const headlineItems = [
    {
      label: `${verb} ${from}-${to}${period ? ` (${period})` : ''}`,
      value: `${headline(total)} M USD`,
      hint: `Valor ${value}, suma del periodo`,
    },
    {
      label: `${verb} ${to}`,
      value: current ? `${headline(current.usd)} M USD` : '—',
      hint:
        growth === null
          ? 'Sin año anterior para comparar'
          : `${growth >= 0 ? '+' : ''}${say(growth, 1)} % frente a ${to - 1}`,
    },
    {
      label: `Toneladas ${to}`,
      value: current ? say(current.kg / 1000, 0) : '—',
      hint: weightName(flow),
    },
    {
      label: `USD por kg ${to}`,
      value: current && current.kg > 0 ? say(current.usd / current.kg, 2) : '—',
      hint: 'Valor unitario medio de lo filtrado',
    },
    {
      label: `Principal ${geo === 'zone' ? 'zona' : 'país'} de ${who}`,
      value: topGeo?.label ?? '—',
      hint: topGeo && geoTotal ? `${say((topGeo.usd / geoTotal) * 100, 1)} % de lo dibujado` : '',
    },
    {
      label: 'Principal producto',
      value: topProduct ? shortName(topProduct.label) : '—',
      hint:
        topProduct && productTotal
          ? `${say((topProduct.usd / productTotal) * 100, 1)} % de lo dibujado`
          : '',
    },
  ];

  return (
    <>
      <header className="page-intro">
        <h3 className="page-intro-title">
          Comercio exterior por partida, país, departamento y mes
        </h3>
        <p className="page-intro-lede">
          Base de comercio exterior del INE, construida con las declaraciones de aduana. Cruza
          producto, país, departamento y mes; los años más recientes son preliminares.
        </p>
        <details className="panel-note">
          <summary>Qué trae la base</summary>
          <p>
            El INE construye la base con cada declaración de aduana: exportaciones desde{' '}
            {coverage('X_DETAIL')?.first ?? 1992} por partida de diez dígitos de la Nomenclatura
            Común Andina (NANDINA), país de destino, departamento de origen y mes (valor FOB, libre
            a bordo); importaciones desde {coverage('M_DETAIL')?.first ?? 2010} por partida y país
            de origen cada año, y por uso económico, capítulo y departamento cada mes (valor CIF en
            frontera: costo, seguro y flete). Los totales coinciden al centavo con los cuadros
            oficiales del INE; los años más recientes son preliminares y están sujetos a revisión.
            El mapa del mundo muestra a qué países va, o de cuáles viene, el comercio que dejan los
            filtros; al seleccionar un país se abre su ficha con productos y departamentos.
          </p>
        </details>
        <a className="jump-to-filters" href="#aduana-filtros">
          <Icon name="filtro" size={14} />
          Ir a los filtros
        </a>
      </header>

      <div className="workspace">
        <TradeRail
          catalogue={catalogue}
          flow={flow}
          onFlow={changeFlow}
          bounds={{ first, last, lastMonth }}
          from={from}
          to={to}
          onYears={(nextFrom, nextTo) => {
            setYearFrom(nextFrom);
            setYearTo(nextTo);
          }}
          sameMonths={sameMonths}
          onSameMonths={setSameMonths}
          filters={filters}
          names={names}
          onPick={(key, values, add, label) =>
            key === 'country' && values.length === 1
              ? pickCountry(values, add, label)
              : pickInto(key, values, add, label)
          }
          onRemove={(key, code) =>
            setFilters((current) => ({ ...current, [key]: without(current[key], code) }))
          }
          onClear={() => setFilters(NO_FILTERS)}
        />

        <div
          className={
            loading ? 'workspace-main guest-board aduana-cargando' : 'workspace-main guest-board'
          }
        >
          {failed && limit ? (
            <LimiteAviso aviso={limit} />
          ) : failed ? (
            <div className="callout">
              No se pudo leer la base aduanera. Recargar la página o volver en unos minutos.
            </div>
          ) : null}
          {partialLast ? (
            <div className="callout">
              <strong>{to} está incompleto:</strong> el INE publicó datos hasta{' '}
              {MONTHS[lastMonth - 1]}. La opción «Mismo periodo de cada año», en los filtros,
              compara solo los mismos meses de cada año.
            </div>
          ) : null}

          <Panel
            id="aduana-cifras"
            title={`Cifras clave de ${verb.toLowerCase()} (millones de USD, toneladas y USD por kg)`}
            lede="Seis indicadores sobre la selección de los filtros: valor del periodo, valor del último año, peso, valor unitario, principal socio y principal producto."
            source={SOURCE_ADUANA}
            data={() => ({
              columnas: ['Cifra', 'Valor', 'Nota'],
              filas: headlineItems.map((item) => [item.label, item.value, item.hint]),
              nota: context,
            })}
          >
            <Headlines items={headlineItems} />
          </Panel>

          <TradeWorld
            flow={flow}
            onFlow={changeFlow}
            view={mapView}
            from={from}
            to={to}
            period={period}
            growth={{
              url: yearUrl,
              first,
              period: growthMonths ? `enero-${MONTHS[growthMonths - 1]}` : null,
            }}
            country={filters.country}
            focus={focus}
            nameOf={countryName}
            onPick={(members, add, label) => pickCountry(members, add, label)}
          />

          <Panel
            id="aduana-serie"
            title={`${verb} de Bolivia por ${seriesBy === 'year' ? 'año' : 'mes'} (${measureUnit})`}
            lede={`Serie con todos los filtros aplicados. El valor unitario divide el valor entre el peso (${weightName(flow)}); sube por precio o por cambios en la mezcla de productos.`}
            source={SOURCE_ADUANA}
          >
            <div className="fx-filters">
              <Switch
                options={[
                  { by: 'year' as Dimension, label: 'Por año' },
                  { by: 'month' as Dimension, label: 'Por mes' },
                ]}
                value={seriesBy}
                onChange={setSeriesBy}
              />
              <Switch
                options={[
                  { by: 'usd' as const, label: 'Valor' },
                  { by: 'kg' as const, label: 'Peso' },
                  { by: 'unit' as const, label: 'USD por kg' },
                ]}
                value={measure}
                onChange={setMeasure}
              />
            </div>
            {series?.unavailable ? (
              <div className="callout">{series.unavailable}</div>
            ) : seriesData.length > 1 ? (
              <MacroChart
                data={seriesData}
                unit={measureUnit}
                tone={flow === 'X' ? 'var(--official)' : 'var(--parallel)'}
                label={verb}
              />
            ) : (
              <div className="callout">Sin comercio declarado con estos filtros.</div>
            )}
          </Panel>

          <RankingPanel
            id="aduana-productos"
            title={`${verb} por ${LEVELS.find((entry) => entry.by === level)?.label.toLowerCase()} (millones de USD, ${from}-${to})`}
            lede="Productos ordenados por valor en el periodo, con todos los filtros aplicados."
            note="Al seleccionar una barra se filtra por ella y se baja un nivel; con Ctrl/⌘ se suma sin bajar. Los niveles van de capítulo a partida, subpartida y NANDINA, y los niveles superiores ya elegidos siguen aplicados."
            view={views?.productos}
            chosen={level === 'section' ? filters.section : filters.product}
            onPick={pickProduct}
            flow={flow}
            lastYear={to}
            context={context}
            controls={<Switch options={LEVELS} value={level} onChange={setLevel} />}
          />

          <div className="grid-pair">
            <RankingPanel
              id="aduana-paises"
              title={`${verb} por ${geo === 'zone' ? 'zona económica' : `país de ${who}`} (millones de USD, ${from}-${to})`}
              lede="Con todos los filtros aplicados salvo el de país."
              note="Al seleccionar una barra se añade al filtro de país; con Ctrl/⌘ se suman varias."
              view={geoView}
              chosen={filters.country}
              onPick={pickGeo}
              flow={flow}
              lastYear={to}
              context={context}
              controls={
                <Switch
                  options={[
                    { by: 'country' as Dimension, label: 'País' },
                    { by: 'zone' as Dimension, label: 'Zona económica' },
                  ]}
                  value={geo}
                  onChange={setGeo}
                />
              }
            />
            <RankingPanel
              id="aduana-departamentos"
              title={`${verb} por departamento de ${flow === 'X' ? 'origen' : 'destino'} (millones de USD, ${from}-${to})`}
              lede={
                flow === 'X'
                  ? 'Departamento de origen de la mercancía, con todos los filtros aplicados salvo el de departamento.'
                  : 'Departamento de destino declarado. Las importaciones por departamento no incluyen el país, por lo que esta vista queda vacía cuando hay un país elegido.'
              }
              view={views?.deptos}
              chosen={filters.department}
              onPick={(code, add) => pickInto('department', [code], add)}
              flow={flow}
              lastYear={to}
              context={context}
            />
          </div>

          <RankingPanel
            id="aduana-clasificacion"
            title={`${verb} por ${CLASSES[flow].find((entry) => entry.by === shownClass)?.label.toLowerCase()} (millones de USD, ${from}-${to})`}
            lede={
              flow === 'X'
                ? 'Clasificaciones que el INE asigna a cada partida: tradicionales (minerales e hidrocarburos) frente a no tradicionales, y la actividad económica que la produce.'
                : 'Clasificación por Uso o Destino Económico (CUODE) del INE: bienes de consumo, materias primas y bienes intermedios, bienes de capital y combustibles.'
            }
            view={views?.clase}
            chosen={
              shownClass === 'use' || shownClass === 'useGroup'
                ? filters.use
                : shownClass.startsWith('activity')
                  ? filters.activity
                  : filters.traditional
            }
            onPick={pickClass}
            flow={flow}
            lastYear={to}
            context={context}
            controls={<Switch options={CLASSES[flow]} value={shownClass} onChange={setClassBy} />}
          />
        </div>
      </div>
    </>
  );
}
