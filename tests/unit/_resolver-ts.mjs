/*
 * Deja que un módulo `.ts` importe a otro sin escribir la extensión, como lo
 * hace Next: Node ejecuta los `.ts` quitando los tipos, pero exige la extensión
 * en los imports relativos. Se registra ANTES de importar el módulo a probar:
 *
 *   await import('./_resolver-ts.mjs');
 *   const { algo } = await import('../../src/lib/...ts');
 *
 * Solo para pruebas; ningún archivo de `src/` cambia por esto.
 */
import { register } from 'node:module';

const hook = `
export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (error) {
    if (error && error.code === 'ERR_MODULE_NOT_FOUND' && /^\\.{1,2}\\//.test(specifier) && !/\\.[a-z]+$/.test(specifier)) {
      return nextResolve(specifier + '.ts', context);
    }
    throw error;
  }
}
`;

register(`data:text/javascript,${encodeURIComponent(hook)}`, import.meta.url);
