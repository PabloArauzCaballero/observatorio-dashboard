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
 * las empresas, es un solo `GROUP BY` sobre el directorio (NO MEDIDO contra el
 * directorio completo, ~422.530 empresas).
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
 */

const catalogs = createCatalogs({
  placeFamilies: () => readPlaceFamilies(),
  pressCube: () => readPressCube(),
  businessCounts: async () => {
    // El mismo predicado que el directorio (`DIRECTORY_CTE` de business-directory.ts).
    const { rows } = await pool().query<{
      department: string | null;
      municipality: string | null;
      companies: string;
    }>(
      `SELECT department, locality AS municipality, count(DISTINCT place_id)::text AS companies
         FROM read_models.national_place
        WHERE publisher = 'SEPREC' AND status = 'PUBLISHED' AND NOT superseded AND NOT outside_country
        GROUP BY department, locality`,
    );
    return rows satisfies BusinessCountRow[];
  },
  hold: held,
});

export const readCatalog = catalogs.readCatalog;
export const catalogIndex = catalogs.catalogIndex;
export const warmCatalogs = catalogs.warmCatalogs;
