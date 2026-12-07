/*
 * Deja que un módulo `.ts` importe a otro sin escribir la extensión, como lo
 * hace Next: Node ejecuta los `.ts` quitando los tipos, pero exige la extensión
 * en los imports relativos. Se registra ANTES de importar el módulo a probar:
 *
 *   await import('./_resolver-ts.mjs');
 *   const { algo } = await import('../../src/lib/...ts');
 *
 * Además, para probar módulos del servidor sin Next:
 *  - `server-only` se resuelve a un módulo vacío (en el servidor real lanza si
 *    se importa desde el navegador; aquí no hay navegador);
 *  - el alias `@/` apunta a `src/`, como en `tsconfig.json`.
 *
 * Solo para pruebas; ningún archivo de `src/` cambia por esto.
 */
import { register } from 'node:module';

register('./_resolver-hook.mjs', {
  parentURL: import.meta.url,
  data: { srcUrl: new URL('../../src/', import.meta.url).href },
});
