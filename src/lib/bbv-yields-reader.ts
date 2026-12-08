import 'server-only';
import { pool } from './db';
import { held } from './hold';
import type { YieldRow } from './bbv-yields';

/**
 * La lectura de `read_models.sovereign_yield_curve`.
 *
 * La vista distingue sus filas mirando dentro del contenido de cada observación,
 * y sin más ayuda PostgreSQL recorre el corpus entero para hallar unos miles.
 * Todas las escribe el mismo agente, así que primero se preguntan sus corridas y
 * se entra por el índice. Si el rol no puede leer esa tabla, se lee la vista sin
 * acotar: más lento, mismas cifras.
 */

async function bbvRuns(): Promise<string[] | null> {
  try {
    const { rows } = await pool().query<{ agent_run_id: string }>(
      `SELECT run.agent_run_id
       FROM intelligence.agent_run run
       JOIN intelligence.ai_agent agent ON agent.ai_agent_id = run.ai_agent_id
       WHERE agent.code = 'BBV_YIELD_CURVE'`,
    );
    return rows.map((row) => row.agent_run_id);
  } catch (error) {
    if ((error as { code?: string } | null)?.code !== '42501') throw error;
    return null;
  }
}

async function build(): Promise<YieldRow[]> {
  const runs = await bbvRuns();
  const { rows } = await pool().query<{
    date: string;
    currency: string;
    operation: string;
    instrument: string;
    issuer: string | null;
    tenor: string;
    tenor_from: number | null;
    value: number;
  }>(
    `SELECT event_date::text AS date, currency, operation, instrument, issuer,
            tenor_bucket AS tenor, tenor_days_from AS tenor_from,
            yield_percent::float8 AS value
     FROM read_models.sovereign_yield_curve
     WHERE status = 'PUBLISHED' AND NOT superseded
       ${runs ? 'AND agent_run_id = ANY($1::uuid[])' : ''}
     ORDER BY event_date, currency, operation, instrument, issuer, tenor_days_from`,
    runs ? [runs] : [],
  );
  return rows.map((row) => ({
    date: row.date,
    currency: row.currency,
    operation: row.operation,
    instrument: row.instrument,
    issuer: row.issuer,
    tenor: row.tenor,
    tenorFrom: row.tenor_from ?? 0,
    value: row.value,
  }));
}

export function readBbvYields(): Promise<YieldRow[]> {
  return held('bbvYields', build);
}
