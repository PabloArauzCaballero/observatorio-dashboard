/*
 * Para probar rutas que leen la cookie con `cookies()` de `next/headers`
 * (la sesión del operador del portal). Se registra DESPUÉS de `_resolver-ts.mjs`
 * y antes de importar la ruta:
 *
 *   await import('./_resolver-ts.mjs');
 *   await import('./_resolver-next-headers.mjs');
 *   const { fijarCookies } = await import('./_next-headers-falso.mjs');
 *
 * Opcional: las pruebas que no lo importan siguen usando `next/headers` real.
 */
import { register } from 'node:module';

register('./_next-headers-hook.mjs', { parentURL: import.meta.url });
