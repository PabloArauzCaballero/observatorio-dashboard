import 'server-only';
import { pool } from '@/lib/db';
import { held } from '@/lib/hold';
import { readPlaceFamilies } from '@/lib/places';
import { readPressCube } from '@/lib/series';
import { createCatalogs, type BusinessCountRow } from './catalogo';

/**
 * Los catálogos de valores de `/api/v1`, leídos de los mismos modelos que el
 * tablero y sostenidos en memoria (`held`: cinco minutos, y lo vencido se sirve
 * mientras se rehace por detrás). La lógica —qué se lee, cómo se agrupa, qué es
 * un fallo— está en `catalogo.ts` (pura, probada con lecturas de mentira); aquí
 * solo se le conecta la base y `held` de verdad.
 *
 * Validar un filtro contra el catálogo NO agrega una consulta pesada por
 * petición: cada catálogo es una lectura por proceso cada cinco minutos, y las
 * peticiones comparten la promesa. Dos de las lecturas ya existían y las
 * sostiene el tablero (`readPlaceFamilies`, `readPressCube`); la tercera, la de
 * las empresas, es un `DISTINCT ON` y un `GROUP BY` sobre el directorio (NO MEDIDO
 * contra el directorio completo, ~422.530 empresas).
 *
 * Quien valida usa `catalogIndex`: si el catálogo no se pudo leer, el filtro pasa
 * tal cual, como antes —un 400 por no poder leer una lista sería peor que el 200
 * vacío—. Quien publica el catálogo (`GET /api/v1/catalogos/…`) lo lee estricto
 * (`readCatalog`), y un fallo, o un catálogo que salió vacío porque la lectura no
 * encontró nada, es el 503 de siempre y no se sostiene cinco minutos.
 *
 * ── DÓNDE SE CONSTRUYEN ──
 *
 * Con el tope de tiempo y la cancelación por pedido de la API (#25, `db-scope`),
 * una lectura sostenida que se construye DENTRO de un pedido de la API hereda su
 * plazo y su señal: si el pedido se corta, la promesa compartida falla para todos
 * los que la esperan y `catalogIndex` cae al índice vacío (filtros sin validar).
 * Por eso se construyen fuera de cualquier ámbito, de dos maneras: `held`
 * (`hold.ts`) ya construye con `sharedRead` de #25, que sale del ámbito del pedido
 * (`outsideScope`) y acota las construcciones que arranca una llave; y
 * `warmCatalogs()` los lee al arrancar desde `warm()` de `src/instrumentation.ts`,
 * así que el primer pedido de la API ya los encuentra.
 *
 * Los catálogos de lugares y de prensa son lecturas sostenidas DENTRO de otra
 * lectura sostenida (`readPlaceFamilies` y `readPressCube` también usan `held`):
 * una construcción anidada. Cómo se acotan las construcciones compartidas
 * anidadas es de `db-scope.ts` (#25, hallazgo F3-25 n.º 2: el `sharedRead`
 * anidado no debe tomar otro lugar de construcción), y aquí NO se duplica. Lo que
 * sí se asegura: ningún catálogo se construye dentro del ámbito de un pedido
 * (`held` los saca de él) y `catalogIndex` ante un `ScopeBusy` de esa
 * construcción no rechaza el filtro (índice vacío) ni lo recuerda.
 */

const catalogs = createCatalogs({
  placeFamilies: () => readPlaceFamilies(),
  pressCube: () => readPressCube(),
  businessCounts: async () => {
    // El mismo predicado Y la misma foto que el directorio (`DIRECTORY_CTE` de
    // business-directory.ts): una empresa cuenta una vez, con el departamento y
    // el municipio de su ÚLTIMA foto. Con `count(DISTINCT place_id)` sobre todas
    // las fotos, una grafía que solo figuraba en una foto vieja salía en el
    // catálogo y el filtro devolvía un 200 vacío. NO MEDIDO: el `DISTINCT ON`
    // ordena ~422.000 filas, el mismo trabajo que el directorio hace en cada
    // página, y esta lectura corre una vez por proceso cada cinco minutos.
    const { rows } = await pool().query<{
      department: string | null;
      municipality: string | null;
      companies: string;
    }>(
      `WITH latest AS (
         SELECT DISTINCT ON (place_id) place_id, department, locality AS municipality
           FROM read_models.national_place
          WHERE publisher = 'SEPREC' AND status = 'PUBLISHED' AND NOT superseded AND NOT outside_country
          ORDER BY place_id, snapshot_taken_at DESC NULLS LAST, fact_claim_id DESC
       )
       SELECT department, municipality, count(*)::text AS companies
         FROM latest
        GROUP BY department, municipality`,
    );
    return rows satisfies BusinessCountRow[];
  },
  hold: held,
});

export const readCatalog = catalogs.readCatalog;
export const catalogIndex = catalogs.catalogIndex;
export const warmCatalogs = catalogs.warmCatalogs;
