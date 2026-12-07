'use client';

import { useEffect, useState } from 'react';
import { DatedLines, seriesTone } from './charts';
import type { DatedLineSeries } from './charts';
import { LimiteAviso } from './limite-aviso';
import { Panel } from '@/components/ui/panel';
import type { BcbSeriesData } from '@/lib/bcb-board';
import { avisoDeError, pedirJson, type AvisoDeLimite } from '@/lib/limite-mensajes';

/**
 * El mercado boliviano de USDT, según el propio Banco Central, como tercer gráfico de la
 * fila de «Tipo de cambio».
 *
 * Son las dos cifras que el BCB publica en los gráficos de su libro del bicentenario y de
 * su Memoria: cuánto se comerció y cuántas operaciones hubo, por mes, desde enero de 2024
 * —el mes anterior a que la R.D. 082/2024 levantara la prohibición— hasta mayo de 2025,
 * que es lo último que publicó. Vienen de la plataforma Binance y son compras de USDT; no
 * son las de los bancos, que no publican nada, pero dicen qué tan grande es el mercado que
 * los bancos empezaron a atender.
 *
 * Un solo panel con un selector y no dos gráficos: la fila tiene tres lugares y las dos
 * medidas son la misma historia contada con otra unidad, que no comparten eje.
 */

const MEASURES = [
  {
    code: 'BCB_ACTIVOS_VIRTUALES_MONTOS_USDT',
    chip: 'Montos',
    title: 'Mercado de USDT en Bolivia: montos (millones de USD)',
    label: 'Montos comerciados',
    unit: 'millones de USD',
    decimals: 1,
  },
  {
    code: 'BCB_ACTIVOS_VIRTUALES_OPERACIONES_USDT',
    chip: 'Operaciones',
    title: 'Mercado de USDT en Bolivia: operaciones (miles)',
    label: 'Operaciones',
    unit: 'miles de operaciones',
    decimals: 0,
  },
] as const;

export function BcbUsdtMarket() {
  const [series, setSeries] = useState<BcbSeriesData[] | null>(null);
  const [limite, setLimite] = useState<AvisoDeLimite | null>(null);
  const [which, setWhich] = useState<(typeof MEASURES)[number]['code']>(MEASURES[0].code);

  useEffect(() => {
    let alive = true;
    // `/api/bcb/serie` tiene puerta por dirección: un 429 se avisa, no se disfraza de «sin serie».
    pedirJson<{ series: BcbSeriesData[] }>(
      `/api/bcb/serie?codigos=${MEASURES.map((one) => one.code).join(',')}`,
    )
      .then((body) => alive && setSeries(body.series))
      .catch((error) => {
        if (!alive) return;
        setLimite(avisoDeError(error));
        setSeries([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  const measure = MEASURES.find((one) => one.code === which) ?? MEASURES[0];
  const one = series?.find((entry) => entry.code === measure.code);
  // Sin la serie (el núcleo todavía no la sembró, o no se pudo leer) el panel no ocupa
  // un lugar de la fila con un aviso: la fila se reparte entre los que sí tienen datos.
  if (series !== null && !series.length && !limite) return null;

  const lines: DatedLineSeries[] = [
    { key: 'value', label: measure.label, tone: seriesTone(3), emphasis: true },
  ];
  return (
    <Panel
      id="mercado-usdt-bcb"
      title={measure.title}
      lede="Compras mensuales de USDT realizadas desde Bolivia, según el Banco Central de Bolivia con información de Binance."
      source="Banco Central de Bolivia (libro del bicentenario y Memoria), con información de Binance"
    >
      <div className="fx-filters">
        <div className="chips" role="group" aria-label="Medida">
          {MEASURES.map((option) => (
            <button
              key={option.code}
              type="button"
              className={option.code === which ? 'chip chip-on' : 'chip'}
              aria-pressed={option.code === which}
              onClick={() => setWhich(option.code)}
            >
              {option.chip}
            </button>
          ))}
        </div>
      </div>
      {limite ? (
        <LimiteAviso aviso={limite} />
      ) : one ? (
        <DatedLines
          data={one.points.map(([date, value]) => ({ date, value }))}
          series={lines}
          unit={measure.unit}
          decimals={measure.decimals}
          monthly
          domain={[0, Math.max(...one.points.map(([, value]) => value)) * 1.08]}
        />
      ) : (
        <div className="callout">Cargando las cifras del Banco Central…</div>
      )}
      <details className="panel-note">
        <summary>Cómo leer este gráfico</summary>
        <p>
          Mide el mercado que los bancos empezaron a atender. El BCB publicó la serie de enero de
          2024 a mayo de 2025.
        </p>
      </details>
    </Panel>
  );
}
