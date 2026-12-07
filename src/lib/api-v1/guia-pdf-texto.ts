/**
 * Las medidas y el texto del PDF de la guía que no necesitan el compositor.
 *
 * Aparte de `guia-pdf.ts` para poder probarlas con `node --test` a secas:
 * `pdf-sheet.ts` usa una propiedad de parámetro del constructor y Node, sin
 * `--experimental-transform-types`, no carga un archivo que lo importe.
 */

/** Lo que las fuentes estándar del PDF no escriben, dicho de otra forma. */
export function paraPapel(texto: string): string {
  return texto
    .replace(/`/gu, '')
    .replace(/≈/gu, 'aprox. ')
    .replace(/\r/gu, '');
}

/**
 * El reparto del ancho entre columnas según lo que llevan: ni una migaja ni el
 * cuerpo entero, y nunca menos de lo que necesita su palabra más larga, para
 * que «consulta» no se parta en dos renglones.
 */
export function anchos(columnas: readonly string[], filas: ReadonlyArray<readonly string[]>): number[] {
  const CAJA = 463; // puntos de la caja de texto, dentro de la orla
  const CARACTER = 3.9; // puntos por carácter a 7,2 pt
  const largos = columnas.map((columna, indice) =>
    Math.max(columna.length * 1.45, ...filas.map((fila) => Math.min((fila[indice] ?? '').length, 90))),
  );
  const pesos = largos.map((largo) => (Math.max(6, Math.min(largo, 90)) + 2) ** 0.8);
  const total = pesos.reduce((suma, peso) => suma + peso, 0);
  const fracciones = pesos.map((peso) => peso / total);
  const minimos = columnas.map((columna, indice) => {
    const palabra = Math.max(
      columna.length * 1.3,
      ...filas.map((fila) =>
        Math.max(0, ...(fila[indice] ?? '').split(/\s+/u).map((trozo) => Math.min(trozo.length, 16))),
      ),
    );
    return Math.min(0.3, (palabra * CARACTER + 10) / CAJA);
  });
  // Las columnas que quedan por debajo de su mínimo lo toman; el resto cede en proporción.
  const justas = fracciones.map((fraccion, indice) => fraccion < (minimos[indice] ?? 0));
  const tomado = justas.reduce((suma, justa, indice) => suma + (justa ? (minimos[indice] ?? 0) : 0), 0);
  const libre = fracciones.reduce((suma, fraccion, indice) => suma + (justas[indice] ? 0 : fraccion), 0);
  return fracciones.map((fraccion, indice) =>
    justas[indice] ? (minimos[indice] ?? 0) : libre > 0 ? (fraccion / libre) * (1 - tomado) : fraccion,
  );
}

/** Parte una línea de código en trozos de a lo sumo `ancho` caracteres. */
export function partirCodigo(linea: string, ancho: number): string[] {
  if (linea.length <= ancho) return [linea];
  const trozos: string[] = [];
  let resto = linea;
  let sangria = '';
  while (resto.length > ancho - sangria.length) {
    trozos.push(sangria + resto.slice(0, ancho - sangria.length));
    resto = resto.slice(ancho - sangria.length);
    sangria = '    ';
  }
  trozos.push(sangria + resto);
  return trozos;
}
