/*
 * Proceso hijo de `guia-api.test.mjs` para el camino de FALLO de la guía.
 *
 * Mismo motivo que `guia-hijo.mjs` (el PDF necesita `--experimental-transform-types`),
 * pero con el OpenAPI reemplazado por un doble que falla a pedido. Cuenta la
 * historia en orden y la escribe en la salida estándar:
 *   1. las tres rutas con el contrato caído: 503, texto plano y `no-store`;
 *   2. el bloque de la página con el contrato caído: enlaces sin tamaño;
 *   3. con el contrato de vuelta: la primera ruta responde 200 (la memoria no
 *      guardó el fallo) y la página ya trae tamaños;
 *   4. con el contrato caído otra vez pero la guía ya en memoria: no se vuelve a leer.
 */
import { register } from 'node:module';
import './cargar.mjs';

register('./hooks-contrato-fallible.mjs', {
  parentURL: import.meta.url,
  data: { doble: new URL('./dobles/contrato-fallible.mjs', import.meta.url).href },
});

const errores = [];
console.error = (...partes) => errores.push(partes.map(String).join(' '));

const rutas = {};
for (const ruta of ['guia.md', 'guia.pdf', 'postman.json']) {
  rutas[ruta] = await import(`../../../src/app/servicios/api/${ruta}/route.ts`);
}
const { descargasDeLaPagina } = await import('../../../src/lib/api-v1/guia-documentos.ts');

async function llamar(ruta) {
  const respuesta = await rutas[ruta].GET();
  const cuerpo = Buffer.from(await respuesta.arrayBuffer());
  return {
    status: respuesta.status,
    headers: Object.fromEntries(respuesta.headers),
    texto: respuesta.status === 200 ? '' : cuerpo.toString('utf8'),
    bytes: cuerpo.length,
  };
}

const salida = {};

globalThis.__contratoFalla = 4; // las tres rutas y el bloque de la página
salida.caidas = {};
for (const ruta of Object.keys(rutas)) salida.caidas[ruta] = await llamar(ruta);
salida.lecturasTrasLasCaidas = globalThis.__contratoLecturas;
salida.paginaCaida = await descargasDeLaPagina();

salida.recuperada = await llamar('guia.md');
salida.paginaRecuperada = await descargasDeLaPagina();
salida.lecturasTrasRecuperar = globalThis.__contratoLecturas;

globalThis.__contratoFalla = 5; // si se volviera a leer el contrato, fallaría
salida.otraVez = await llamar('guia.pdf');
salida.lecturasFinales = globalThis.__contratoLecturas;
salida.errores = errores.length;
process.stdout.write(JSON.stringify(salida));
