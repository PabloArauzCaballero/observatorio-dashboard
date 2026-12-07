/**
 * Las filas de `/api/export` como CSV.
 *
 * Aparte de la ruta para probarlo con `node --test`. El texto de terceros
 * (nombres de lugares, titulares, emisores) pasa por la neutralización de
 * fórmulas del sitio (`lib/csv-seguro.ts`); un `number` sale tal cual (un
 * negativo legítimo no lleva apóstrofo y la columna sigue siendo numérica para
 * la planilla). La marca de orden de bytes UTF-8 va delante para que Excel lea
 * las tildes sin preguntar.
 */

import { celdaCsv } from '@/lib/csv-seguro';

export type FilaExportable = Record<string, string | number | boolean | null | undefined>;

export function filasACsv(rows: FilaExportable[]): string {
  const first = rows[0];
  if (!first) return '';
  const headers = Object.keys(first);
  const lines = [headers.map((header) => celdaCsv(header)).join(',')];
  for (const row of rows)
    lines.push(headers.map((header) => celdaCsv(row[header] ?? null)).join(','));
  return `\ufeff${lines.join('\n')}\n`;
}
