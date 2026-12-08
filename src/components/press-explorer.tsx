'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { ChartLegend } from './charts';
import { Icon } from './icons';
import { LimiteAviso } from './limite-aviso';
import { leerAvisoDeLimite, type AvisoDeLimite } from '@/lib/limite-mensajes';
import type { IconName } from './icons';
import { FilterHint, PickedCount } from './filters';
import { PressPulse } from './press-pulse';
import { Panel } from '@/components/ui/panel';
import {
  ECONOMIC_TOPICS,
  NO_SELECTION,
  activeCount,
  countsFor,
  isUpperBound,
  pressQuery,
  totalFor,
} from '@/lib/cross-filter';
import type { PressDimension, PressSelection } from '@/lib/cross-filter';
import {
  additive,
  describe,
  list,
  multiTitle,
  picked,
  same,
  toggle as toggleChoice,
  without,
} from '@/lib/choice';
import type { PressArticle, PressCube } from '@/lib/series';

/**
 * What the Bolivian press published, sliced from any visual on the page.
 *
 * Every count here speaks for the whole corpus, not for the page of stories on
 * screen: the panel holds a cross-tabulation of all twenty-two thousand
 * articles and re-sums it on every click, while the stories themselves are
 * fetched for the selection. The alternative — filtering a cached first
 * thousand — produces a filter that says "338" beside a corpus of 22,302, which
 * is a number that means nothing to the reader it is shown to.
 *
 * This section answers a question no series can: why a number moved. A fuel
 * decree, a blockade or a shortage is reported days before any table records
 * its effect, and an official figure never explains itself.
 *
 * It is also the section where provenance matters most, so the panel is blunt
 * about what it is showing. An outlet reporting that the dollar rose is not a
 * reading of the dollar — it is a report, and nothing here reaches a series.
 * The subject is derived from the headline, not published by the outlet, and
 * coverage that no economic rule matches stays under «Otros» rather than being
 * filed somewhere flattering.
 */

const TOPIC_LABEL: Record<string, string> = {
  HIDROCARBUROS: 'Hidrocarburos',
  CAMBIARIO: 'Tipo de cambio',
  PRECIOS: 'Precios',
  MONETARIO: 'Monetario y financiero',
  FISCAL: 'Fiscal',
  COMERCIO_EXTERIOR: 'Comercio exterior',
  SECTOR_REAL: 'Sector real',
  LABORAL: 'Laboral',
  ENERGIA: 'Energía y electricidad',
  INFRAESTRUCTURA: 'Obras e infraestructura',
  SALUD: 'Salud',
  EDUCACION: 'Educación',
  SOCIAL: 'Social',
  ACTIVIDAD: 'Actividad económica',
  CONFLICTO: 'Conflicto social',
  POLITICA: 'Política y Estado',
  EMPRESARIAL: 'Empresas y marcas',
  CLIMA: 'Clima y desastres',
  CRONICA_ROJA: 'Crónica roja',
  JUDICIAL: 'Justicia y tribunales',
  CULTURA: 'Cultura y turismo',
  DEPORTES: 'Deportes',
  INTERNACIONAL: 'Internacional',
  OTROS: 'Otros temas',
};

const TOPIC_ICON: Record<string, IconName> = {
  HIDROCARBUROS: 'gota',
  CAMBIARIO: 'balanza',
  PRECIOS: 'etiqueta',
  MONETARIO: 'monedas',
  FISCAL: 'banco',
  COMERCIO_EXTERIOR: 'globo',
  SECTOR_REAL: 'fabrica',
  LABORAL: 'personas',
  ENERGIA: 'rayo',
  INFRAESTRUCTURA: 'casco',
  SALUD: 'corazon',
  EDUCACION: 'capas',
  SOCIAL: 'personas',
  ACTIVIDAD: 'tendencia',
  CONFLICTO: 'rayo',
  POLITICA: 'banco',
  EMPRESARIAL: 'maletin',
  CLIMA: 'gota',
  CRONICA_ROJA: 'escudo',
  JUDICIAL: 'banco',
  CULTURA: 'hoja',
  DEPORTES: 'diana',
  INTERNACIONAL: 'globo',
  OTROS: 'cajas',
};

const TONE_LABEL: Record<string, string> = {
  ALARMA: 'Alarma',
  CONFLICTO: 'Conflicto',
  DETERIORO: 'Deterioro',
  INCERTIDUMBRE: 'Incertidumbre',
  MEJORA: 'Mejora',
  DESINFORMACION: 'Desinformación',
  MEDIDA: 'Medida tomada',
  DECLARACION: 'Declaración',
  NEUTRO: 'Sin marca',
};

const REGION_LABEL: Record<string, string> = {
  SANTA_CRUZ: 'Santa Cruz',
  LA_PAZ: 'La Paz',
  COCHABAMBA: 'Cochabamba',
  ORURO: 'Oruro',
  POTOSI: 'Potosí',
  TARIJA: 'Tarija',
  CHUQUISACA: 'Chuquisaca',
  BENI: 'Beni',
  PANDO: 'Pando',
  NACIONAL: 'Sin departamento',
};

/**
 * Un tema es un nombre, no una cantidad, así que todas las barras van del
 * mismo color y la elegida va en tinta.
 *
 * Antes se recorrían cinco colores por puesto en el ranking, y el comentario
 * que lo acompañaba decía la verdad —«para que el color nunca implique una
 * categoría»—: era un canal encendido sin nada que decir. Peor: el color
 * cambiaba de rubro en cuanto cambiaba el orden, así que quien había aprendido
 * que «Economía» era el naranja se lo encontraba azul al filtrar. Con un solo
 * tono, lo que queda pintado es el único dato que hay: el largo de la barra.
 */
const BAR_TONE = 'var(--official)';

/** Quién dice lo que se cuenta aquí: las notas son de los medios, el tema lo deriva el Observatorio. */
const PRESS_SOURCE =
  'Medios de prensa bolivianos (cada nota enlaza a su medio); tema asignado por DatosBolivia.com a partir del titular (ver «Método»)';

/** One page of the register; the API is asked for exactly this many. */
const PAGE_SIZE = 60;

interface Chip {
  dimension: PressDimension;
  value: string;
  label: string;
  icon: IconName;
}

/**
 * Una pastilla por categoria elegida, no una por dimension.
 *
 * Con varias categorias en la misma dimension, una sola pastilla que dijera
 * «Tono» no podria quitarse de a una, y quitar las cinco de un golpe no es lo
 * que pide quien se equivoco en la quinta. Cada pastilla nombra un valor y lo
 * quita solo a el.
 */
function chipsFor(selection: PressSelection, terms: PressCube['terms']): Chip[] {
  const out: Chip[] = [];
  const add = (
    dimension: PressDimension,
    label: (value: string) => string,
    icon: (value: string) => IconName,
  ): void => {
    if (same(selection[dimension], NO_SELECTION[dimension])) return;
    for (const value of list(selection[dimension])) {
      out.push({ dimension, value, label: label(value), icon: icon(value) });
    }
  };

  add(
    'topic',
    (value) => (value === ECONOMIC_TOPICS ? 'Solo económicos' : (TOPIC_LABEL[value] ?? value)),
    (value) => TOPIC_ICON[value] ?? 'cajas',
  );
  add(
    'year',
    (value) => value,
    () => 'calendario',
  );
  add(
    'tone',
    (value) => TONE_LABEL[value] ?? value,
    () => 'campana',
  );
  add(
    'region',
    (value) => REGION_LABEL[value] ?? value,
    () => 'globo',
  );
  add(
    'outlet',
    (value) => value,
    () => 'ventana',
  );
  add(
    'term',
    (value) => terms.find((entry) => entry.term === value)?.label ?? value,
    () => 'etiqueta',
  );
  return out;
}

export function PressExplorer({
  cube,
  initialArticles,
  span,
}: {
  cube: PressCube;
  initialArticles: PressArticle[];
  span: {
    total: number;
    outlets: number;
    firstDay: string | null;
    lastDay: string | null;
    unmarked: { archive: number; live: number; archiveLength: number; liveLength: number };
  };
}) {
  const [selection, setSelection] = useState<PressSelection>(NO_SELECTION);
  const [search, setSearch] = useState('');
  const [articles, setArticles] = useState<PressArticle[]>(initialArticles);
  /**
   * The cross-tabulation every visual is counted from.
   *
   * It is the whole corpus until the reader searches, and there is no text in
   * it to search — so a searching request brings back a cube rebuilt under the
   * same predicate and it takes over. Without that the tone strip, the years
   * and the vocabulary all keep reporting the corpus while the stories below
   * report the search, and the figures on the page are simply wrong.
   */
  const [searchCube, setSearchCube] = useState<PressCube | null>(null);
  const [loading, setLoading] = useState(false);
  /**
   * Whether the last request failed.
   *
   * A failed request used to render as an empty result: zero stories under a
   * count of zero, which reads as "there is nothing here" when what happened is
   * "we could not find out". The panel says which.
   */
  const [failed, setFailed] = useState(false);
  /**
   * El aviso del tope por dirección (429), cuando eso fue lo que falló.
   *
   * Un 429 no es «no se pudo consultar»: la consulta funciona y el servidor dice
   * cuánto se pidió y cuánto hay que esperar. Se muestra su texto, no uno genérico.
   */
  const [limit, setLimit] = useState<AvisoDeLimite | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  /** Which page of the register is on screen, counted in stories skipped. */
  const [offset, setOffset] = useState(0);

  const toggle = (id: string) =>
    setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  /**
   * Un clic sobre una categoria.
   *
   * `add` viene del modificador: sin el, la categoria reemplaza lo que hubiera
   * en esa dimension; con el, se suma o se resta de lo elegido. Las dimensiones
   * entre si siempre se acumularon y siguen igual.
   */
  const pick = (dimension: PressDimension, value: string, add = false): void => {
    // Page four of a selection that no longer has four pages is a blank screen
    // with nothing on it to explain itself.
    setOffset(0);
    setSelection((current) => ({
      ...current,
      [dimension]: toggleChoice(current[dimension], value, add, NO_SELECTION[dimension]),
    }));
  };

  /** Volver una dimension a su valor por omision: los botones «todos los …». */
  const reset = (dimension: PressDimension): void => {
    setOffset(0);
    setSelection((current) => ({ ...current, [dimension]: NO_SELECTION[dimension] }));
  };

  /** Quitar una sola categoria, que es lo que hace la × de cada pastilla. */
  const drop = (dimension: PressDimension, value: string): void => {
    setOffset(0);
    setSelection((current) => ({
      ...current,
      [dimension]: without(current[dimension], value, NO_SELECTION[dimension]),
    }));
  };

  const counting = searchCube ?? cube;
  const byTopic = useMemo(() => countsFor(counting, selection, 'topic'), [counting, selection]);
  const byOutlet = useMemo(() => countsFor(counting, selection, 'outlet'), [counting, selection]);
  const total = useMemo(() => totalFor(counting, selection), [counting, selection]);
  const economicTotal = useMemo(
    () => totalFor(counting, { ...selection, topic: NO_SELECTION.topic }),
    [counting, selection],
  );

  /**
   * Subjects by weight, with the residual last.
   *
   * Sorting «Otros» by its count put the bucket that means "no rule claimed
   * this" second from the top of the pane, above every subject the observatory
   * can actually name. A residual is not a finding and does not compete for
   * that place; it is what is left, and it reads last, where a reader looks for
   * it rather than past it.
   */
  const topics = [...byTopic.entries()]
    .filter(([, count]) => count > 0)
    .sort((left, right) => {
      if (left[0] === 'OTROS') return 1;
      if (right[0] === 'OTROS') return -1;
      return right[1] - left[1];
    });
  const outlets = [...byOutlet.entries()]
    .filter(([, count]) => count > 0)
    .sort((left, right) => right[1] - left[1]);

  const query = pressQuery(selection, search);
  const address = query.toString();

  /**
   * The stories for the selection. The counts already changed on the click; the
   * cards catch up, and a request that is overtaken by a newer one is dropped
   * rather than allowed to land after it.
   */
  const generation = useRef(0);
  const searching = search.trim().length > 0;
  useEffect(() => {
    const mine = ++generation.current;
    setLoading(true);
    const timer = setTimeout(() => {
      fetch(`/api/prensa?${address}${searching ? '&cubo=1' : ''}&desde=${offset}`)
        .then(async (response) => ({
          aviso: response.ok ? null : await leerAvisoDeLimite(response.clone()),
          page: (await response.json()) as {
            articles: PressArticle[];
            cube: PressCube | null;
            error?: string;
          },
        }))
        .then(({ aviso, page }) => {
          if (mine !== generation.current) return;
          // A search whose counts could not be rebuilt would leave every visual
          // reporting the corpus while the cards report the search.
          const broken = Boolean(page.error) || (searching && !page.cube);
          setFailed(broken);
          setLimit(aviso);
          if (!broken) {
            setArticles(page.articles ?? []);
            setSearchCube(searching ? (page.cube ?? null) : null);
          }
          setLoading(false);
        })
        .catch(() => {
          if (mine !== generation.current) return;
          setFailed(true);
          setLimit(null);
          setLoading(false);
        });
    }, 180);
    return () => clearTimeout(timer);
  }, [address, searching, offset]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(pages, Math.floor(offset / PAGE_SIZE) + 1);
  /*
   * La pagina que vino corta es la ultima, diga lo que diga el recuento.
   *
   * Con varios terminos el total es un techo, de modo que el numero de paginas
   * calculado a partir de el puede prometer una pagina mas de las que la base
   * tiene. Lo que llego manda: una pagina incompleta no tiene siguiente.
   */
  const atEnd = !loading && articles.length < PAGE_SIZE;
  const active = activeCount(selection, search);
  const chips = chipsFor(selection, cube.terms);
  const peakTopic = topics.length ? Math.max(...topics.map(([, count]) => count)) : 1;
  /*
   * Con mas de un termino elegido los recuentos son un techo y no un total.
   *
   * El cubo guarda una fila por nota y termino, y una nota que nombra dos de
   * los terminos elegidos se suma dos veces; no lleva identificadores, asi que
   * aqui no hay como descontarla. La base si la descuenta —el recorte de alla
   * es sobre la nota— de modo que la lista de abajo trae menos notas que las
   * que anuncia este numero. Se dice «hasta» en vez de presentar el techo como
   * si fuera el total.
   */
  const bounded = isUpperBound(selection);
  /** Qué dice cada color de las barras: un tono para todos y la tinta para el elegido. */
  const topicKey = [
    { color: BAR_TONE, label: 'Notas del tema' },
    ...(topics.some(([key]) => picked(selection.topic, key))
      ? [{ color: 'var(--ink)', label: 'Tema elegido' }]
      : []),
  ];
  const heading = same(selection.topic, NO_SELECTION.topic)
    ? 'Cobertura económica'
    : selection.topic.size === 0
      ? 'Toda la cobertura'
      : describe(
          selection.topic,
          (value) => (value === ECONOMIC_TOPICS ? 'Económicos' : (TOPIC_LABEL[value] ?? value)),
          'Toda la cobertura',
        );

  return (
    <div className="workspace">
      <aside className="rail">
        <div className="rail-top">
          <Icon name="filtro" size={15} />
          <span className="rail-title">Filtros</span>
          <span className="rail-count">
            {active ? `${active} activo${active === 1 ? '' : 's'}` : 'sin filtro'}
          </span>
        </div>

        <FilterHint />

        {chips.length || search.trim() ? (
          <div className="rail-sec">
            <div className="rail-head">
              <Icon name="capas" size={13} />
              Selección activa
            </div>
            <div className="rail-pills">
              {search.trim() ? (
                <button type="button" className="chip chip-on" onClick={() => setSearch('')}>
                  <Icon name="buscar" size={12} />«{search.trim()}» ×
                </button>
              ) : null}
              {chips.map((chip) => (
                <button
                  key={`${chip.dimension}-${chip.value}`}
                  type="button"
                  className="chip chip-on"
                  onClick={() => drop(chip.dimension, chip.value)}
                  title="Quitar este filtro"
                >
                  <Icon name={chip.icon} size={12} />
                  {chip.label} ×
                </button>
              ))}
              <button
                type="button"
                className="chip"
                onClick={() => {
                  setSelection(NO_SELECTION);
                  setSearch('');
                }}
              >
                Limpiar todo
              </button>
            </div>
          </div>
        ) : null}

        <div className="rail-sec">
          <div className="rail-head">
            <Icon name="cajas" size={13} />
            Tema
            <PickedCount choice={selection.topic} base={NO_SELECTION.topic} />
          </div>
          <div className="rail-list rail-list-cut">
            <button
              type="button"
              className={
                same(selection.topic, NO_SELECTION.topic) ? 'rail-item rail-item-on' : 'rail-item'
              }
              aria-pressed={same(selection.topic, NO_SELECTION.topic)}
              onClick={() => reset('topic')}
            >
              <Icon name="tendencia" size={16} />
              <span className="rail-name">Solo económicos</span>
              <span className="rail-n">{economicTotal.toLocaleString('es-BO')}</span>
            </button>
            {topics.map(([key, count]) => {
              const on = picked(selection.topic, key);
              return (
                <button
                  key={key}
                  type="button"
                  className={on ? 'rail-item rail-item-on' : 'rail-item'}
                  aria-pressed={on}
                  title={multiTitle(TOPIC_LABEL[key] ?? key, on)}
                  onClick={(event) => pick('topic', key, additive(event))}
                >
                  <Icon name={TOPIC_ICON[key] ?? 'cajas'} size={16} />
                  <span className="rail-name">{TOPIC_LABEL[key] ?? key}</span>
                  <span className="rail-n">{count.toLocaleString('es-BO')}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="rail-sec">
          <div className="rail-head">
            <Icon name="ventana" size={13} />
            Medio ({outlets.length})
            <PickedCount choice={selection.outlet} />
          </div>
          <div className="rail-list rail-list-cut">
            <button
              type="button"
              className={selection.outlet.size === 0 ? 'rail-item rail-item-on' : 'rail-item'}
              aria-pressed={selection.outlet.size === 0}
              onClick={() => reset('outlet')}
            >
              <Icon name="ventana" size={16} />
              <span className="rail-name">Todos los medios</span>
              <span className="rail-n">{total.toLocaleString('es-BO')}</span>
            </button>
            {outlets.map(([name, count]) => {
              const on = picked(selection.outlet, name);
              return (
                <button
                  key={name}
                  type="button"
                  className={on ? 'rail-item rail-item-on' : 'rail-item'}
                  aria-pressed={on}
                  title={multiTitle(name, on)}
                  onClick={(event) => pick('outlet', name, additive(event))}
                >
                  <Icon name="ventana" size={16} />
                  <span className="rail-name">{name}</span>
                  <span className="rail-n">{count.toLocaleString('es-BO')}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="rail-sec">
          <div className="rail-head">
            <Icon name="buscar" size={13} />
            Buscar en el titular
          </div>
          <div className="rail-field">
            <input
              type="search"
              value={search}
              aria-label="Buscar en el titular de las notas"
              placeholder="diésel, dólar, reservas…"
              onChange={(event) => {
                setOffset(0);
                setSearch(event.target.value);
              }}
            />
          </div>
        </div>

        <div className="rail-foot">
          Selección: <b>{total.toLocaleString('es-BO')}</b> nota{total === 1 ? '' : 's'}
          <br />
          de <b>{outlets.length}</b> medio{outlets.length === 1 ? '' : 's'}
          <br />
          Tema <b>derivado</b> del titular
        </div>
      </aside>

      <div className="workspace-main" id="tablero" tabIndex={-1}>
        <PressPulse cube={counting} selection={selection} span={span} onPick={pick} />

        {topics.length > 1 ? (
          <Panel
            id="prensa-temas"
            title="Notas por tema (cantidad de notas)"
            lede={`${topics.reduce((sum, [, count]) => sum + count, 0).toLocaleString('es-BO')} notas en la selección, repartidas por tema. El panel no aplica el filtro de tema, para que todos los temas puedan compararse.`}
            source={PRESS_SOURCE}
            data={() => ({
              unidad: 'notas',
              columnas: ['Tema', 'Notas'],
              filas: topics.map(([key, count]) => [TOPIC_LABEL[key] ?? key, count]),
            })}
          >
            <div className="barlist">
              {topics.map(([key, count]) => {
                const on = picked(selection.topic, key);
                return (
                  <button
                    key={key}
                    type="button"
                    className={on ? 'barlist-row barlist-row-on' : 'barlist-row'}
                    aria-pressed={on}
                    title={multiTitle(TOPIC_LABEL[key] ?? key, on)}
                    onClick={(event) => pick('topic', key, additive(event))}
                  >
                    <Icon name={TOPIC_ICON[key] ?? 'cajas'} size={14} />
                    <span className="barlist-name">{TOPIC_LABEL[key] ?? key}</span>
                    <span className="barlist-track">
                      <span
                        className="barlist-fill"
                        style={{
                          width: `${(count / peakTopic) * 100}%`,
                          background: on ? 'var(--ink)' : BAR_TONE,
                        }}
                      />
                    </span>
                    <span className="barlist-n">{count.toLocaleString('es-BO')}</span>
                  </button>
                );
              })}
            </div>
            <ChartLegend items={topicKey} />
          </Panel>
        ) : null}

        {failed && limit ? (
          <LimiteAviso aviso={limit} />
        ) : failed ? (
          <div className="callout callout-warn">
            <Icon name="campana" size={14} /> No se pudo consultar esta selección, así que la página
            no muestra cifras que no pudo verificar. Las de arriba son de la selección anterior.
          </div>
        ) : null}

        <Panel
          id="prensa-notas"
          title="Notas de la selección (cantidad de notas)"
          lede={`${heading}: ${bounded ? 'hasta ' : ''}${total.toLocaleString('es-BO')} de ${span.total.toLocaleString('es-BO')} nota${span.total === 1 ? '' : 's'}, de la más reciente a la más antigua.`}
          meta={
            loading ? (
              <span className="strap-loading" role="status">
                <span className="loading-spin" aria-hidden="true" />
                Buscando…
              </span>
            ) : null
          }
          source={PRESS_SOURCE}
          data={() => ({
            unidad: 'notas',
            columnas: ['Fecha', 'Medio', 'Tema', 'Sección', 'Titular', 'Resumen', 'Enlace'],
            filas: articles.map((article) => [
              article.eventDate,
              article.outlet,
              TOPIC_LABEL[article.topic] ?? article.topic,
              article.section,
              article.headline,
              article.summary ?? null,
              article.url,
            ]),
            nota: 'Solo las notas de la página que se ve; la selección completa está en los botones CSV y JSON del panel.',
          })}
        >
          <div className="download">
            <span className="download-label">Selección completa</span>
            <a className="download-btn" href={`/api/export?dataset=prensa&${address}&format=csv`}>
              CSV
            </a>
            <a className="download-btn" href={`/api/export?dataset=prensa&${address}&format=json`}>
              JSON
            </a>
          </div>

          {total > PAGE_SIZE ? (
            <p className="panel-sub register-note">
              <Icon name="reloj" size={13} /> Página <b>{page}</b> de{' '}
              <b>{pages.toLocaleString('es-BO')}</b>,{' '}
              <b>
                {bounded ? 'hasta ' : ''}
                {total.toLocaleString('es-BO')}
              </b>{' '}
              notas en esta selección. Los botones CSV y JSON descargan la selección completa.
              {bounded ? (
                <>
                  {' '}
                  Con varios términos elegidos esa cifra es un techo: una nota que nombra a dos se
                  cuenta dos veces aquí y una sola vez en el listado y en el archivo.
                </>
              ) : null}
            </p>
          ) : null}

          {articles.length ? (
            <div className={loading ? 'filing-grid filing-grid-loading' : 'filing-grid'}>
              {articles.map((article, index) => {
                const isOpen = open.has(article.factClaimId);
                return (
                  <article
                    className={
                      isOpen ? 'filing-card filing-card-open' : 'filing-card filing-card-tight'
                    }
                    key={article.factClaimId}
                    style={{ animationDelay: `${Math.min(index, 12) * 40}ms` }}
                  >
                    <div className="filing-top">
                      <Icon name={TOPIC_ICON[article.topic] ?? 'cajas'} size={13} />
                      <span>{article.outlet}</span>
                      <span className="filing-date">{article.eventDate}</span>
                    </div>
                    <h4>{article.headline}</h4>
                    <p className="filing-filer">
                      {TOPIC_LABEL[article.topic] ?? article.topic} · {article.section}
                    </p>
                    {article.summary ? <p className="filing-summary">{article.summary}</p> : null}
                    <p className="filing-foot">
                      <button
                        type="button"
                        className="filing-toggle"
                        onClick={() => toggle(article.factClaimId)}
                        aria-expanded={isOpen}
                      >
                        <Icon name={isOpen ? 'plegar' : 'desplegar'} size={13} />
                        {isOpen ? 'Plegar' : 'Ver completo'}
                      </button>
                      <span className="filing-domain">{article.domain}</span>
                      <a href={article.url} target="_blank" rel="noreferrer noopener">
                        Leer en el medio
                      </a>
                    </p>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="callout">
              {loading ? (
                'Buscando las notas de esta selección…'
              ) : search.trim() ? (
                <>
                  Ninguna nota contiene «{search.trim()}» con los demás filtros puestos.{' '}
                  <button type="button" className="callout-link" onClick={() => setSearch('')}>
                    Quitar la búsqueda
                  </button>
                </>
              ) : (
                'Ninguna nota coincide con esta selección.'
              )}
            </div>
          )}
          {pages > 1 ? (
            <nav className="pager" aria-label="Páginas del registro">
              <button
                type="button"
                className="pager-step"
                onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                disabled={page <= 1 || loading}
              >
                <Icon name="plegar" size={14} /> Más recientes
              </button>
              <span className="pager-where">
                Página <b>{page}</b> de <b>{pages.toLocaleString('es-BO')}</b>
              </span>
              <button
                type="button"
                className="pager-step"
                onClick={() => setOffset(offset + PAGE_SIZE)}
                disabled={page >= pages || loading || atEnd}
              >
                Más antiguas <Icon name="desplegar" size={14} />
              </button>
            </nav>
          ) : null}
        </Panel>
      </div>
    </div>
  );
}
