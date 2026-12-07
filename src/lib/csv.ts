import { celdaCsv } from '@/lib/csv-seguro';

/**
 * El texto del CSV: punto y coma y coma decimal, con la marca de orden de bytes
 * para que Excel lea las tildes. El texto de terceros (nombres de serie,
 * fuentes) pasa por la neutralización de fórmulas del sitio
 * (`lib/csv-seguro.ts`); un `number` solo cambia el punto por la coma decimal,
 * de modo que una columna numérica sigue siendo numérica en la planilla.
 */
export function csvText(
  header: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | null>>,
): string {
  /* Sin la coma entre lo que pide comillas: es el decimal, no el separador. */
  const piden = /[;"\r\n]/u;
  const cell = (value: string | number | null): string =>
    typeof value === 'number' ? String(value).replace('.', ',') : celdaCsv(value, piden);
  const body = [header, ...rows].map((row) => row.map(cell).join(';')).join('\r\n');
  return `\ufeff${body}`;
}

/**
 * Lo que el lector está mirando, como CSV, sin pasar por el servidor.
 *
 * Las páginas de «Empresas» se recortan con filtros que se cruzan, y lo que un
 * analista quiere bajar es **ese recorte**, no el corpus entero: el CSV se arma
 * en el navegador con las mismas filas que la tabla dibuja. Punto y coma y coma
 * decimal, que es como lo abre una planilla configurada en castellano.
 */
export function downloadCsv(
  filename: string,
  header: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | null>>,
): void {
  const blob = new Blob([csvText(header, rows)], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
