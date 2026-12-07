'use client';

import { OnOpenNotice, useOnOpen } from './on-open';
import type { AutomotiveStudy, AutomotiveOffer } from '@/lib/automotive-analysis';
import type { ReactNode, ComponentProps } from 'react';
import { ShareBars, ChartLegend } from './charts';

export const num = (value: number, decimals = 0) => value.toLocaleString('es-BO', { maximumFractionDigits: decimals });
export const price = (offer: AutomotiveOffer) => `${offer.currency} ${num(offer.price)}`;
/*
 * Las descargas del menú. `/api/transporte/estudio` sin `formato` (el JSON del estudio y
 * sus fuentes) es la fuente interna de la página (`StudyLoader`) y una VISTA PÚBLICA, no
 * una descarga: la ruta lo sirve entero y sin puerta mientras no pase de 500 filas
 * (`FILAS_JSON_SIN_PUERTA`; hoy ~260) y por eso no se ofrece aquí. Solo el CSV pasa por la
 * puerta y el corte del plan (`descargas-plan.ts`).
 */
export const studyDownloads = [
  { etiqueta: 'Informe empresarial imprimible (HTML)', href: '/reports/automotor-2026-10-04.html' },
  { etiqueta: 'Precios y condiciones (CSV)', href: '/api/transporte/estudio?formato=csv&conjunto=offers' },
  { etiqueta: 'Red comercial (CSV)', href: '/api/transporte/estudio?formato=csv&conjunto=dealers' },
];

export function StudyBars({ legend, ...props }: ComponentProps<typeof ShareBars> & { legend?: string }) {
  return <><ShareBars {...props} /><ChartLegend items={[{ color: props.tone ?? 'var(--official)', label: legend ?? `Valores mostrados (${props.unit ?? '%'})` }]} /></>;
}

export function StudyLoader({ children }: { children: (study: AutomotiveStudy) => ReactNode }) {
  const { payload, failed } = useOnOpen<{ study: AutomotiveStudy; catalogOrigin: string }>('/api/transporte/estudio');
  if (!payload) return <OnOpenNotice what="el estudio automotor" failed={failed} />;
  return <div className="automotive-study">{children(payload.study)}</div>;
}

export function Evidence({ study, ids }: { study: AutomotiveStudy; ids: string[] }) {
  return <span className="automotive-evidence">{ids.map(id => {
    const source = study.sources.find(row => row.id === id);
    return source ? <a key={id} href={source.url} target="_blank" rel="noreferrer">{source.title}</a> : null;
  })}</span>;
}

export function StudyCaveat({ study }: { study: AutomotiveStudy }) {
  return <div className="callout"><strong>Corte del {study.observedAt}.</strong> Las ofertas observadas y los registros oficiales cubren períodos distintos. Los anuncios no acreditan existencias, precio final ni ventas. <a href="/api/transporte/estudio">Ver los datos del estudio (JSON, fuente de esta página)</a>.</div>;
}
