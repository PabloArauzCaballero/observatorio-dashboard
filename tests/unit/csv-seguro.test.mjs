/*
 * Una sola regla de CSV para todas las vías del sitio: la API pública, las
 * descargas del tablero, las tablas del asistente, /api/export y los CSV que
 * arma el navegador. Cada vía se EJECUTA con celdas hostiles y con números
 * legítimos; no se lee el código fuente.
 *
 * Correr con: node --test tests/unit/csv-seguro.test.mjs
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import './_api-v1-harness.mjs';

const { celdaCsv, esNumeroPlano, textoSeguro } = await import('../../src/lib/csv-seguro.ts');
const { csvField, toCsv } = await import('../../src/lib/api-v1/contrato.ts');
const { aCsv: aCsvDatos, campoCsv } = await import('../../src/lib/export/datos.ts');
const { aCsv: aCsvAsistente, tabla } = await import('../../src/lib/asistente/tabla.ts');
const { filasACsv } = await import('../../src/lib/export/filas-csv.ts');
const { csvText } = await import('../../src/lib/csv.ts');

const BOM = '﻿';

/** Un lector de CSV con comillas, para ver lo que una planilla vería en cada celda. */
function parse(text, separator) {
  const body = text.startsWith(BOM) ? text.slice(1) : text;
  const records = [];
  let record = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < body.length; i += 1) {
    const c = body[i];
    if (quoted) {
      if (c === '"' && body[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === separator) {
      record.push(field);
      field = '';
    } else if (c === '\n') {
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else if (c === '\r' && body[i + 1] === '\n') {
      // el \r\n de fin de línea
    } else field += c;
  }
  if (field !== '' || record.length) {
    record.push(field);
    records.push(record);
  }
  return records;
}

/** La celda de datos (segunda fila, primera columna) que cada vía escribe para un valor. */
const VIAS = {
  'API (csvField)': (v) => parse(`${BOM}h\r\n${csvField(v)}\r\n`, ',')[1][0],
  'API (toCsv)': (v) => parse(toCsv([{ h: v }]), ',')[1][0],
  'tablero (campoCsv)': (v) => parse(`${BOM}h\r\n${campoCsv(v)}\r\n`, ',')[1][0],
  'tablero (aCsv)': (v) =>
    parse(aCsvDatos({ id: 'x', titulo: 't', columnas: ['h'], filas: [[v]], fuente: 'f' }, '2026-12-06'), ',')[1][0],
  asistente: (v) => parse(aCsvAsistente(tabla('x', 't', ['h'], [[v]], 'f'), '2026-12-06'), ',')[1][0],
  '/api/export': (v) => parse(filasACsv([{ h: v }]), ',')[1][0],
  'navegador (downloadCsv)': (v) => parse(csvText(['h'], [[v]]), ';')[1][0],
};

const HOSTILES = [
  '-1+cmd|calc',
  '=1+1',
  '@x',
  '+cmd|calc',
  '-cmd',
  '\t=1',
  '\r=1',
  ' =1+1',
  '   @SUM(A1)',
  '\u00a0=1+1',
  '=HYPERLINK("http://x","y")',
  '- viñeta',
  '+591 7000000',
];

test('toda vía neutraliza lo que una planilla ejecutaría, con un apóstrofo delante', () => {
  for (const [via, cell] of Object.entries(VIAS)) {
    for (const hostile of HOSTILES) {
      assert.equal(cell(hostile), `'${hostile}`, `${via}: «${JSON.stringify(hostile)}»`);
    }
  }
});

test('toda vía deja el número legítimo y el texto común como están', () => {
  const legit = ['-16.5', '-1e5', '0', '-0.001', '12', 'Av. 6 de Agosto', 'a=b', 'Ñuflo de Chávez', '2026-12-06'];
  for (const [via, cell] of Object.entries(VIAS)) {
    for (const text of legit) assert.equal(cell(text), text, `${via}: «${text}»`);
  }
  // Un número (no un texto) sale con su propia forma; en el navegador, con coma decimal.
  for (const [via, cell] of Object.entries(VIAS)) {
    if (via.startsWith('navegador')) {
      assert.equal(cell(-16.5), '-16,5', via);
      assert.equal(cell(0), '0', via);
      continue;
    }
    if (via === 'asistente' || via === 'tablero (aCsv)' || via === 'tablero (campoCsv)' || via === 'API (csvField)') {
      assert.equal(cell(-16.5), '-16.5', via);
      assert.equal(cell(-1e5), '-100000', via);
    }
  }
  assert.equal(parse(filasACsv([{ h: -16.5 }]), ',')[1][0], '-16.5');
  assert.equal(parse(toCsv([{ h: -16.5 }]), ',')[1][0], '-16.5');
});

test('un texto que es un número con coma decimal tampoco se toca en el CSV del navegador', () => {
  assert.equal(VIAS['navegador (downloadCsv)']('-16,5'), '-16,5');
  assert.equal(esNumeroPlano('-16,5'), true);
  assert.equal(esNumeroPlano('-1+cmd|calc'), false);
  assert.equal(esNumeroPlano('+5'), false);
  assert.equal(esNumeroPlano('-.5'), false);
});

test('los encabezados también se neutralizan en cada vía que los escribe', () => {
  assert.equal(parse(toCsv([{ '=cmd': 1 }]), ',')[0][0], "'=cmd");
  assert.equal(parse(filasACsv([{ '=cmd': 1 }]), ',')[0][0], "'=cmd");
  assert.equal(parse(csvText(['=cmd'], [[1]]), ';')[0][0], "'=cmd");
  assert.equal(parse(aCsvDatos({ id: 'x', titulo: 't', columnas: ['@x'], filas: [[1]], fuente: 'f' }, 'd'), ',')[0][0], "'@x");
  assert.equal(parse(aCsvAsistente(tabla('x', 't', ['-1+cmd|calc'], [[1]], 'f'), 'd'), ',')[0][0], "'-1+cmd|calc");
});

test('los CSV llevan la marca de orden de bytes (Excel lee las tildes como UTF-8)', () => {
  assert.ok(toCsv([{ h: 'Ñuflo' }]).startsWith(BOM));
  assert.ok(filasACsv([{ h: 'Ñuflo' }]).startsWith(BOM));
  assert.ok(csvText(['h'], [['Ñuflo']]).startsWith(BOM));
  assert.ok(aCsvDatos({ id: 'x', titulo: 't', columnas: ['h'], filas: [['Ñuflo']], fuente: 'f' }, 'd').startsWith(BOM));
  assert.ok(aCsvAsistente(tabla('x', 't', ['h'], [['Ñuflo']], 'f'), 'd').startsWith(BOM));
  // Sin filas no hay archivo que decorar (como antes en /api/export).
  assert.equal(filasACsv([]), '');
});

test('/api/export: las columnas numéricas salen byte a byte como antes, y el texto de terceros neutralizado', () => {
  const csv = filasACsv([
    { fecha: '2026-12-06', indicador: 'IPC', valor: -16.5, variacion_pct: '-3.20', n: 0, ok: true, nota: null },
    { fecha: '2026-12-07', indicador: '=1+1', valor: 1e21, variacion_pct: '-1e5', n: 12, ok: false, nota: 'a, b' },
  ]);
  assert.equal(
    csv,
    `${BOM}fecha,indicador,valor,variacion_pct,n,ok,nota\n` +
      '2026-12-06,IPC,-16.5,-3.20,0,true,\n' +
      '2026-12-07,\'=1+1,1e+21,-1e5,12,false,"a, b"\n',
  );
});

test('/api/export: nombres de lugares y titulares con fórmulas, comillas, saltos y tabulación', () => {
  const csv = filasACsv([{ nombre: '=cmd|calc', titular: 'Dijo "sí"\nluego\t=1', ciudad: '-1+cmd|calc' }]);
  const [, row] = parse(csv, ',');
  assert.deepEqual(row, ["'=cmd|calc", 'Dijo "sí"\nluego\t=1', "'-1+cmd|calc"]);
});

test('textoSeguro y celdaCsv: null, undefined, booleanos y el criterio de comillas', () => {
  assert.equal(textoSeguro(null), '');
  assert.equal(textoSeguro(undefined), '');
  assert.equal(textoSeguro(true), 'true');
  assert.equal(textoSeguro(-5), '-5');
  assert.equal(celdaCsv('a;b'), '"a;b"');
  assert.equal(celdaCsv('a,b', /[";\r\n]/u), 'a,b');
  assert.equal(celdaCsv('=x"y'), '"\'=x""y"');
});
