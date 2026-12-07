/*
 * `readPressPage` con limites distintos: las paginas de entrada al archivo se
 * sostienen (`held`) bajo una clave que lleva el limite, y el limite lo escoge el
 * cliente de `/api/v1/prensa` (1..200). Si la clave llevara el limite tal cual, 200
 * limites distintos serian 200 entradas sostenidas, renovadas para siempre y sin
 * tope por cuenta. Debe haber un conjunto FINITO de claves, y cada respuesta debe
 * tener exactamente el tamano pedido.
 *
 * `readPressPage` y `held` corren con su codigo real; el `Pool` de `pg` es el de
 * verdad con `query` cambiado por un doble que devuelve tantas filas como pida el
 * LIMIT (no hay red ni base).
 *
 * Correr con: node --test tests/unit/press-page-limites.test.mjs
 */
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

import './_api-v1-harness.mjs';

process.env.DASHBOARD_DATABASE_URL = 'postgres://lector:clave@localhost:5432/economic_observatory';

const require = createRequire(import.meta.url);
const pg = require('pg');
const limitesPedidosALaBase = [];
pg.Pool.prototype.query = async function query(sql, values) {
  // Toda consulta de la pagina termina en `LIMIT $n OFFSET $m`.
  const limit = values[values.length - 2];
  limitesPedidosALaBase.push(limit);
  return {
    rows: Array.from({ length: limit }, (_, i) => ({
      fact_claim_id: `c${i}`,
      event_date: '2026-12-01',
      published_at: null,
      outlet: 'medio',
      domain: 'medio.bo',
      section: 'economia',
      headline: `titular ${i}`,
      summary: null,
      article_url: `https://medio.bo/${i}`,
      topic: 'ECONOMICOS',
      tone: 'NEUTRO',
      region: 'NACIONAL',
      retrieval_method: null,
      evidence_sha256: null,
    })),
  };
};

const { readPressPage, PRESS_PAGE_SIZES } = await import('../../src/lib/series.ts');
const { heldKeys } = await import('../../src/lib/hold.ts');

const clavesDePrensa = () => heldKeys().filter((clave) => clave.startsWith('pressPage:'));

test('200 limites distintos sin filtros dejan a lo mas una entrada por tamano sostenido', async () => {
  for (let limit = 1; limit <= 200; limit += 1) {
    const { articles, total } = await readPressPage({}, limit, 0);
    assert.equal(articles.length, limit, `limit ${limit}`);
    assert.equal(total, limit);
  }
  const claves = clavesDePrensa();
  assert.deepEqual(
    [...claves].sort(),
    PRESS_PAGE_SIZES.map((tamano) => `pressPage:todo:${tamano}`).sort(),
  );
  // Y la base solo vio esos tamanos: no una consulta por limite.
  assert.deepEqual([...new Set(limitesPedidosALaBase)].sort((a, b) => a - b), [...PRESS_PAGE_SIZES]);
});

test('la pagina de los temas economicos tambien: tamanos finitos, sin crecer con el limite', async () => {
  for (let limit = 1; limit <= 200; limit += 3) {
    const { articles } = await readPressPage({ topic: ['ECONOMICOS'] }, limit, 0);
    assert.equal(articles.length, limit);
  }
  assert.equal(clavesDePrensa().length, 2 * PRESS_PAGE_SIZES.length);
});

test('una consulta filtrada no se sostiene: ninguna clave nueva, ni con el mismo limite', async () => {
  const antes = clavesDePrensa().length;
  const consultasAntes = limitesPedidosALaBase.length;
  await readPressPage({ year: ['2026'] }, 17, 0);
  await readPressPage({ year: ['2026'] }, 17, 0);
  assert.equal(clavesDePrensa().length, antes);
  assert.equal(limitesPedidosALaBase.length, consultasAntes + 2);
});

test('recortar para uno no altera la pagina sostenida de los demas', async () => {
  const corta = await readPressPage({}, 5, 0);
  const completa = await readPressPage({}, 60, 0);
  assert.equal(corta.articles.length, 5);
  assert.equal(completa.articles.length, 60);
  assert.equal(completa.total, 60);
});

test('mas de 200 no pasa por la entrada sostenida', async () => {
  const antes = clavesDePrensa().length;
  assert.equal((await readPressPage({}, 500, 0)).articles.length, 500);
  assert.equal(clavesDePrensa().length, antes);
});
