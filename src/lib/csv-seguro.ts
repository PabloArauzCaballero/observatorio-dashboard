/**
 * La neutralización de fórmulas de los CSV del sitio, escrita UNA vez.
 *
 * Una planilla ejecuta como fórmula la celda de texto que empieza con `=`, `+`,
 * `-` o `@` (también con tabulación o retorno de carro delante, o con espacios
 * antes del signo). Los nombres de empresa, los titulares y los lugares son
 * texto de terceros, así que todo CSV que salga de aquí —la API pública, las
 * descargas del tablero, el asistente, `/api/export` y los CSV que arma el
 * navegador— pasa por `textoSeguro`: la celda sale con un apóstrofo delante y la
 * planilla la muestra como texto.
 *
 * Lo que NO se toca: un `number` (un negativo legítimo es `-16.5`, no una
 * fórmula) y un texto que, entero, es un número («-16.5», «-1e5», «-16,5»). Una
 * columna numérica sale igual que antes, de modo que Excel la sigue leyendo como
 * número. «-1+cmd|calc» NO es un número entero y se neutraliza.
 *
 * Puro —ni servidor ni navegador—: lo importan el servidor, el cliente y las
 * pruebas con `node --test`.
 */

export type ValorCsv = string | number | boolean | null | undefined;

/**
 * Un número escrito como texto, con punto o coma decimal («-16.5», «-16,5»,
 * «-1e5»). Sin «+» ni punto inicial («+5», «-.5»): un teléfono «+591…» no debe
 * salir como número.
 */
const NUMERO_PLANO = /^-?\d+[.,]?\d*(?:[eE][+-]?\d+)?$/u;

/** Empieza con tabulación o retorno de carro, o con `= + - @` tras blancos (incluido el espacio duro). */
const EMPIEZA_COMO_FORMULA = /^[\t\r]|^\s*[=+\-@]/u;

/** ¿Es este texto un número entero y nada más? */
export function esNumeroPlano(texto: string): boolean {
  return NUMERO_PLANO.test(texto);
}

/** El texto de una celda con la fórmula neutralizada; sin comillas ni separadores. */
export function textoSeguro(valor: ValorCsv): string {
  if (valor === null || valor === undefined) return '';
  if (typeof valor !== 'string') return String(valor);
  return EMPIEZA_COMO_FORMULA.test(valor) && !NUMERO_PLANO.test(valor) ? `'${valor}` : valor;
}

/** Los caracteres que piden comillas en un CSV de coma o de punto y coma (los dos, por las dudas). */
export const PIDEN_COMILLAS = /[",;\r\n]/u;

/**
 * Una celda de CSV: neutralizada y entre comillas solo cuando lo pide.
 * `piden` dice qué caracteres obligan a las comillas: por omisión los de las dos
 * variantes («,» y «;»); un archivo con coma decimal y «;» como separador
 * pasa uno que no incluya la coma, para no entrecomillar sus números.
 */
export function celdaCsv(valor: ValorCsv, piden: RegExp = PIDEN_COMILLAS): string {
  const seguro = textoSeguro(valor);
  return piden.test(seguro) ? `"${seguro.replace(/"/gu, '""')}"` : seguro;
}
