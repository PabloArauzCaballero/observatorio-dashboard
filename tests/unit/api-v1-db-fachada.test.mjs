/*
 * La fachada REAL del pool (`src/lib/db.ts`) ejecutada: dentro de un ámbito de
 * `/api/v1` la consulta lleva su tope de tiempo y pasa por `scopedQuery`; fuera
 * de uno es el pool de siempre. Sustituye a una prueba que leía el fuente con
 * expresiones regulares (V2-25).
 *
 * El `Pool` de `pg` es el de verdad, con `connect` y `query` cambiados por un
 * doble: no hay red ni base. Va en su archivo porque `pool()` guarda el pool en
 * `globalThis` y otras pruebas lo reemplazan por uno de mentira.
 *
 * Correr con: node --test tests/unit/api-v1-db-fachada.test.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import './_api-v1-harness.mjs';

process.env.DASHBOARD_DATABASE_URL = 'postgres://lector:clave@localhost:5432/economic_observatory';

const require = createRequire(import.meta.url);
const pg = require('pg');
const log = [];
pg.Pool.prototype.connect = async function connect() {
  return {
    processID: 777,
    async query(sql) {
      log.push(`conexion: ${String(sql)}`);
      return { rows: [{ n: 1 }] };
    },
    release() {
      log.push('conexion: release');
    },
  };
};
pg.Pool.prototype.query = async function query(sql) {
  log.push(`pool: ${String(sql)}`);
  return { rows: [{ n: 1 }] };
};

const { pool } = await import('../../src/lib/db.ts');
const { runInScope } = await import('../../src/lib/db-scope.ts');

test('dentro de un ámbito la consulta pasa por scopedQuery: transacción con statement_timeout propio y conexión devuelta', async () => {
  log.length = 0;
  const result = await runInScope({ timeoutMs: 8_765, acquireMs: 1_000 }, () => pool().query('SELECT 1'));
  assert.deepEqual(result, { rows: [{ n: 1 }] });
  assert.deepEqual(log, [
    'conexion: BEGIN; SET LOCAL statement_timeout = 8765',
    'conexion: SELECT 1',
    'conexion: COMMIT',
    'conexion: release',
  ]);
});

test('fuera de un ámbito la consulta va directa al pool de siempre, sin transacción ni tope propio', async () => {
  log.length = 0;
  await pool().query('SELECT 2');
  assert.deepEqual(log, ['pool: SELECT 2']);
});

test('cerrado el ámbito, lo que quede corriendo vuelve al pool de siempre', async () => {
  log.length = 0;
  let later;
  await runInScope({ timeoutMs: 8_765, acquireMs: 1_000 }, async () => {
    later = new Promise((resolve) => setTimeout(resolve, 10)).then(() => pool().query('SELECT 3'));
  });
  await later;
  assert.deepEqual(log, ['pool: SELECT 3']);
});
