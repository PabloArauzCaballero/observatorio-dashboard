/**
 * La guía de la API compuesta para papel: un PDF A4 con el membrete de
 * DatosBolivia.com.
 *
 * No hay librería de PDF en el repositorio ni motivo para sumar una:
 * `pdf-sheet.ts` escribe el formato mínimo (las catorce fuentes que todo lector
 * trae, un flujo comprimido por página) y `export/membrete.ts` pone encima el
 * papel de la casa —orla, fondo, marca de agua, pie y folio «Página 2 de 9»—,
 * el mismo de las pruebas econométricas del tipo de cambio. Aquí solo se
 * recorre el modelo de `guia.ts`, el mismo del que sale el Markdown, así que
 * el PDF no puede decir otra cosa.
 *
 * El membrete lleva la versión de la API y no una fecha de emisión: la guía no
 * tiene otra fecha que la de su versión, y inventar «hoy» sería firmar un
 * documento con un día que no es el suyo.
 */
import type { Bloque, Guia } from '@/lib/api-v1/guia';
import { anchos, paraPapel, partirCodigo } from '@/lib/api-v1/guia-pdf-texto';
import { HOJA, PAPEL, fondoPdf, membretePdf, orlaPdf, prepararPapelPdf } from '@/lib/export/membrete';
import { INK, Sheet } from '@/lib/pdf-sheet';
import type { TableColumn, TextStyle } from '@/lib/pdf-sheet';

const ESTILO = {
  kicker: { font: 'sans-bold', size: 7, color: PAPEL.oroProfundo, tracking: 1.1 },
  title: { font: 'serif-bold', size: 22, color: INK.ink, leading: 26 },
  subtitle: { font: 'sans', size: 8, color: INK.faint, leading: 11.5 },
  lede: { font: 'serif', size: 11, color: INK.soft, leading: 15.5 },
  h2: { font: 'serif-bold', size: 13, color: INK.ink, leading: 16 },
  h3: { font: 'sans-bold', size: 9, color: INK.ink, leading: 12 },
  body: { font: 'sans', size: 8.5, color: INK.soft, leading: 12.3 },
  note: { font: 'sans', size: 7.5, color: INK.faint, leading: 10.5 },
  label: { font: 'sans-bold', size: 7, color: INK.faint, tracking: 0.9, leading: 11 },
  code: { font: 'mono', size: 6.8, color: INK.ink, leading: 9.4 },
} satisfies Record<string, TextStyle>;

/** La guía entera en bytes de PDF. */
export function guiaPdf(guia: Guia): Uint8Array<ArrayBuffer> {
  const mm = 72 / 25.4;
  const hoja = new Sheet({
    title: paraPapel(`${guia.titulo} (versión ${guia.version})`),
    author: 'DatosBolivia.com',
    subject: paraPapel(guia.subtitulo),
    margin: {
      top: (HOJA.orla + HOJA.franja + HOJA.arriba) * mm,
      right: (HOJA.orla + HOJA.franja + HOJA.lado) * mm,
      bottom: (HOJA.orla + HOJA.franja + HOJA.abajo) * mm,
      left: (HOJA.orla + HOJA.franja + HOJA.lado) * mm,
    },
  });

  const membrete = {
    documento: 'Guía de la API',
    fecha: guia.version,
    etiquetaDeFecha: 'Versión',
    referencia: guia.origen.replace(/^https?:\/\//u, '') + '/servicios/api',
  };
  prepararPapelPdf(hoja);
  hoja.underlay((pagina) => fondoPdf(pagina));
  hoja.decorate((pagina, indice, total) =>
    orlaPdf(pagina, { ...membrete, fecha: `versión ${guia.version}` }, indice, total, 'API de datos · guía'),
  );

  membretePdf(hoja, membrete);

  hoja.paragraph('API DE DATOS · GUÍA PARA DESARROLLADORES', ESTILO.kicker, { after: 2 });
  hoja.paragraph(paraPapel(guia.titulo), ESTILO.title, { after: 2 });
  hoja.paragraph(paraPapel(guia.datos.join('  ·  ')), ESTILO.subtitle, { after: 9 });
  const arriba = hoja.y;
  hoja.paragraph(paraPapel(guia.subtitulo), ESTILO.lede, { x: hoja.left + 10 });
  hoja.line(hoja.left + 1, arriba, hoja.left + 1, hoja.y - 2, PAPEL.oro, 1.5);

  const codigo = (bloque: Extract<Bloque, { t: 'codigo' }>): void => {
    const ancho = hoja.contentWidth - 12;
    const caracteres = Math.floor(ancho / ((600 / 1000) * ESTILO.code.size));
    const lineas = paraPapel(bloque.texto)
      .split('\n')
      .flatMap((linea) => partirCodigo(linea, caracteres));
    hoja.ensure(30);
    hoja.space(4);
    hoja.paragraph(paraPapel(bloque.etiqueta).toUpperCase(), ESTILO.label, { after: 1, keep: 3 });
    const alto = ESTILO.code.leading;
    hoja.space(2);
    for (const linea of lineas) {
      hoja.ensure(alto + 2);
      hoja.rect(hoja.left, hoja.y - alto, hoja.contentWidth, alto, INK.tint);
      hoja.text(linea, hoja.left + 6, hoja.y - alto + (alto - ESTILO.code.size) / 2 + 1.2, ESTILO.code);
      hoja.space(alto);
    }
    hoja.space(6);
  };

  for (const bloque of guia.bloques) {
    switch (bloque.t) {
      case 'h2':
        hoja.ensure(60);
        hoja.space(10);
        hoja.paragraph(paraPapel(bloque.texto), ESTILO.h2, { keep: 2 });
        hoja.rule(INK.rule, 0.6, 2, 5);
        break;
      case 'h3':
        hoja.ensure(70);
        hoja.space(8);
        hoja.paragraph(paraPapel(bloque.texto), ESTILO.h3, { after: 3, keep: 2 });
        break;
      case 'p':
        hoja.paragraph(paraPapel(bloque.texto), ESTILO.body, { after: 4 });
        break;
      case 'lista':
        for (const item of bloque.items) {
          hoja.paragraph(`•  ${paraPapel(item)}`, ESTILO.body, { x: hoja.left + 4, after: 2 });
        }
        hoja.space(2);
        break;
      case 'tabla': {
        const fracciones = anchos(bloque.columnas, bloque.filas);
        const columnas: TableColumn[] = bloque.columnas.map((cabecera, indice) => ({
          head: paraPapel(cabecera),
          width: fracciones[indice] ?? 0,
        }));
        hoja.space(2);
        hoja.table({
          columns: columnas,
          size: 7.2,
          rows: bloque.filas.map((fila) => fila.map(paraPapel)),
        });
        break;
      }
      case 'codigo':
        codigo(bloque);
        break;
    }
  }

  return hoja.bytes();
}
