/*
 * Proceso hijo de `guia-api.test.mjs`: llama a las tres rutas de la guía tal
 * como las atiende Next y escribe en la salida estándar lo que respondieron.
 *
 * Va aparte porque el PDF se compone con `pdf-sheet.ts`, que usa una propiedad
 * de parámetro del constructor: `node --test` a secas (que es como corre el CI)
 * solo borra tipos y no la carga; con `--experimental-transform-types` sí.
 */
import './cargar.mjs';

const salida = {};
for (const ruta of ['guia.md', 'guia.pdf', 'postman.json']) {
  const modulo = await import(`../../../src/app/servicios/api/${ruta}/route.ts`);
  const respuesta = await modulo.GET();
  const cuerpo = Buffer.from(await respuesta.arrayBuffer());
  salida[ruta] = {
    status: respuesta.status,
    headers: Object.fromEntries(respuesta.headers),
    base64: cuerpo.toString('base64'),
  };
}
process.stdout.write(JSON.stringify(salida));
